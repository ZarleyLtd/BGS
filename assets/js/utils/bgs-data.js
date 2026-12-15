// Read helpers for bgs-api (public GET actions). Backend uses Supabase `thegolfapp` schema, society botanic.

const BgsData = {
  /**
   * @param {string} action
   * @param {Record<string, string>} [extraQuery]
   * @returns {Promise<Object>}
   */
  fetchJson: async function(action, extraQuery) {
    const apiUrl = typeof AppConfig !== "undefined" ? AppConfig.apiUrl : "";
    if (!apiUrl) {
      throw new Error("AppConfig.apiUrl is not set. Update assets/js/config/app-config.js");
    }
    const params = new URLSearchParams({ action });
    if (extraQuery) {
      Object.keys(extraQuery).forEach((k) => {
        if (extraQuery[k] != null && extraQuery[k] !== "") params.set(k, String(extraQuery[k]));
      });
    }
    const res = await fetch(`${apiUrl}?${params.toString()}`, { redirect: "follow" });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error("Invalid JSON from bgs-api");
    }
    if (!json.success) {
      throw new Error(json.error || "Request failed");
    }
    return json;
  },

  /** @returns {Promise<{ success: boolean, rows: unknown[][] }>} */
  getEditorNotesRows: function() {
    return this.fetchJson("getEditorNotesRows");
  },

  /**
   * Course definitions for scorecard / leaderboard: { [courseName]: { pars, indexes } }, for the season's outings.
   * @param {string|number} [season] — a year, 'results' (the latest season with scores) or omitted (the current season)
   * @returns {Promise<{ success: boolean, courses: Object, seasonYear: number, seasonLabel: string }>}
   */
  getCourseDefs: function(season) {
    return this.fetchJson("getCourseDefs", { season: season });
  },

  /**
   * Players for society botanic (theGolfApp `players` table).
   * `visitor === true` flags guest / non-member players (used by leaderboard
   * to exclude visitors per society `status` and per outing `comps`; see
   * docs/VISITOR_LEADERBOARD_ENCODING.md).
   * @returns {Promise<{ success: boolean, players: Array<{ playerId: string, playerName: string, visitor: boolean }> }>}
   */
  getSocietyPlayers: function() {
    return this.fetchJson("getSocietyPlayers");
  },

  /**
   * Next upcoming outing (date >= today) with course URLs from `courses`.
   * @returns {Promise<{ success: boolean, outing: Object | null }>}
   */
  getNextOuting: function() {
    return this.fetchJson("getNextOuting");
  },

  /**
   * Society row for botanic (`status` drives leaderboard overall: O10 / OAP when set).
   * With `season`, `status` is that season's Overall settings.
   * @param {string|number} [season] — a year, 'results' (the latest season with scores) or omitted (the current season)
   * @returns {Promise<{ success: boolean, society: Object }>}
   */
  getSociety: function(season) {
    return this.fetchJson("getSociety", { season: season });
  },

  /**
   * The season's outings (date, time, course, comps, blurLeaderboard), with the season's key and label.
   * @param {string|number} [season] — a year, 'results' (the latest season with scores) or omitted (the current season)
   * @returns {Promise<{ success: boolean, seasonYear: number, seasonLabel: string, outings: Array<{ outingId, date, time, courseName, comps, blurLeaderboard }> }>}
   */
  getOutings: function(season) {
    return this.fetchJson("getOutings", { season: season });
  },

  /**
   * Team rosters grouped by outing ID for leaderboard team competitions.
   * @returns {Promise<{ success: boolean, teamsByOuting: Record<string, Array<{ teamId: string, teamName: string, playerIds: string[], playerNames: string[] }>> }>}
   */
  getOutingTeams: function() {
    return this.fetchJson("getOutingTeams");
  },

  /**
   * All course rows (URLs, images, par_indx) for outings UI.
   * @returns {Promise<{ success: boolean, courses: Object[] }>}
   */
  getCourses: function() {
    return this.fetchJson("getCourses");
  },
};
