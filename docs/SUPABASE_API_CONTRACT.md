# BGS Supabase API (`bgs-api`)

Public Edge Function. All responses are JSON with `success: boolean`. Errors use `success: false` and `error: string`.

**Data source:** Postgres schema **`thegolfapp`**, fixed society **`botanic`** (no `societyId` parameter on the public BGS API). Reads/writes use the same tables as the main Golf App for that society.

## POST body

Compatible with the legacy Apps Script client:

- `Content-Type: application/x-www-form-urlencoded` with a single field `data` whose value is JSON: `{"action":"...","data":{...}}`
- Or `Content-Type: application/json` with the same object shape.

`saveScore` with no matching **outing** for the given `date` + `course` returns **HTTP 400** with `{ success: false, error: "..." }`.

## GET

Query parameter `action` is required. Additional parameters are passed as query keys (e.g. `loadScores` uses `limit`, `playerName`, `course`).

## Seasons

Botanic's outings belong to seasons. A season ends on `societies.season_end` (`MM-DD`, default `12-31`, set in theGolfApp's society admin) and is keyed by the calendar year it ends in. The rule is in `supabase/functions/bgs-api/season.ts`, which must stay identical to theGolfApp's `golfapp-api/season.ts`.

- **Current season** (the schedule): the season of the next outing (today or later), or if there is none, of the latest outing. It moves to a new season as soon as that season's first outing is created.
- **Results season:** the latest season, up to the current one, with at least one score. The leaderboard uses it, so last season's standings stay up until the new season's first score.

Actions marked *season* take an optional `season`: a year (`2026`), `current`, or `results`. Their default is given per action. They return `seasonYear` (the key) and `seasonLabel`: `"2026/27"` when that season's outings fall in two calendar years, otherwise the one year.

## Actions

| Action | Method | Purpose |
|--------|--------|---------|
| `getSociety` | GET | `{ success, society: { societyId, societyName, status, seasonEnd, … } }` — `societies` row for botanic (`status` e.g. `O10` / `OAP` drives leaderboard overall). *Season*, only when `season` is given: then `status` is that season's frozen settings from `thegolfapp.society_season_settings` if there is a row, otherwise the current `status`, and the response has `seasonYear` / `seasonLabel`. |
| `getOutings` | GET | `{ success, seasonYear, seasonLabel, outings: { outingId, date, time, courseName, comps, blurLeaderboard }[] }` — the season's `outings` for botanic, date ascending. *Season*, default `current`. |
| `getCourses` | GET | `{ success, courses: { courseName, parIndx, courseURL, courseMaploc, clubName, courseImage }[] }` — all `courses` (for outings page / imagery). |
| `getEditorNotesRows` | GET | `{ success, rows: unknown[][] }` — from `societies.captains_notes` (botanic); first column = paragraph text per row. |
| `getCourseDefs` | GET | `{ success, seasonYear, seasonLabel, courses: { [name]: { pars: number[], indexes: number[] } } }` — from `courses.par_indx` for courses on the season's botanic `outings`. *Season*, default `current`. |
| `getSocietyPlayers` | GET | `{ success, players: { playerId, playerName, visitor }[] }` — from `players` for botanic. `visitor` is `true` for guest / non-member players (default `false`). See [VISITOR_LEADERBOARD_ENCODING.md](./VISITOR_LEADERBOARD_ENCODING.md). |
| `getNextOuting` | GET | `{ success, outing: null \| Outing, lastOuting: null \| Outing }` where `Outing` is `{ outingId, date, time, courseName, comps, clubName, courseUrl, courseMaploc, courseImage }`. `outing` is the earliest `outings` row with `outing_date >= today`; `lastOuting` is the latest with `outing_date < today` **in the current season** (null once a new season has started and none of its outings is past). Both joined to `courses`; `courseImage` is a file in `assets/images/clubs/`. Also returns `seasonYear` / `seasonLabel` of the current season. |
| `loadScores` | GET/POST | `{ success, scores: Score[], seasonYear?, seasonLabel? }` — optional `limit` (default 50, max 5000), `playerName`, `course`, `outingId` (only that outing's scores, any season; Enter Group Score uses it). Without `outingId`: *season*, default `results`. Each score has `playerId` and `timestamp`. |
| `checkExistingScore` | GET/POST | `{ success, exists, score? }` — query/body: `playerName`, `course`. Only the current season's scores (a course played again in a new season is a new score). If multiple scores match, returns the **latest** by `score_timestamp`. |
| `saveScore` | POST | Body data: full score payload (`playerName`, `course`, `date`, …). Requires an existing outing for that date/course. Returns `{ success, message, timestamp }`. |
| `deleteScore` | POST | Body data: `playerName`, `course`, `date`, `timestamp` (must match stored row). |
| `listGalleryUploads` | GET/POST | `{ success, photos: { id, url, uploadedAt, byteSize }[] }` — Latest Uploads holding photos (`archived_at` is null), newest first, max 100. |
| `uploadGalleryPhoto` | POST | Body data: `base64`, `mimeType`, `uploaderToken` (session UUID), optional `originalFilename`. JPEG/PNG/WebP, max ~100KB. Returns `{ success, photo }` (token is not echoed). Rate-limited per IP. |
| `deleteGalleryPhoto` | POST | Body data: `id`, `uploaderToken`. Deletes only if the token hash matches and the photo is still in Latest. |

Removed from this API (BGS site no longer uses them): `getFixtures`, `getHandicaps`, `getLeagueCells`, `getConfigKvRows`.

## User accounts (not `bgs-api`)

Accounts are **theGolfApp accounts**. Connect, Register, Reset password, invite links and Sign out call theGolfApp's
Edge Function **`golfapp-api`** (`AppConfig.accountsApiUrl`) with `societyId: "botanic"`, from
`assets/js/utils/account-session.js`. Registering on BGS creates a theGolfApp account linked to a Botanic player.
Actions used: `previewInvite`, `registerAccount`, `connectAccount`, `whoAmI`, `signOut`, `resetPassword`,
`redeemInvite`. Their contract is theGolfApp's `docs/SUPABASE_API_CONTRACT.md` → *Accounts and roles*.

Invites and reset codes are issued in theGolfApp by the captain or an admin. Botanic's `societies.website_url` is this
site, so player invite links arrive here as `?invite=<code>`, and player reset messages say "Connect → Forgot password".
Apart from the feedback actions below, `bgs-api` doesn't read sessions: accounts are identity only (the scorecard
defaults to your player).

## Feedback reports

Bugs and ideas from the report button (spec: `cursor-sites-shared/feedback/FEEDBACK_REPORT.md`), in
`supabase/functions/bgs-api/feedback.ts`. POST only. These actions need the theGolfApp session: `ApiClient.post` sends
`sessionToken` (from `AccountSession.token()`) beside `action` and `data`, and bgs-api checks it against
`thegolfapp.sessions`. Errors: 401 `errorCode: "AUTH_REQUIRED"`, 403 `"FORBIDDEN"`, 429 `"RATE_LIMITED"`.
Stored in `thegolfapp.bgs_feedback_reports`; pictures in the private bucket `bgs-feedback`.

| Action | Who | Data → result |
|--------|-----|---------------|
| `submitFeedback` | admins (`mayReport`) | `kind` (`bug`/`idea`), `description` (≤ 5,000), `page`, `url` (secret parameters removed), `appVersion`, `context` (≤ 30 KB), `pageText` (≤ 60 KB), `images[]: { base64, mimeType }` (≤ 3, ≤ 1 MB each) → `{ id }`. 30 an hour per account. |
| `listFeedback` | connected: own reports; admin: all (`mine: true` for own) | `status` (or `all`), `before`, `limit` → `{ reports[], counts, nextBefore, canReport, canReview }` |
| `getFeedback` | the reporter, an admin | `id` → `{ report }` with `context`, `pageText`, `images[]: { url }` (signed, 1 hour) |
| `setFeedbackStatus` | admin | `id`, `status` (`new`/`planned`/`done`/`declined`/`duplicate`), optional `reviewNote`, `planRef`, `duplicateOf` (required for `duplicate`) |
| `editFeedback` | admin; the reporter while `new` (otherwise 409) | `id`, optional `kind`, `description`, `images[]: { index, base64, mimeType }` (replaces the stored picture at that 0-based position with a marked copy, ≤ 1 MB), `addImages[]: { base64, mimeType }` (adds pictures after the stored ones, 3 in all). A key left out keeps its value → `report` as `getFeedback` returns it |
| `deleteFeedback` | admin; the reporter while `new` | `id`; deletes the pictures too |

## Score object (camelCase)

Matches the legacy sheet/API: `playerId`, `playerName`, `course`, `date` (YYYY-MM-DD), `handicap`, `holes` (length 18, `""` or stroke count), `holePoints`, `totalScore`, `totalPoints`, `outScore`, `outPoints`, `inScore`, `inPoints`, `back6Score`, `back6Points`, `back3Score`, `back3Points`, `timestamp` (ISO). `playerId` is the canonical foreign key into `players`; clients should prefer it over `playerName` for visitor/handicap lookups.
