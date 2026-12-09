// BGS backend — Supabase Edge Function (bgs-api)
// Set apiUrl after deploy: https://<project-ref>.functions.supabase.co/bgs-api

const AppConfig = {
  /**
   * Single Edge Function URL for all BGS read/write operations.
   */
  apiUrl: "https://yzyipxvlsoxfphwobfkb.functions.supabase.co/bgs-api",

  /**
   * User accounts are theGolfApp accounts: Connect, Register and Reset call theGolfApp's API
   * (utils/account-session.js) for this society, so a BGS account is a theGolfApp account linked
   * to a Botanic player.
   */
  accountsApiUrl: "https://yzyipxvlsoxfphwobfkb.functions.supabase.co/golfapp-api",
  societyId: "botanic",

  /** theGolfApp site, where the captain and admins manage the society (invites, reset codes). */
  golfAppUrl: "https://zarleyltd.github.io/theGolfApp/",
};
