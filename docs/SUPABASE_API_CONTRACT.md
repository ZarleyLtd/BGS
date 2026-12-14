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

## Actions

| Action | Method | Purpose |
|--------|--------|---------|
| `getSociety` | GET | `{ success, society: { societyId, societyName, status, … } }` — `societies` row for botanic (`status` e.g. `O10` / `OAP` drives leaderboard overall). |
| `getOutings` | GET | `{ success, outings: { outingId, date, time, courseName, comps }[] }` — all `outings` for botanic, date ascending. |
| `getCourses` | GET | `{ success, courses: { courseName, parIndx, courseURL, courseMaploc, clubName, courseImage }[] }` — all `courses` (for outings page / imagery). |
| `getEditorNotesRows` | GET | `{ success, rows: unknown[][] }` — from `societies.captains_notes` (botanic); first column = paragraph text per row. |
| `getCourseDefs` | GET | `{ success, courses: { [name]: { pars: number[], indexes: number[] } } }` — from `courses.par_indx` for courses that appear on botanic `outings`. |
| `getSocietyPlayers` | GET | `{ success, players: { playerId, playerName, visitor }[] }` — from `players` for botanic. `visitor` is `true` for guest / non-member players (default `false`). See [VISITOR_LEADERBOARD_ENCODING.md](./VISITOR_LEADERBOARD_ENCODING.md). |
| `getNextOuting` | GET | `{ success, outing: null \| Outing, lastOuting: null \| Outing }` where `Outing` is `{ outingId, date, time, courseName, comps, clubName, courseUrl, courseMaploc, courseImage }`. `outing` is the earliest `outings` row with `outing_date >= today`; `lastOuting` is the latest with `outing_date < today`. Both joined to `courses`. |
| `loadScores` | GET/POST | `{ success, scores: Score[] }` — optional `limit` (default 50, max 5000), `playerName`, `course`, `outingId` (only that outing's scores; Enter Group Score uses it). Each score has `playerId` and `timestamp`. |
| `checkExistingScore` | GET/POST | `{ success, exists, score? }` — query/body: `playerName`, `course`. If multiple scores match, returns the **latest** by `score_timestamp`. |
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
