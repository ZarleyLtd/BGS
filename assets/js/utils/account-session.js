/**
 * Connect-style user accounts for BGS (cursor-sites-shared/account/USER_ACCOUNT.md).
 *
 * BGS accounts ARE theGolfApp accounts: every call goes to golfapp-api (AppConfig.accountsApiUrl) with
 * society AppConfig.societyId ('botanic'), so registering here registers in theGolfApp, linked to a
 * Botanic player. Invites and reset codes are issued in theGolfApp (Edit Player / Accounts); their
 * messages link here (societies.website_url) as ?invite=<code> and "Connect → Forgot password".
 *
 * - Guests can view everything and enter scores; Connect (nickname + password) adds identity.
 * - Session token + account summary live in localStorage and are re-checked with whoAmI.
 * - Fires `bgs-account-change` on window whenever the session changes.
 *
 * UI wording: the username is called "Nickname" (API field `handle`), as in theGolfApp.
 * Self-contained (does not need api-client.js). Load after app-config.js; brief-message.js is optional.
 */
(function (global) {
  'use strict';

  var TOKEN_KEY = 'bgs_session_token';
  var ACCOUNT_KEY = 'bgs_session_account';
  var CHECKED_KEY = 'bgs_session_checked_at';
  var EVENT_NAME = 'bgs-account-change';
  var RECHECK_MS = 5 * 60 * 1000;

  var dialog = null;
  var onKeyDown = null;
  var readyPromise = null;
  /** From an invite link: { code, invite (previewInvite shape) } until it is used or set aside. */
  var pendingInvite = null;

  function config() {
    return typeof AppConfig !== 'undefined' ? AppConfig : {};
  }

  function societyId() {
    return String(config().societyId || 'botanic').toLowerCase();
  }

  /* ---------- storage ---------- */

  function token() {
    try {
      return global.localStorage.getItem(TOKEN_KEY) || '';
    } catch (e) {
      return '';
    }
  }

  function account() {
    try {
      var raw = global.localStorage.getItem(ACCOUNT_KEY);
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && parsed.id && parsed.handle ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function isSignedIn() {
    return !!(token() && account());
  }

  function dispatchChange() {
    refreshChrome();
    try {
      global.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { account: account() } }));
    } catch (e) {}
  }

  function store(newToken, acc) {
    try {
      if (newToken) global.localStorage.setItem(TOKEN_KEY, newToken);
      global.localStorage.setItem(ACCOUNT_KEY, JSON.stringify(acc));
      global.sessionStorage.setItem(CHECKED_KEY, String(Date.now()));
    } catch (e) {}
    dispatchChange();
  }

  function clearLocal() {
    try {
      global.localStorage.removeItem(TOKEN_KEY);
      global.localStorage.removeItem(ACCOUNT_KEY);
      global.sessionStorage.removeItem(CHECKED_KEY);
    } catch (e) {}
  }

  /** The server says the session is gone (expired, reset, disabled). */
  function expire() {
    var had = isSignedIn();
    clearLocal();
    if (had) dispatchChange();
  }

  /* ---------- membership ---------- */

  /** This account's Botanic link ({ societyId, societyName, playerId, playerName, role }), or null. */
  function membership() {
    var acc = isSignedIn() ? account() : null;
    if (!acc || !acc.societies) return null;
    for (var i = 0; i < acc.societies.length; i++) {
      if (String(acc.societies[i].societyId).toLowerCase() === societyId()) return acc.societies[i];
    }
    return null;
  }

  /** The signed-in member's Botanic player ({ playerId, playerName }), or null. */
  function player() {
    var m = membership();
    return m ? { playerId: m.playerId, playerName: m.playerName } : null;
  }

  function isAdmin() {
    var acc = isSignedIn() ? account() : null;
    return !!(acc && acc.isAdmin);
  }

  /** Captain of Botanic, or an admin. */
  function isCaptain() {
    if (isAdmin()) return true;
    var m = membership();
    return !!(m && m.role === 'captain');
  }

  /* ---------- server calls (golfapp-api) ---------- */

  /**
   * POST an account action to golfapp-api. Form-encoded `data=<json>` avoids a CORS preflight.
   * Resolves with the result; rejects with an Error carrying `code` (AUTH_REQUIRED, FORBIDDEN, RATE_LIMITED).
   */
  function post(action, data) {
    var url = config().accountsApiUrl;
    if (!url) return Promise.reject(new Error('Accounts are not configured.'));
    var request = { action: action, societyId: societyId(), data: data || {} };
    if (token()) request.sessionToken = token();
    var body = new URLSearchParams();
    body.append('data', JSON.stringify(request));
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    })
      .then(function (res) {
        return res.json().catch(function () {
          throw new Error('The server could not be reached. Try again.');
        });
      })
      .then(function (result) {
        if (result && result.success) return result;
        var err = new Error((result && result.error) || 'Something went wrong. Try again.');
        if (result && result.errorCode) err.code = result.errorCode;
        if (err.code === 'AUTH_REQUIRED' && action !== 'whoAmI' && token()) expire();
        throw err;
      });
  }

  /** Re-check the stored session (at most every few minutes per tab). Resolves with the account or null. */
  function ready() {
    if (readyPromise) return readyPromise;
    if (!token()) {
      readyPromise = Promise.resolve(null);
      return readyPromise;
    }
    var last = 0;
    try {
      last = parseInt(global.sessionStorage.getItem(CHECKED_KEY) || '0', 10) || 0;
    } catch (e) {}
    if (account() && Date.now() - last < RECHECK_MS) {
      readyPromise = Promise.resolve(account());
      return readyPromise;
    }
    readyPromise = post('whoAmI', {})
      .then(function (res) {
        store(null, res.account);
        return res.account;
      })
      .catch(function (err) {
        // Only drop the session when the server rejected it; keep it through network errors.
        if (err && (err.code === 'AUTH_REQUIRED' || err.code === 'FORBIDDEN')) expire();
        return account();
      });
    return readyPromise;
  }

  function signOut() {
    var t = token();
    clearLocal();
    dispatchChange();
    if (t && config().accountsApiUrl) {
      var body = new URLSearchParams();
      body.append('data', JSON.stringify({ action: 'signOut', societyId: societyId(), sessionToken: t, data: {} }));
      try {
        fetch(config().accountsApiUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString()
        }).catch(function () {});
      } catch (e) {}
    }
  }

  /* ---------- dialogs ---------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function chip() {
    return document.querySelector('.js-account-chip');
  }

  function brief(text) {
    if (global.BriefMessage && typeof global.BriefMessage.show === 'function') {
      global.BriefMessage.show(text, chip() || document.body, { durationMs: 1400 });
    }
  }

  function closeMobileNav() {
    var toggle = document.querySelector('.navbar__toggle.is-active');
    if (toggle) toggle.click();
  }

  function closeDialog() {
    if (onKeyDown) {
      document.removeEventListener('keydown', onKeyDown);
      onKeyDown = null;
    }
    if (dialog && dialog.parentNode) dialog.parentNode.removeChild(dialog);
    dialog = null;
  }

  /**
   * Open a modal card. opts: { title, headerAside (html, right of the title), body (html), submitLabel,
   *   onSubmit(form, btn) -> Promise, footer (html), hideCancel (no Cancel/Close button),
   *   className (extra class on the card) }
   */
  function openDialog(opts) {
    closeDialog();
    closeMobileNav();
    dialog = document.createElement('div');
    dialog.className = 'account-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'account-dialog-title');
    dialog.innerHTML =
      '<form class="account-dialog__card' + (opts.className ? ' ' + esc(opts.className) : '') + '" novalidate>' +
      '<div class="account-dialog__head">' +
      '<p id="account-dialog-title" class="account-dialog__title">' + esc(opts.title) + '</p>' +
      (opts.headerAside ? '<div class="account-dialog__aside">' + opts.headerAside + '</div>' : '') +
      '</div>' +
      '<div class="account-dialog__body">' + (opts.body || '') + '</div>' +
      '<p class="account-dialog__error" role="alert" hidden></p>' +
      '<div class="account-dialog__actions">' +
      (opts.hideCancel ? '' : '<button type="button" class="account-dialog__cancel">' + (opts.submitLabel ? 'Cancel' : 'Close') + '</button>') +
      (opts.submitLabel ? '<button type="submit" class="account-dialog__submit">' + esc(opts.submitLabel) + '</button>' : '') +
      '</div>' +
      (opts.footer ? '<div class="account-dialog__footer">' + opts.footer + '</div>' : '') +
      '</form>';
    document.body.appendChild(dialog);
    var form = dialog.querySelector('form');
    var submitBtn = dialog.querySelector('.account-dialog__submit');
    var cancelBtn = dialog.querySelector('.account-dialog__cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closeDialog);
    dialog.addEventListener('mousedown', function (ev) {
      if (ev.target === dialog) closeDialog();
    });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!opts.onSubmit || !submitBtn || submitBtn.disabled) return;
      showError('');
      submitBtn.disabled = true;
      Promise.resolve()
        .then(function () { return opts.onSubmit(form, submitBtn); })
        .catch(function (err) { showError(err && err.message ? err.message : String(err)); })
        .then(function () { if (submitBtn) submitBtn.disabled = false; });
    });
    onKeyDown = function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeDialog();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    setTimeout(function () {
      var first = form.querySelector('input');
      if (first) first.focus();
    }, 0);
    return form;
  }

  function showError(msg) {
    var el = dialog && dialog.querySelector('.account-dialog__error');
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
  }

  function field(name, label, type, autocomplete, extra) {
    return '<label class="account-dialog__label">' + esc(label) +
      '<input class="account-dialog__input" name="' + name + '" type="' + type + '" autocomplete="' + autocomplete + '"' +
      ' autocapitalize="off" spellcheck="false"' + (extra || '') + ' /></label>';
  }

  function val(form, name) {
    var el = form.elements[name];
    return el ? String(el.value || '').trim() : '';
  }

  function wireLinks(form) {
    form.querySelectorAll('[data-account-open]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        var which = a.getAttribute('data-account-open');
        if (which === 'connect') openConnect();
        else if (which === 'register') openRegister();
        else if (which === 'reset') openReset();
      });
    });
  }

  /** After connecting: a note when the account has no Botanic player yet, otherwise a brief hello. */
  function afterConnect(acc, greeting) {
    if (!membership()) {
      openDialog({
        title: 'Connected as ' + acc.handle,
        body: '<p>Your account is not linked to a Botanic player yet.</p>' +
          '<p class="account-dialog__hint">Ask the captain for an invite, then open its link or tap your nickname → Use an invite code.</p>'
      });
      return;
    }
    brief(greeting);
  }

  function openConnect() {
    var pending = pendingInvite;
    var form = openDialog({
      title: 'Connect',
      body:
        (pending && pending.invite
          ? '<p class="account-dialog__invite">Invite: ' + describeInvite(pending.invite) +
            ' Connect to link your account, or tap Register new user if you don\'t have one yet.</p>'
          : '') +
        field('handle', 'Nickname', 'text', 'username', ' maxlength="20"') +
        field('password', 'Password', 'password', 'current-password', ' maxlength="72"'),
      headerAside: '<a href="#" data-account-open="register">Or Register new user</a>',
      submitLabel: 'Connect',
      footer: '<a href="#" data-account-open="reset">Forgot password?</a>',
      onSubmit: function (f) {
        return post('connectAccount', { handle: val(f, 'handle'), password: f.elements.password.value })
          .then(function (res) {
            store(res.sessionToken, res.account);
            closeDialog();
            if (pendingInvite) return redeemPendingInvite();
            afterConnect(res.account, 'Connected as ' + res.account.handle);
          });
      }
    });
    wireLinks(form);
  }

  function describeInvite(inv) {
    if (!inv) return '';
    var parts = [];
    if (inv.playerName) parts.push('For <strong>' + esc(inv.playerName) + '</strong>');
    if (inv.societyName) parts.push('in ' + esc(inv.societyName));
    if (inv.role === 'captain') parts.push('as Captain');
    var text = parts.join(' ');
    if (inv.makeAdmin) text += (text ? ', with ' : 'Gives ') + 'admin access';
    return text + '.';
  }

  /** Fill the invite code (e.g. from an invite link) and show what it is for. */
  function wireInvitePreview(form, code) {
    var input = form.elements.inviteCode;
    var out = form.querySelector('.account-dialog__invite');
    var lastCode = '';
    if (code) {
      input.value = code;
      if (pendingInvite && pendingInvite.code === code && pendingInvite.invite) {
        lastCode = code;
        out.innerHTML = describeInvite(pendingInvite.invite);
      }
    }
    function preview() {
      var c = String(input.value || '').trim();
      if (!c || c === lastCode) return;
      lastCode = c;
      out.textContent = 'Checking code…';
      post('previewInvite', { inviteCode: c })
        .then(function (res) { out.innerHTML = describeInvite(res.invite); })
        .catch(function (err) { out.textContent = err.message || 'Invite code not recognised'; });
    }
    input.addEventListener('blur', preview);
    input.addEventListener('input', function () {
      if (String(input.value || '').replace(/[\s-]/g, '').length >= 8) preview();
    });
  }

  function openRegister(code) {
    if (!code && pendingInvite) code = pendingInvite.code;
    var form = openDialog({
      title: 'Register',
      body:
        '<p class="account-dialog__hint">The captain gives you a one-time invite code for your player.</p>' +
        field('inviteCode', 'Invite code', 'text', 'off', ' maxlength="12"') +
        '<p class="account-dialog__invite" aria-live="polite"></p>' +
        field('handle', 'Choose a nickname', 'text', 'username', ' maxlength="20"') +
        '<p class="account-dialog__hint">3 to 20 letters or digits, no spaces. Others will see it.</p>' +
        field('password', 'Choose a password', 'password', 'new-password', ' maxlength="72"') +
        '<p class="account-dialog__hint">At least 8 characters.</p>',
      submitLabel: 'Register',
      footer: '<a href="#" data-account-open="connect">Already registered? Connect</a>',
      onSubmit: function (f) {
        return post('registerAccount', {
          inviteCode: val(f, 'inviteCode'),
          handle: val(f, 'handle'),
          password: f.elements.password.value
        }).then(function (res) {
          store(res.sessionToken, res.account);
          closeDialog();
          var inv = pendingInvite && pendingInvite.code === val(f, 'inviteCode') ? pendingInvite.invite : null;
          if (inv) return showInviteWelcome(inv, res.account);
          afterConnect(res.account, 'Welcome, ' + res.account.handle);
        });
      }
    });
    wireInvitePreview(form, code);
    wireLinks(form);
  }

  function openReset() {
    var form = openDialog({
      title: 'Reset password',
      body:
        '<p class="account-dialog__hint">Ask the captain for a one-time reset code.</p>' +
        field('handle', 'Nickname', 'text', 'username', ' maxlength="20"') +
        field('resetCode', 'Reset code', 'text', 'off', ' maxlength="12"') +
        field('newPassword', 'New password', 'password', 'new-password', ' maxlength="72"'),
      submitLabel: 'Reset',
      footer: '<a href="#" data-account-open="connect">Back to Connect</a>',
      onSubmit: function (f) {
        var handle = val(f, 'handle');
        var pw = f.elements.newPassword.value;
        return post('resetPassword', { handle: handle, resetCode: val(f, 'resetCode'), newPassword: pw })
          .then(function () { return post('connectAccount', { handle: handle, password: pw }); })
          .then(function (res) {
            store(res.sessionToken, res.account);
            closeDialog();
            afterConnect(res.account, 'Password changed');
          });
      }
    });
    wireLinks(form);
  }

  /** Connected but not linked to a Botanic player: redeem an invite code typed in by hand. */
  function openUseInvite() {
    var form = openDialog({
      title: 'Use an invite code',
      body:
        '<p class="account-dialog__hint">Enter the invite code from the captain to link your account to your player.</p>' +
        field('inviteCode', 'Invite code', 'text', 'off', ' maxlength="12"') +
        '<p class="account-dialog__invite" aria-live="polite"></p>',
      submitLabel: 'Link me',
      onSubmit: function (f) {
        return post('redeemInvite', { inviteCode: val(f, 'inviteCode') }).then(function (res) {
          store(null, res.account);
          closeDialog();
          brief(membership() ? 'Linked to ' + (membership().playerName || 'your player') : 'Invite used');
        });
      }
    });
    wireInvitePreview(form);
  }

  /* ---------- invite links (?invite=<code>) ---------- */

  /**
   * An invite link opens Connect: connecting links that account as the invite says, and Register new
   * user opens Register with the code filled in. Someone already connected gets a one-tap confirmation
   * ("Not me" signs out and starts again), so the wrong account on a shared phone is never linked silently.
   */
  function openInviteFromLink() {
    var url;
    try { url = new URL(global.location.href); } catch (e) { return; }
    var code = String(url.searchParams.get('invite') || '').trim();
    if (!code) return;
    // Take the code out of the address so a reload, bookmark or history entry doesn't hold it.
    url.searchParams.delete('invite');
    try { global.history.replaceState(null, '', url.pathname + url.search + url.hash); } catch (e) {}

    ready()
      .then(function () { return post('previewInvite', { inviteCode: code }); })
      .then(function (res) {
        var inv = res.invite || {};
        if (inv.societyId && String(inv.societyId).toLowerCase() !== societyId()) {
          showInviteProblem('This invite is for ' + (inv.societyName || inv.societyId) + ', not this society. Open it on theGolfApp instead.');
          return;
        }
        pendingInvite = { code: code, invite: inv };
        if (isSignedIn()) confirmInvite();
        else openConnect();
      })
      .catch(function (err) {
        // Opened again after it was used: nothing to do if this account is already linked here.
        if (membership()) return;
        showInviteProblem((err && err.message) || 'Invite code not recognised');
      });
  }

  /** Already connected: link this account as the invite says, after one tap. */
  function confirmInvite() {
    var inv = pendingInvite.invite;
    var acc = account();
    var mine = membership();
    if (mine && inv.playerId && String(mine.playerId) === String(inv.playerId)) {
      // Already linked to this player (an admin linked it): just welcome them.
      return showInviteWelcome(inv, acc);
    }
    var target = (inv.playerName ? ' to <strong>' + esc(inv.playerName) + '</strong>' : '') +
      (inv.role === 'captain' ? ' as Captain' : '') + (inv.makeAdmin ? ', with admin access' : '');
    var form = openDialog({
      title: 'Join ' + (inv.societyName || 'the society'),
      body: '<p>Link your account <strong>' + esc(acc.handle) + '</strong>' + target + '?</p>',
      submitLabel: 'Yes, link me',
      footer: '<a href="#" class="js-invite-not-me">Not ' + esc(acc.handle) + '? Use another account</a>',
      onSubmit: function () {
        return redeemPendingInvite(true);
      }
    });
    form.querySelector('.js-invite-not-me').addEventListener('click', function (e) {
      e.preventDefault();
      signOut();
      openConnect();
    });
  }

  /**
   * Redeem the pending invite for the connected account. inDialog: errors show in the open dialog
   * (the caller's onSubmit rethrows them); otherwise they get their own dialog.
   */
  function redeemPendingInvite(inDialog) {
    var pending = pendingInvite;
    if (!pending) return Promise.resolve();
    return post('redeemInvite', { inviteCode: pending.code })
      .then(function (res) {
        pendingInvite = null;
        store(null, res.account);
        closeDialog();
        showInviteWelcome(pending.invite, res.account);
      })
      .catch(function (err) {
        if (inDialog) throw err;
        pendingInvite = null;
        showInviteProblem((err && err.message) || 'Could not use the invite', true);
      });
  }

  function showInviteWelcome(inv, acc) {
    pendingInvite = null;
    var who = inv.playerName ? ' to <strong>' + esc(inv.playerName) + '</strong>' : '';
    openDialog({
      title: 'Welcome to ' + (inv.societyName || 'the society'),
      body: '<p>Your account <strong>' + esc(acc.handle) + '</strong> is now linked' + who +
        (inv.role === 'captain' ? ' as Captain' : '') + '.</p>' +
        '<p class="account-dialog__hint">Use the same nickname and password on any device: tap Connect at the top of the page.</p>',
      submitLabel: 'Done',
      hideCancel: true,
      onSubmit: function () {
        closeDialog();
        return Promise.resolve();
      }
    });
  }

  function showInviteProblem(message, connected) {
    openDialog({
      title: 'Invite not used',
      body: '<p>' + esc(message) + '</p><p class="account-dialog__hint">' +
        (connected ? 'You are connected, but this invite has not linked your account. ' : '') +
        'Ask the captain for a new invite.</p>'
    });
  }

  /* ---------- account menu ---------- */

  function openAccountMenu() {
    var acc = account();
    if (!acc) return openConnect();
    var m = membership();
    var html = '';
    if (m) {
      html += '<p class="account-menu__heading">Your player</p>' +
        '<ul class="account-menu__list"><li class="account-menu__society is-current"><span>' +
        esc(m.playerName || m.playerId) + '</span><small>' + esc(m.societyName || '') +
        (m.role === 'captain' ? ' · Captain' : '') + '</small></li></ul>';
    } else {
      html += '<p class="account-dialog__hint">Your account is not linked to a Botanic player yet. Ask the captain for an invite.</p>' +
        '<ul class="account-menu__actions"><li><a href="#" class="js-account-use-invite">Use an invite code</a></li></ul>';
    }
    var manageUrl = config().golfAppUrl;
    if (isCaptain() && manageUrl) {
      html += '<ul class="account-menu__actions"><li><a href="' +
        esc(manageUrl + 'admin/society-admin.html?societyId=' + encodeURIComponent(societyId())) +
        '" target="_blank" rel="noopener">Manage the society on theGolfApp</a></li></ul>';
    }
    html += '<ul class="account-menu__actions"><li><a href="#" class="js-account-sign-out">Sign out</a></li></ul>';
    var form = openDialog({ title: 'Connected as ' + acc.handle, body: html });
    form.classList.add('account-menu');
    var useInvite = form.querySelector('.js-account-use-invite');
    if (useInvite) {
      useInvite.addEventListener('click', function (e) {
        e.preventDefault();
        openUseInvite();
      });
    }
    form.querySelector('.js-account-sign-out').addEventListener('click', function (e) {
      e.preventDefault();
      closeDialog();
      signOut();
      brief('Signed out');
    });
  }

  /* ---------- chrome ---------- */

  function refreshChrome() {
    var acc = isSignedIn() ? account() : null;
    var els = document.querySelectorAll('.js-account-chip');
    for (var i = 0; i < els.length; i++) {
      els[i].textContent = acc ? acc.handle : 'Connect';
      els[i].classList.toggle('is-signed-in', !!acc);
      els[i].setAttribute('aria-label', acc ? 'Account: ' + acc.handle : 'Connect');
    }
    if (document.body) {
      document.body.classList.toggle('account-signed-in', !!acc);
      document.body.classList.toggle('account-captain', !!(acc && isCaptain()));
      document.body.classList.toggle('account-admin', !!(acc && isAdmin()));
    }
  }

  function onChipClick(e) {
    var el = e.target && e.target.closest ? e.target.closest('.js-account-chip') : null;
    if (!el) return;
    e.preventDefault();
    if (isSignedIn()) openAccountMenu();
    else openConnect();
  }

  /**
   * Gate a page to connected players: resolves true when signed in; otherwise hides `content`
   * (selector or element), shows a Connect box in its place, reloads once connected and resolves false.
   * opts: { content }
   */
  function gatePage(opts) {
    var content = typeof opts.content === 'string' ? document.querySelector(opts.content) : opts.content;
    return ready().then(function () {
      if (isSignedIn()) return true;
      if (content) content.hidden = true;
      document.body.classList.add('account-gated');
      var box = document.createElement('div');
      box.className = 'account-gate';
      box.innerHTML =
        '<h2>Connect to continue</h2>' +
        '<p>This page is only for connected players.</p>' +
        '<p><button type="button" class="account-gate__btn js-account-chip">Connect</button></p>';
      if (content && content.parentNode) content.parentNode.insertBefore(box, content);
      else document.body.appendChild(box);
      global.addEventListener(EVENT_NAME, function () {
        if (isSignedIn()) global.location.reload();
      });
      return false;
    });
  }

  function init() {
    refreshChrome();
    document.addEventListener('click', onChipClick);
    ready();
    openInviteFromLink();
  }

  global.AccountSession = {
    EVENT_NAME: EVENT_NAME,
    token: token,
    account: account,
    isSignedIn: isSignedIn,
    isAdmin: isAdmin,
    isCaptain: isCaptain,
    membership: membership,
    player: player,
    ready: ready,
    expire: expire,
    signOut: signOut,
    openConnect: openConnect,
    openRegister: openRegister,
    openAccountMenu: openAccountMenu,
    openDialog: openDialog,
    closeDialog: closeDialog,
    gatePage: gatePage,
    escapeHtml: esc
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof window !== 'undefined' ? window : this);
