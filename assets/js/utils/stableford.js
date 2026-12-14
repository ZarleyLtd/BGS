// Stableford scoring for BGS: shots received, hole points and the score payload bgs-api saveScore stores.
// Used by the Scorecard pages and Enter Group Score, so both save the same numbers.
// BGS rule: a hole with no strokes (blank or 0) is not played and scores 0 points.

const Stableford = {
  /**
   * Shots received on a hole.
   * @param {number} handicap
   * @param {number} strokeIndex — 1-18
   * @returns {number}
   */
  shotsReceived: function(handicap, strokeIndex) {
    const hc = parseInt(handicap, 10) || 0;
    const idx = parseInt(strokeIndex, 10) || 0;
    if (idx <= hc) return Math.floor((hc - idx) / 18) + 1;
    return Math.floor(Math.max(hc - idx, 0) / 18);
  },

  /**
   * Stableford points for one hole; 0 when the hole has no strokes.
   * @param {number|null} strokes
   * @param {number} par
   * @param {number} strokeIndex
   * @param {number} handicap
   */
  holePoints: function(strokes, par, strokeIndex, handicap) {
    const s = parseInt(strokes, 10) || 0;
    if (s <= 0) return 0;
    const net = s - this.shotsReceived(handicap, strokeIndex);
    return Math.max((parseInt(par, 10) || 0) - net + 2, 0);
  },

  /**
   * A hole entry as strokes: null when blank or 0 (not played), else the number.
   * @param {*} value — '', null, 0 or a number / numeric string
   * @returns {number|null}
   */
  holeValue: function(value) {
    if (value === null || value === undefined) return null;
    const n = parseInt(String(value).trim(), 10);
    return isNaN(n) || n <= 0 ? null : n;
  },

  /**
   * Points for all 18 holes.
   * @param {Array<number|null>} holes
   * @param {number[]} pars
   * @param {number[]} indexes
   * @param {number} handicap
   * @returns {number[]}
   */
  pointsForHoles: function(holes, pars, indexes, handicap) {
    const pts = [];
    for (let i = 0; i < 18; i++) pts.push(this.holePoints(holes[i], pars[i], indexes[i], handicap));
    return pts;
  },

  /**
   * The score fields bgs-api saveScore stores: holes (0 = not played), hole points and the
   * out / in / back-6 / back-3 totals used by the leaderboard's N-hole comps.
   * @param {Array<number|null>} holesIn
   * @param {number[]} pars
   * @param {number[]} indexes
   * @param {number} handicap
   */
  buildScorePayload: function(holesIn, pars, indexes, handicap) {
    const holes = [];
    for (let i = 0; i < 18; i++) holes.push(this.holeValue(holesIn[i]) || 0);
    const holePoints = this.pointsForHoles(holes, pars, indexes, handicap);
    const sum = function(arr, from, to) {
      let t = 0;
      for (let i = from; i < to; i++) t += arr[i];
      return t;
    };
    const outScore = sum(holes, 0, 9);
    const inScore = sum(holes, 9, 18);
    const outPoints = sum(holePoints, 0, 9);
    const inPoints = sum(holePoints, 9, 18);
    return {
      handicap: parseInt(handicap, 10) || 0,
      holes: holes,
      holePoints: holePoints,
      totalScore: outScore + inScore,
      totalPoints: outPoints + inPoints,
      outScore: outScore,
      outPoints: outPoints,
      inScore: inScore,
      inPoints: inPoints,
      back6Score: sum(holes, 12, 18),
      back6Points: sum(holePoints, 12, 18),
      back3Score: sum(holes, 15, 18),
      back3Points: sum(holePoints, 15, 18)
    };
  }
};
