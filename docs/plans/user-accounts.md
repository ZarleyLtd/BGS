# Plan: user accounts for BGS

Status: step 1 in review (theGolfApp PR #14, column applied 2026-12-09). Steps 2–6 in review (BGS PR).
BGS site: https://zarleyltd.github.io/BGS/ — set as botanic's `website_url` only after the BGS PR is live.
BGS reset wording must match the message: "Connect → Forgot password".

## Decisions

- **One account system.** BGS uses theGolfApp's Connect-style accounts (tables `thegolfapp.accounts`,
  `account_societies`, `invites`, `sessions`; actions in `golfapp-api/accounts.ts`) with society `botanic`.
  Registering on BGS *is* registering in theGolfApp, linked to a Botanic player.
- **Invite only.** Invites tie a one-time code to a Botanic player; nobody can claim someone else's player.
- **Who uses which site.** The captain and the admin use theGolfApp to manage Botanic: issuing invites and reset codes
  there. Players are always sent to the **BGS site** by invite and reset messages. A player can still connect on theGolfApp
  for Botanic if they have a link, but nothing sends them there.
- **Identity only, for now.** Being Connected locks nothing. Guests can still enter scores and upload photos.
- **Same account, separate sign-in.** The same nickname and password work on both sites, but you Connect on each
  site separately (they're on different domains, so they can't share browser storage).

## 1. theGolfApp: invite and reset messages link to the society's website

- Migration (shared Supabase process): `alter table thegolfapp.societies add column website_url text null`. Set it
  for `botanic` to the BGS site URL. Expose it through `getSociety` and the society admin page.
- `assets/js/pages/society-admin-accounts.js` → `inviteLink()` / `codeHtml()`: if the society has a `website_url`, the
  link is `<website_url>?invite=<code>` and the message names that site (for example "join Botanic Golf Society").
  Otherwise it links to theGolfApp as it does today.
- `assets/js/pages/admin-accounts.js` (reset code message): if the account's societies are all on a website (for
  example a Botanic-only player), point the message at that site. Accounts in other societies, or in none, keep the
  theGolfApp link.
- Connecting on theGolfApp itself is unchanged, so a Botanic player with a theGolfApp link can still connect there.

## 2. BGS: configuration

- `assets/js/config/app-config.js`: add `accountsApiUrl` (the `golfapp-api` URL) and `societyId: 'botanic'`.
- Account actions go straight to `golfapp-api` (`previewInvite`, `registerAccount`, `redeemInvite`, `connectAccount`,
  `whoAmI`, `signOut`, `resetPassword`). No account logic is copied into `bgs-api`.
- `bgs-api` is unchanged for now. When we want to record who did something, or to lock actions to signed-in members,
  add a small session check there that reads `thegolfapp.sessions` by token hash.

## 3. BGS: sign-in code (`assets/js/utils/account-session.js`)

- Based on theGolfApp's `account-session.js`, retargeted:
  - storage keys `bgs_session_token` and `bgs_session_account`; event `bgs-account-change`;
  - the society is always `botanic`, with no society switcher;
  - the Connect, Register (invite code, nickname, password) and Reset password (nickname, reset code, new password) dialogs;
  - re-check the session with whoAmI when a page loads; Sign out tells the server;
  - `?invite=<code>` on any page: a guest gets Connect, with *Register new user* opening Register with the code filled
    in. Someone already connected gets a one-tap confirmation, with *Not me*.
- An account with no Botanic link can still sign in, but sees "not linked to a Botanic player — ask the captain
  for an invite".

## 4. BGS: header Connect button

- Add a Connect button (it shows the nickname once signed in) to the header/nav in `components/`, then paste it into
  every `.html` page.
- Add the script tag in the utils position of the load order, with styles in `style.css`, using the brief-message
  and confirm-dialog patterns.

## 5. BGS: identity features

- The scorecard picks the signed-in member's player by default. They can still change it.

## 6. Docs and rollout

- Update `docs/SUPABASE_API_CONTRACT.md` (account actions go to golfapp-api), CLAUDE.md, and theGolfApp's
  `docs/SCHEMA_ACCOUNTS.md` (the `website_url` behaviour).
- Order: theGolfApp PR (migration and link changes) → set `website_url` for botanic → BGS PR.
- Test: issue an invite in theGolfApp → the link opens BGS → register → the account appears in theGolfApp linked to
  the Botanic player → connect on BGS and on theGolfApp with the same nickname. Then issue a reset code: the message
  points to BGS, and the reset works there.

## Later

- Feedback reports for BGS (on hold until accounts exist).
- Optionally, require a Connected account for score entry and uploads, and limit deletes to captains.
