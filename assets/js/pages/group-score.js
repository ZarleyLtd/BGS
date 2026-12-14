/**
 * Enter Group Score page (group-score.html), ported from theGolfApp.
 * A connected player declares their playing group (themselves + up to 3 others) for the current
 * outing, then enters each hole's strokes for the whole group. Each Save writes every changed
 * player's score row (bgs-api saveScore, the same row as the Scorecard page) and moves to the next
 * hole. Reopening the page goes to the first hole the group has not scored yet.
 *
 * BGS stores a hole with no score as 0, so a 0 typed here means "no score on this hole".
 * The group is remembered per account and outing in localStorage; the last group pre-fills the
 * next outing. Scoring maths: utils/stableford.js; outing for a course: utils/outing-timing.js.
 * Requires: AppConfig, ApiClient, BgsData, CoursesLoader, OutingTiming, Stableford, AccountSession;
 * BriefMessage optional.
 */
const GroupScorePage = {
  MAX_GROUP: 4,
  GROUP_KEY_PREFIX: 'bgs_group_',
  /** Outings kept per account in the remembered-group store. */
  KEEP_OUTINGS: 6,

  /** All outings from getOutings, in date order. */
  allOutings: [],
  /** courseName -> { pars, indexes } for courses that have outings and a valid card. */
  courses: {},
  _courseName: '',
  outing: null,
  course: null,
  players: [],
  playersById: {},
  /** Player ids of the group, in display order. */
  group: [],
  /** playerId -> { holes[18] (null = no score), handicap, timestamp } from the server. */
  scores: {},
  /** Hole on screen, 1-18. */
  hole: 1,
  /** Group as it was when "Change group" opened (to restore on Cancel). */
  _setupDraft: null,
  /** Saves run one after another so holes never overwrite each other. */
  _saveChain: Promise.resolve(),
  /** playerId -> true for rows whose last save failed (retried by the Retry button). */
  _unsaved: {},

  init: async function() {
    if (!document.getElementById('group-main-content')) return;

    const allowed = await AccountSession.gatePage({ content: '#group-main-content' });
    if (!allowed) return;
    window.addEventListener(AccountSession.EVENT_NAME, function() {
      if (!AccountSession.isSignedIn()) window.location.reload();
    });

    this.wireEvents();

    const ready = await this.loadOutingData();
    if (!ready) return;
    await this.enterOuting();

    // Phone reopened between holes: pick up scores entered elsewhere and move on if this hole is done.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.refreshOnReturn();
    });
  },

  /* ---------- data ---------- */

  /**
   * Outings, course cards and players. Like the Scorecard page: courses that have outings,
   * defaulting to the next outing's course, else the most recent outing's, else the first course.
   */
  loadOutingData: async function() {
    let outingsRes, courseDefs, playersRes, nextRes;
    try {
      [outingsRes, courseDefs, playersRes, nextRes] = await Promise.all([
        BgsData.getOutings(),
        CoursesLoader.loadFromApi(),
        BgsData.getSocietyPlayers(),
        BgsData.getNextOuting().catch(function() { return {}; })
      ]);
    } catch (err) {
      console.error('Group score: loading failed', err);
      this.showNotice('Could not load the outing. Check your connection and reload the page.');
      return false;
    }
    this.allOutings = (outingsRes && outingsRes.outings) || [];
    this.players = ((playersRes && playersRes.players) || []).filter(function(p) { return p && p.playerId; });
    this.playersById = {};
    this.players.forEach((p) => { this.playersById[String(p.playerId)] = p; });

    const outingCourses = {};
    this.allOutings.forEach(function(o) { outingCourses[OutingTiming.normalizeCourseName(o.courseName)] = true; });
    this.courses = {};
    Object.keys(courseDefs || {}).forEach((name) => {
      const card = courseDefs[name];
      const valid = card && Array.isArray(card.pars) && card.pars.length === 18 &&
        Array.isArray(card.indexes) && card.indexes.length === 18;
      if (valid && outingCourses[OutingTiming.normalizeCourseName(name)]) this.courses[name] = card;
    });
    const names = Object.keys(this.courses).sort();
    if (!names.length) {
      this.showNotice('There is no outing to score yet.');
      return false;
    }

    const def = (nextRes && nextRes.outing) || (nextRes && nextRes.lastOuting) || null;
    const defNorm = def ? OutingTiming.normalizeCourseName(def.courseName) : '';
    const defaultName = names.find(function(n) { return OutingTiming.normalizeCourseName(n) === defNorm; }) || names[0];

    const esc = AccountSession.escapeHtml;
    const select = document.getElementById('gs-course');
    select.innerHTML = names.map(function(n) {
      return '<option value="' + esc(n) + '">' + esc(n) + '</option>';
    }).join('');
    select.value = defaultName;
    document.getElementById('gs-course-row').hidden = false;
    return this.selectCourse(defaultName);
  },

  /** Make the course current, with its outing (OutingTiming.outingForCourse). */
  selectCourse: function(name) {
    const outing = OutingTiming.outingForCourse(this.allOutings, name);
    const dateEl = document.getElementById('gs-outing');
    this._courseName = name;
    if (!outing || !outing.outingId || !this.courses[name]) {
      if (dateEl) dateEl.textContent = '';
      this.showNotice('There is no outing on ' + name + ' to score.');
      return false;
    }
    this.hideNotice();
    this.outing = outing;
    this.course = this.courses[name];
    if (dateEl) dateEl.textContent = this.outingLabel(outing);
    return true;
  },

  /** Course picked from the list: finish pending saves, then open that outing's group and scores. */
  onCourseChange: async function(select) {
    const name = select.value;
    if (name === this._courseName) return;
    if (Object.keys(this._unsaved).length) {
      select.value = this._courseName;
      this.brief('Some scores are not saved yet. Retry first.', select);
      return;
    }
    select.disabled = true;
    try {
      await this._saveChain;
    } catch (e) {}
    select.disabled = false;
    if (!this.selectCourse(name)) {
      document.getElementById('gs-setup').hidden = true;
      document.getElementById('gs-play').hidden = true;
      return;
    }
    await this.enterOuting();
  },

  /** Current outing: its remembered group goes straight to scoring; otherwise declare the group. */
  enterOuting: async function() {
    this.scores = {};
    this._unsaved = {};
    this.group = [];
    this.setStatus('');
    document.getElementById('gs-complete').hidden = true;
    const saved = this.loadSavedGroup();
    if (saved.forOuting && saved.forOuting.length) {
      this.group = saved.forOuting;
      document.getElementById('gs-setup').hidden = true;
      await this.startScoring();
    } else {
      this.openSetup(this.defaultGroup(saved.last));
    }
  },

  outingLabel: function(outing) {
    const when = OutingTiming.parseOutingDateTime(outing.date, '');
    return when
      ? when.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
      : String(outing.date || '');
  },

  /** Score rows for this outing: playerId -> { holes[18], handicap, timestamp }. */
  fetchScores: async function() {
    const res = await ApiClient.post('loadScores', { outingId: this.outing.outingId, limit: 500 });
    const map = {};
    ((res && res.scores) || []).forEach(function(s) {
      if (!s.playerId) return;
      const holes = [];
      for (let i = 0; i < 18; i++) holes.push(Stableford.holeValue(s.holes && s.holes[i]));
      map[String(s.playerId)] = {
        holes: holes,
        handicap: parseInt(s.handicap, 10) || 0,
        timestamp: s.timestamp || ''
      };
    });
    return map;
  },

  /** The handicap already on the player's score row for this outing, else their current playing handicap. */
  handicapFor: function(playerId) {
    const row = this.scores[playerId];
    if (row && row.handicap > 0) return row.handicap;
    const p = this.playersById[playerId];
    return p ? (parseInt(p.handicap, 10) || 0) : 0;
  },

  holesFor: function(playerId) {
    const row = this.scores[playerId];
    return row ? row.holes.slice() : new Array(18).fill(null);
  },

  myPlayerId: function() {
    const me = AccountSession.player();
    return me && me.playerId != null && this.playersById[String(me.playerId)] ? String(me.playerId) : '';
  },

  /* ---------- remembered group ---------- */

  groupStoreKey: function() {
    const acc = AccountSession.account();
    return this.GROUP_KEY_PREFIX + (acc ? acc.id : 'guest');
  },

  readGroupStore: function() {
    try {
      const parsed = JSON.parse(localStorage.getItem(this.groupStoreKey()) || 'null');
      if (parsed && typeof parsed === 'object') {
        return { outings: Array.isArray(parsed.outings) ? parsed.outings : [], last: Array.isArray(parsed.last) ? parsed.last : [] };
      }
    } catch (e) {}
    return { outings: [], last: [] };
  },

  /** { forOuting: ids remembered for this outing (or null), last: the most recent group } */
  loadSavedGroup: function() {
    const store = this.readGroupStore();
    const outingId = String(this.outing.outingId);
    const entry = store.outings.find(function(o) { return o && String(o.outingId) === outingId; });
    return {
      forOuting: entry ? this.knownPlayers(entry.playerIds) : null,
      last: this.knownPlayers(store.last)
    };
  },

  saveGroup: function() {
    const store = this.readGroupStore();
    const outingId = String(this.outing.outingId);
    const outings = store.outings.filter(function(o) { return o && String(o.outingId) !== outingId; });
    outings.unshift({ outingId: outingId, playerIds: this.group.slice() });
    try {
      localStorage.setItem(this.groupStoreKey(), JSON.stringify({
        outings: outings.slice(0, this.KEEP_OUTINGS),
        last: this.group.slice()
      }));
    } catch (e) {}
  },

  knownPlayers: function(ids) {
    const seen = {};
    return (ids || []).map(String).filter((id) => {
      if (!this.playersById[id] || seen[id]) return false;
      seen[id] = true;
      return true;
    }).slice(0, this.MAX_GROUP);
  },

  /** New outing: the user's own player first, then the rest of their last group. */
  defaultGroup: function(last) {
    const me = this.myPlayerId();
    const ids = me ? [me] : [];
    (last || []).forEach(function(id) { if (ids.indexOf(id) === -1) ids.push(id); });
    return ids.slice(0, this.MAX_GROUP);
  },

  /* ---------- group setup ---------- */

  openSetup: function(ids) {
    this._setupDraft = ids.slice();
    document.getElementById('gs-play').hidden = true;
    document.getElementById('gs-setup').hidden = false;
    document.getElementById('gs-setup-cancel').hidden = !this.group.length;
    document.getElementById('gs-setup-done').textContent = this.group.length ? 'Save group' : 'Start scoring';
    const filter = document.getElementById('gs-filter');
    filter.value = '';
    this.renderSetup();
  },

  playerName: function(id) {
    const p = this.playersById[id];
    return p ? String(p.playerName || id).trim() : id;
  },

  renderSetup: function() {
    const esc = AccountSession.escapeHtml;
    const me = this.myPlayerId();
    const draft = this._setupDraft;
    const selected = document.getElementById('gs-selected');
    selected.innerHTML = draft.length
      ? draft.map((id) =>
        '<li><span>' + esc(this.playerName(id)) + (id === me ? '<small>(you)</small>' : '') + '</span>' +
        '<button type="button" class="gs-selected__remove" data-remove="' + esc(id) + '" aria-label="Remove ' + esc(this.playerName(id)) + '">&times;</button></li>'
      ).join('')
      : '<li class="gs-selected__empty">No players picked yet.</li>';

    const filter = document.getElementById('gs-filter');
    const q = String(filter.value || '').trim().toLowerCase();
    const full = draft.length >= this.MAX_GROUP;
    filter.hidden = full;
    const list = document.getElementById('gs-player-list');
    list.hidden = full;
    if (full) {
      list.innerHTML = '';
      return;
    }
    const rows = this.players
      .filter(function(p) { return draft.indexOf(String(p.playerId)) === -1; })
      .filter(function(p) { return !q || String(p.playerName || '').toLowerCase().indexOf(q) !== -1; })
      .sort(function(a, b) { return String(a.playerName || '').localeCompare(String(b.playerName || '')); });
    list.innerHTML = rows.length
      ? rows.map(function(p) {
        return '<li><button type="button" data-add="' + esc(String(p.playerId)) + '">' + esc(String(p.playerName || p.playerId)) + '</button></li>';
      }).join('')
      : '<li><button type="button" disabled>No matching players</button></li>';
  },

  finishSetup: async function() {
    if (!this._setupDraft.length) {
      this.brief('Pick at least one player', document.getElementById('gs-setup-done'));
      return;
    }
    const firstTime = !this.group.length;
    this.group = this._setupDraft.slice();
    this.saveGroup();
    document.getElementById('gs-setup').hidden = true;
    if (firstTime || !this.course) {
      await this.startScoring();
    } else {
      document.getElementById('gs-play').hidden = false;
      this.renderHole();
    }
  },

  cancelSetup: function() {
    document.getElementById('gs-setup').hidden = true;
    document.getElementById('gs-play').hidden = false;
    this.renderHole();
  },

  /* ---------- scoring ---------- */

  startScoring: async function() {
    document.getElementById('gs-play').hidden = false;
    this.setStatus('Loading scores…');
    try {
      this.scores = await this.fetchScores();
      this.setStatus('');
    } catch (err) {
      this.scores = {};
      this.setStatus('Could not load saved scores. Check your connection.', 'error');
    }
    this.hole = this.nextHole() || 18;
    this.renderHole();
    this.focusFirstInput();
  },

  holeHasGroupScore: function(h) {
    return this.group.some((id) => this.holesFor(id)[h - 1] !== null);
  },

  /**
   * First hole the group has not scored, searching on from the last scored hole (so a round
   * started on the 10th wraps to the 1st). Null when every hole has a score.
   */
  nextHole: function() {
    let last = 0;
    for (let h = 1; h <= 18; h++) if (this.holeHasGroupScore(h)) last = h;
    if (!last) return 1;
    for (let k = 1; k <= 18; k++) {
      const h = ((last - 1 + k) % 18) + 1;
      if (!this.holeHasGroupScore(h)) return h;
    }
    return null;
  },

  renderHole: function() {
    const h = this.hole;
    const par = this.course.pars[h - 1];
    const index = this.course.indexes[h - 1];
    document.getElementById('gs-hole-number').textContent = h;
    document.getElementById('gs-hole-par').textContent = par || '-';
    document.getElementById('gs-hole-index').textContent = index || '-';
    document.getElementById('gs-prev').disabled = h <= 1;
    document.getElementById('gs-next').disabled = h >= 18;

    const esc = AccountSession.escapeHtml;
    let html =
      '<div class="gs-grid__head" role="columnheader">Player</div>' +
      '<div class="gs-grid__head gs-grid__head--num" role="columnheader">Score</div>' +
      '<div class="gs-grid__head gs-grid__head--num" role="columnheader">Pts</div>' +
      '<div class="gs-grid__head gs-grid__head--num" role="columnheader">Total</div>';
    this.group.forEach((id, i) => {
      const hc = this.handicapFor(id);
      const shots = Stableford.shotsReceived(hc, index);
      const strokes = this.holesFor(id)[h - 1];
      html +=
        '<div class="gs-grid__player" role="cell">' +
        '<span class="gs-grid__name">' + esc(this.playerName(id)) + '</span>' +
        '<span class="gs-grid__sub">H/C ' + hc + (shots ? ' <span class="gs-grid__dots" title="Shots received on this hole">' + '&bull;'.repeat(shots) + '</span>' : '') + '</span>' +
        '</div>' +
        '<div class="gs-grid__input-cell" role="cell">' +
        '<input class="gs-score-input" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="1" autocomplete="off"' +
        ' data-player="' + esc(id) + '" data-row="' + i + '" value="' + (strokes === null ? '' : strokes) + '"' +
        ' aria-label="Hole ' + h + ' score for ' + esc(this.playerName(id)) + '" />' +
        '</div>' +
        '<div class="gs-grid__pts" role="cell" data-pts="' + esc(id) + '"></div>' +
        '<div class="gs-grid__total" role="cell" data-total="' + esc(id) + '"></div>';
    });
    document.getElementById('gs-grid').innerHTML = html;
    this.updatePoints();
    this.renderComplete();
  },

  inputs: function() {
    return Array.prototype.slice.call(document.querySelectorAll('#gs-grid .gs-score-input'));
  },

  /** Strokes typed for a player on the hole on screen: null when blank or 0 (no score). */
  typedStrokes: function(input) {
    return Stableford.holeValue(input.value);
  },

  /** Hole points and running totals, including what is typed on the hole on screen. */
  updatePoints: function() {
    const h = this.hole;
    this.inputs().forEach((input) => {
      const id = input.getAttribute('data-player');
      const holes = this.holesFor(id);
      holes[h - 1] = this.typedStrokes(input);
      const pts = Stableford.pointsForHoles(holes, this.course.pars, this.course.indexes, this.handicapFor(id));
      let total = 0;
      let played = 0;
      for (let i = 0; i < 18; i++) {
        total += pts[i];
        if (holes[i] !== null) played++;
      }
      const ptsEl = document.querySelector('[data-pts="' + CSS.escape(id) + '"]');
      const totalEl = document.querySelector('[data-total="' + CSS.escape(id) + '"]');
      if (ptsEl) ptsEl.textContent = input.value === '' ? '' : String(pts[h - 1]);
      if (totalEl) totalEl.innerHTML = '<strong>' + total + '</strong><small>' + (played ? played + (played === 1 ? ' hole' : ' holes') : '') + '</small>';
    });
  },

  focusFirstInput: function() {
    const inputs = this.inputs();
    const target = inputs.find(function(i) { return i.value === ''; }) || inputs[0];
    if (target) {
      target.focus();
      target.select();
    }
  },

  onScoreInput: function(input) {
    const digits = String(input.value || '').replace(/\D/g, '');
    input.value = digits ? digits.charAt(digits.length - 1) : '';
    this.updatePoints();
    if (!input.value) return;
    const inputs = this.inputs();
    const next = inputs[inputs.indexOf(input) + 1];
    if (next) {
      next.focus();
      next.select();
    } else {
      document.getElementById('gs-save').focus();
    }
  },

  goToHole: function(h) {
    if (h < 1 || h > 18) return;
    this.hole = h;
    this.renderHole();
    this.focusFirstInput();
  },

  /**
   * Save the hole on screen. A box that is blanked out where a score was saved removes that score
   * (the page stays on the hole). Otherwise every box needs a number (0 = no score on this hole);
   * if a box is blank, nothing is saved and the cursor goes to it. Every player whose strokes
   * changed has their row saved; with nothing removed, the page moves on to the next hole straight
   * away (so the keypad stays up) while the save runs in the background; a failure is shown with Retry.
   */
  saveHole: function() {
    const h = this.hole;
    const inputs = this.inputs();
    const removals = inputs.filter((input) =>
      input.value === '' && this.holesFor(input.getAttribute('data-player'))[h - 1] !== null);
    const blank = inputs.find(function(input) { return input.value === ''; });
    if (blank && !removals.length) {
      this.brief('Enter a score for every player (0 if no score)', blank);
      blank.focus();
      return;
    }

    const changes = [];
    inputs.forEach((input) => {
      const id = input.getAttribute('data-player');
      const val = this.typedStrokes(input);
      if (val !== this.holesFor(id)[h - 1]) changes.push({ playerId: id, strokes: val });
    });

    // Apply locally so totals and the round-complete summary reflect this hole at once.
    changes.forEach((c) => {
      const row = this.scores[c.playerId] || { holes: new Array(18).fill(null), handicap: this.handicapFor(c.playerId), timestamp: '' };
      row.holes[h - 1] = c.strokes;
      this.scores[c.playerId] = row;
    });

    if (removals.length) {
      // Stay on the hole: it now has a player without a score.
      this.renderHole();
      const names = removals.map((input) => this.playerName(input.getAttribute('data-player'))).join(', ');
      this.queueSave(h, changes, 'Hole ' + h + ' score removed for ' + names);
      return;
    }

    // Next hole; after the 18th, the first unscored hole (a round started on the 10th), if any.
    const next = h < 18 ? h + 1 : this.nextHole();
    if (next && next !== h) {
      this.goToHole(next);
    } else {
      this.renderHole();
    }

    if (!changes.length) {
      this.setStatus('Hole ' + h + ' already saved', 'ok');
      return;
    }
    this.queueSave(h, changes);
  },

  /** doneText: status shown once saved (default "Hole N saved"). */
  queueSave: function(h, changes, doneText) {
    this.setStatus('Saving hole ' + h + '…');
    this._saveChain = this._saveChain
      .then(() => this.saveChanges(h, changes))
      .then(() => {
        changes.forEach((c) => { delete this._unsaved[c.playerId]; });
        if (Object.keys(this._unsaved).length) this.showUnsaved();
        else this.setStatus(doneText || ('Hole ' + h + ' saved'), 'ok');
        this.updatePoints();
        this.renderComplete();
      })
      .catch((err) => {
        changes.forEach((c) => { this._unsaved[c.playerId] = true; });
        console.error('Group score save failed:', err);
        this.showUnsaved();
      });
  },

  /**
   * Merge each change into the player's latest server row (another phone may have entered other
   * holes), then save that row. Rows are saved in parallel; any failure rejects.
   */
  saveChanges: async function(h, changes) {
    let latest = {};
    try {
      latest = await this.fetchScores();
    } catch (e) {
      latest = {};
    }
    await Promise.all(changes.map((c) => {
      const server = latest[c.playerId];
      const holes = server ? server.holes.slice() : this.holesFor(c.playerId);
      holes[h - 1] = c.strokes;
      if (server && server.timestamp && this.scores[c.playerId]) this.scores[c.playerId].timestamp = server.timestamp;
      return this.saveRow(c.playerId, holes, server && server.handicap > 0 ? server.handicap : this.handicapFor(c.playerId));
    }));
  },

  saveRow: async function(playerId, holes, handicap) {
    const payload = Stableford.buildScorePayload(holes, this.course.pars, this.course.indexes, handicap);
    const hasAny = payload.holes.some(function(v) { return v > 0; });
    const row = this.scores[playerId];
    if (!hasAny) {
      // Every hole cleared: remove the row rather than saving an empty card.
      if (row && row.timestamp) {
        await ApiClient.post('deleteScore', {
          playerName: this.playerName(playerId),
          course: this.outing.courseName,
          date: this.outing.date,
          timestamp: row.timestamp
        });
      }
      delete this.scores[playerId];
      return;
    }
    const data = Object.assign({
      playerId: playerId,
      playerName: this.playerName(playerId),
      course: this.outing.courseName,
      date: this.outing.date
    }, payload);
    const result = await ApiClient.post('saveScore', data);
    this.scores[playerId] = {
      holes: payload.holes.map(function(v) { return v > 0 ? v : null; }),
      handicap: payload.handicap,
      timestamp: (result && result.timestamp) || (row && row.timestamp) || ''
    };
  },

  /** Retry: save the full local rows of every player whose save failed. */
  retryUnsaved: function() {
    const ids = Object.keys(this._unsaved);
    if (!ids.length) return;
    this.setStatus('Saving…');
    this._saveChain = this._saveChain
      .then(() => Promise.all(ids.map((id) => this.saveRow(id, this.holesFor(id), this.handicapFor(id)))))
      .then(() => {
        ids.forEach((id) => { delete this._unsaved[id]; });
        this.setStatus('Saved', 'ok');
      })
      .catch((err) => {
        console.error('Group score retry failed:', err);
        this.showUnsaved();
      });
  },

  showUnsaved: function() {
    const names = Object.keys(this._unsaved).map((id) => this.playerName(id)).join(', ');
    const el = document.getElementById('gs-status');
    el.className = 'gs-status gs-status--error';
    el.innerHTML = 'Not saved for ' + AccountSession.escapeHtml(names) + ' (no signal?) ' +
      '<button type="button" class="gs-btn gs-btn--secondary" id="gs-retry">Retry</button>';
  },

  setStatus: function(text, kind) {
    const el = document.getElementById('gs-status');
    if (!el) return;
    el.className = 'gs-status' + (kind ? ' gs-status--' + kind : '');
    el.textContent = text || '';
  },

  /** Summary under the card once the group has a score on all 18 holes. */
  renderComplete: function() {
    const box = document.getElementById('gs-complete');
    if (!box) return;
    if (this.nextHole() !== null) {
      box.hidden = true;
      return;
    }
    const esc = AccountSession.escapeHtml;
    const lines = this.group.map((id) => {
      const pts = Stableford.pointsForHoles(this.holesFor(id), this.course.pars, this.course.indexes, this.handicapFor(id));
      const total = pts.reduce(function(a, b) { return a + b; }, 0);
      return '<li><span class="gs-complete__name">' + esc(this.playerName(id)) + '</span>' +
        '<span class="gs-complete__pts"><strong>' + total + '</strong> pts</span></li>';
    });
    box.innerHTML = '<p><strong>Round complete.</strong></p><ul class="gs-complete__list">' + lines.join('') + '</ul>' +
      '<p><a href="leaderboard.html">See the leaderboard</a></p>';
    box.hidden = false;
  },

  /** Back from the lock screen: reload scores; if nothing is typed and this hole is done, move on. */
  refreshOnReturn: async function() {
    if (!this.outing || !this.course || !this.group.length || document.getElementById('gs-play').hidden) return;
    if (Object.keys(this._unsaved).length) return;
    let latest;
    try {
      latest = await this.fetchScores();
    } catch (e) {
      return;
    }
    const untouched = this.inputs().every((input) => {
      const id = input.getAttribute('data-player');
      return this.typedStrokes(input) === this.holesFor(id)[this.hole - 1];
    });
    this.scores = latest;
    if (!untouched) {
      this.updatePoints();
      return;
    }
    if (this.holeHasGroupScore(this.hole)) {
      const next = this.nextHole();
      if (next) {
        this.goToHole(next);
        return;
      }
    }
    this.renderHole();
  },

  /* ---------- events ---------- */

  brief: function(text, anchor) {
    if (typeof BriefMessage !== 'undefined' && BriefMessage.show) BriefMessage.show(text, anchor);
  },

  wireEvents: function() {
    const self = this;
    document.getElementById('gs-selected').addEventListener('click', function(e) {
      const btn = e.target.closest('[data-remove]');
      if (!btn) return;
      const id = btn.getAttribute('data-remove');
      self._setupDraft = self._setupDraft.filter(function(x) { return x !== id; });
      self.renderSetup();
    });
    document.getElementById('gs-player-list').addEventListener('click', function(e) {
      const btn = e.target.closest('[data-add]');
      if (!btn) return;
      if (self._setupDraft.length >= self.MAX_GROUP) {
        self.brief('A group has at most ' + self.MAX_GROUP + ' players', btn);
        return;
      }
      self._setupDraft.push(btn.getAttribute('data-add'));
      const filter = document.getElementById('gs-filter');
      filter.value = '';
      self.renderSetup();
    });
    document.getElementById('gs-filter').addEventListener('input', function() { self.renderSetup(); });
    document.getElementById('gs-setup-done').addEventListener('click', function() { self.finishSetup(); });
    document.getElementById('gs-setup-cancel').addEventListener('click', function() { self.cancelSetup(); });

    const grid = document.getElementById('gs-grid');
    grid.addEventListener('input', function(e) {
      if (e.target.classList.contains('gs-score-input')) self.onScoreInput(e.target);
    });
    grid.addEventListener('focusin', function(e) {
      if (e.target.classList.contains('gs-score-input')) e.target.select();
    });
    grid.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && e.target.classList.contains('gs-score-input')) {
        e.preventDefault();
        self.saveHole();
      }
    });
    document.getElementById('gs-save').addEventListener('click', function() { self.saveHole(); });
    document.getElementById('gs-prev').addEventListener('click', function() { self.goToHole(self.hole - 1); });
    document.getElementById('gs-next').addEventListener('click', function() { self.goToHole(self.hole + 1); });
    document.getElementById('gs-change-group').addEventListener('click', function() { self.openSetup(self.group); });
    document.getElementById('gs-course').addEventListener('change', function(e) { self.onCourseChange(e.target); });
    document.getElementById('gs-status').addEventListener('click', function(e) {
      if (e.target.id === 'gs-retry') self.retryUnsaved();
    });
  },

  showNotice: function(text) {
    const el = document.getElementById('gs-notice');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    const outingEl = document.getElementById('gs-outing');
    if (outingEl && outingEl.textContent === 'Loading…') outingEl.textContent = '';
  },

  hideNotice: function() {
    const el = document.getElementById('gs-notice');
    if (el) el.hidden = true;
  }
};

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', function() { GroupScorePage.init(); });
} else {
  GroupScorePage.init();
}
