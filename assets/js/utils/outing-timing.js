// Which outing a score belongs to, from bgs-api getOutings rows ({ outingId, date, time, courseName }).
// Used by the Scorecard pages and Enter Group Score.

const OutingTiming = {
  /** An outing still counts as "upcoming" until this long after its start time. */
  IN_PLAY_MS: 5 * 60 * 60 * 1000,

  /** Course names compared without case, spaces or '+'. */
  normalizeCourseName: function(courseName) {
    if (courseName == null) return '';
    return String(courseName)
      .replace(/\+/g, ' ')
      .replace(/ /g, ' ')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '');
  },

  /**
   * Outing date + time as a Date. Dates are "YYYY-MM-DD", times "HH:MM" (or empty).
   * @returns {Date|null}
   */
  parseOutingDateTime: function(dateStr, timeStr) {
    if (!dateStr) return null;
    let raw = String(dateStr).trim();
    const gmtIdx = raw.search(/\s(00:00:00|GMT|\d{2}:\d{2}:\d{2})/);
    if (gmtIdx !== -1) raw = raw.substring(0, gmtIdx).trim();
    let dateOnly = raw.split('T')[0];
    if (dateOnly.indexOf('-') === -1) dateOnly = raw;
    const timePart = (timeStr && String(timeStr).trim()) ? String(timeStr).trim() : '00:00';
    let d = new Date(dateOnly + 'T' + timePart);
    if (!isNaN(d.getTime()) && d.getFullYear() >= 2000 && d.getFullYear() <= 2100) return d;
    d = new Date(dateOnly);
    if (!isNaN(d.getTime()) && d.getFullYear() >= 2000 && d.getFullYear() <= 2100) return d;
    return null;
  },

  /**
   * The outing on a course that a score is for: the next one on that course that hasn't finished
   * (start + IN_PLAY_MS still ahead), otherwise the most recent one. Outings must be in date order.
   * @param {Array} outings
   * @param {string} courseName
   * @returns {Object|null} the outing row
   */
  outingForCourse: function(outings, courseName) {
    const list = outings || [];
    const norm = this.normalizeCourseName(courseName);
    if (!norm) return null;
    const now = Date.now();
    for (let i = 0; i < list.length; i++) {
      if (this.normalizeCourseName(list[i].courseName) !== norm) continue;
      const start = this.parseOutingDateTime(list[i].date, list[i].time);
      if (start && start.getTime() + this.IN_PLAY_MS > now) return list[i];
    }
    for (let j = list.length - 1; j >= 0; j--) {
      if (this.normalizeCourseName(list[j].courseName) === norm) return list[j];
    }
    return null;
  }
};
