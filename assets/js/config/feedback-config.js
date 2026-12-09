/**
 * BGS settings for the shared feedback report button (assets/js/components/feedback-report.js, synced
 * from cursor-sites-shared/feedback/; never edit that copy). Loaded after account-session.js and
 * api-client.js, and before feedback-report.js. Spec: cursor-sites-shared/feedback/FEEDBACK_REPORT.md.
 *
 * Reports go to bgs-api (thegolfapp.bgs_feedback_reports), signed with the theGolfApp session.
 */
var FeedbackReportConfig = {
  cachePrefix: 'bgs-shell-',
  accountEvent: 'bgs-account-change',
  libUrl: 'assets/js/vendor/modern-screenshot.js',
  logoPng: 'assets/icons/jpLogo-white-rotated-2000.png',
  ready: function () {
    return typeof AccountSession !== 'undefined' && AccountSession.ready ? AccountSession.ready() : null;
  },
  /** Keep in step with mayReport() in supabase/functions/bgs-api/feedback.ts (admin only for now). */
  canReport: function () {
    return typeof AccountSession !== 'undefined' && AccountSession.isAdmin();
  },
  submit: function (payload) {
    return ApiClient.post('submitFeedback', payload);
  },
  reportsUrl: function () {
    return 'feedback.html';
  },
  /** The dialog uses the account dialog's card, fields and inputs (assets/css/account.css, feedback.css). */
  ui: {
    card: 'account-dialog__card feedback-dialog__card',
    head: 'account-dialog__head',
    title: 'account-dialog__title',
    aside: 'account-dialog__aside',
    body: 'account-dialog__body',
    hint: 'account-dialog__hint',
    error: 'account-dialog__error',
    actions: 'account-dialog__actions',
    field: 'account-dialog__label',
    label: 'bgs-feedback__label',
    input: 'account-dialog__input',
    button: 'bgs-btn',
    primary: 'bgs-btn--primary',
    quiet: 'bgs-btn--quiet',
    small: 'bgs-btn--small'
  }
};
