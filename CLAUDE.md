# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static website for the BGS golf society (Botanic): outings, leaderboard, handicaps, scorecards and a photo gallery. Plain HTML + vanilla JS, no build step. Data comes from the Supabase Edge Function `bgs-api`, which reads and writes the **`thegolfapp`** schema for society **`botanic`**, the same tables as theGolfApp (`../theGolfApp`).

## Dev server / port

There's no dev server script. Serve the folder statically from the project root:

```powershell
npx serve .        # http://localhost:3000
```

(`python -m http.server 8000` also works, on http://localhost:8000.) The frontend calls the deployed `bgs-api` URL in `assets/js/config/app-config.js`, so local pages hit live data.

## Commands

```powershell
supabase functions deploy bgs-api --no-verify-jwt                    # deploy the Edge Function
powershell -ExecutionPolicy Bypass -File scripts\generate-gallery-manifest.ps1   # rebuild assets/data/gallery-manifest.json
cd scripts; npm install; cd ..                                       # once, for the node scripts
node scripts/archive-gallery-uploads.mjs --list                      # needs scripts/.env (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
```

There are no automated tests.

## Architecture

- **HTML components:** the shared header, nav, footer and hero live in `components/*.html` and are **pasted into every page** (there's no include system). When asked to change the header or footer, update `components/` first, then copy the change into every `.html` file.
- **JS layout:** `assets/js/config/` (`app-config.js` holds `AppConfig.apiUrl`; also outings and gallery config), `utils/` (`bgs-data.js` GET helpers, `api-client.js` POST/GET for scores, formatters, `handicap-rules.js`, shared UI such as `brief-message.js` and `confirm-dialog.js`), `components/` (reusable UI such as league standings, knockout renderer and gallery upload), `pages/` (one module per page), and `main.js` (router).
- **Script load order in each HTML page:** config → utils → components → pages → main.js.
- **No duplication:** put common code in `utils/` or `components/`, never copy it between pages. When changing behaviour, update the shared utils or components first, then the page modules.
- **Backend:** `supabase/functions/bgs-api`. The API contract is in `docs/SUPABASE_API_CONTRACT.md`. Responses are `{ success, ... }` or `{ success: false, error }`. POST accepts form-encoded `data=<json>` (legacy Apps Script compatible) or JSON `{action, data}`. `saveScore` needs an existing outing for that date and course.
- **User accounts:** these are theGolfApp accounts. `utils/account-session.js` (the Connect chip in the header on every page) calls theGolfApp's `golfapp-api` (`AppConfig.accountsApiUrl`) for society `botanic`, so registering here creates a theGolfApp account linked to a Botanic player. The captain and admins issue invites and reset codes in theGolfApp. Botanic's `societies.website_url` is this site, so those links arrive here as `?invite=<code>`. Players always connect here; don't add account management pages to BGS. Accounts are mostly identity only: the scorecard defaults to your player. The one locked page is Enter Group Score (`group-score.html`), which needs a connected account (`AccountSession.gatePage`); bgs-api itself doesn't check sessions for scores.
- **Installable app (PWA):** `manifest.json`, `sw.js` and `assets/icons/` (generated from `assets/images/botanic.jpg` on its `#474747` background). Every production page has the theme-color, icon, apple-touch-icon and manifest tags plus `assets/js/utils/pwa.js` straight after its `<title>`. Copy those to any new page. Every production page also has `body[data-page]`, the two feedback stylesheets and the report button's scripts (see *Feedback reports*). `sw.js` precaches the pages and their JS and CSS. When a page gains a JS or CSS file, or a page is added, add it to `SHELL` and bump `CACHE` (`bgs-shell-vN`). A missing file makes the whole precache fail.
- **Seasons:** BGS shows only the current season; theGolfApp shows past seasons. `bgs-api` works out the season from the outing dates and Botanic's season end (`supabase/functions/bgs-api/season.ts`, an identical copy of theGolfApp's `golfapp-api/season.ts`; keep them in step). Outings, the Next Outing card, the scorecard and Enter Group Score use the current season; the leaderboard uses the latest season with scores. Nothing in BGS names a year: `outings.html` is titled from the API (`outings-2026.html` is a redirect for old links). A new season needs no BGS change: admins add its courses (with an image file, also copied into `assets/images/clubs/` here) and outings in theGolfApp. The process is in `docs/plans/feedback-2026-12-14-seasons.md`.
- **Legacy:** `backend/code.gs` (Google Apps Script plus Sheets) and `scripts/migrate-sheets-to-supabase.mjs` (the old `bgs` schema) are deprecated. Don't use them unless asked.
- `rnrREADME.md` belongs to another project and is kept for reference. **Do not change it.**

## Feedback reports

The shared CursorSites report button (spec `../cursor-sites-shared/feedback/FEEDBACK_REPORT.md`). The `jp-feedback-review` skill reviews the reports.

- **Table:** `thegolfapp.bgs_feedback_reports` on Supabase project `yzyipxvlsoxfphwobfkb` (migration `20261209205448_bgs_feedback_reports.sql`). BGS has no schema of its own, so its table lives in `thegolfapp` under a `bgs_` name. It is **not** theGolfApp's `thegolfapp.feedback_reports`; never read or write that one from here.
- **Bucket:** `bgs-feedback` (private; `<reportId>/<n>.jpg`).
- **Tenant:** none. Every report is about the Botanic site, and there's no society column.
- **Reporters** are theGolfApp accounts: `ApiClient.post` sends `sessionToken`, and `readActor()` in `supabase/functions/bgs-api/feedback.ts` checks it against `thegolfapp.sessions`. `reporter_handle` is the theGolfApp nickname.
- **Who may report:** admins only. `mayReport()` in `supabase/functions/bgs-api/feedback.ts` and `canReport()` in `assets/js/config/feedback-config.js` must agree.
- **Reports page:** `feedback.html` + `assets/js/pages/feedback.js`, linked as **Reports** after Connect in the header menu (`li.nav-admin-only`, hidden unless `body.account-admin`). It's open to connected accounts: reporters see their own reports and admins see all of them.
- **Client files:** `assets/js/components/feedback-report.js`, `assets/css/feedback-report.css` and `assets/js/vendor/modern-screenshot.js` are synced by `../cursor-sites-shared/scripts/sync-ui.ps1`; never edit them here. The BGS theme and the Reports page styles are in `assets/css/feedback.css`, linked after `style.css` on every page.
- **Page → files** (`page` is `body[data-page]`): `<name>` is `<name>.html`. Page scripts are in `assets/js/pages/<name>.js` where one exists (`gallery`, `group-score`, `handicap-history`, `leaderboard`, `scorecard`, `scorecard-sidescroll`, `feedback`). `index` and `outings` use inline scripts plus `assets/js/components/` (`next-outing.js`, `editor-notes.js`). Shared code is in `assets/js/utils/` and `assets/js/components/`.
- **Local review files** go in `.feedback/` (git-ignored).

## Gallery holding photos

"Latest Uploads" is a live Supabase holding album (table `thegolfapp.gallery_uploads`, bucket `bgs-gallery-uploads`). Year albums are files under `assets/images/Gallery/{year}` (or `General`). The website must never write holding photos into those folders. To move holding photos into an album:

```powershell
node scripts/archive-gallery-uploads.mjs --list
node scripts/archive-gallery-uploads.mjs --album 2026        # or --album General
powershell -ExecutionPolicy Bypass -File scripts\generate-gallery-manifest.ps1
```

Then commit the new images together with `assets/data/gallery-manifest.json`. To delete junk instead of archiving it, run `node scripts/archive-gallery-uploads.mjs --delete --yes`. More detail is in `scripts/README.md`.

## Rules

- Use relative paths only (`assets/css/style.css`, not `/assets/...`). Never add `http://localhost` or drive letters such as `C:/Users/` to the site.
- The Supabase project `yzyipxvlsoxfphwobfkb` ("Apps") is shared with other CursorSites apps.

## Edison tickets

GitHub issues labelled `edison` come from Edison, the ticket tracker. When asked to implement one:

1. Read the issue body, comments and linked screenshots.
2. If a PR for the issue is already open, continue on that branch rather than opening a new PR, and act on every note left since the last round, oldest first.
3. Otherwise, work on a new branch and open a PR that references the issue. Don't merge it.
4. Comment a short summary of what changed and how to review it.
5. When the round is on the PR, swap the `stage:working` label for `stage:review`, even when no code change was needed.
6. If you're blocked, comment the question and swap `stage:working` for `stage:needs-input`.
