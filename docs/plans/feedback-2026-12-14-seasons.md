# Feedback work package — 2026-12-14: seasons

Split from [feedback-2026-12-14.md](feedback-2026-12-14.md) to be built as its own piece of work. Times are Dublin time.

| Item | Reports | Kind | Size |
|---|---|---|---|
| [1. Seasons: current year on BGS, older years in theGolfApp](#item-1-seasons-current-year-on-bgs-older-years-in-thegolfapp) | 511948da | idea | L |

Decision made in review (by the reporter, mrjohnpower): copy nothing; filter by year (BGS shows the current year, theGolfApp gets a year picker). Settle the open questions below before building.

Builds on item 1 of [feedback-2026-12-14.md](feedback-2026-12-14.md#item-1-next-outing-after-the-season-ends) (`getNextOuting` returning `lastOuting`), built in b8884af.

---

## Item 1: Seasons: current year on BGS, older years in theGolfApp

**Reports:** `511948da` idea, `outings-2026`, 10 Dec 10:40, mrjohnpower

**What was reported:** A way to set up a new year of outings for Botanic, while keeping previous years so you can go back to old outings and players' results. The reporter suggests theGolfApp as the store of past years and BGS as the place for the current year only.

**What exists today:**
- All outings and scores live in `thegolfapp.outings` / `thegolfapp.scores` for society `botanic`, keyed by date. Nothing is deleted at year end, so past years are already kept. Handicap adjustments have a `season_year`.
- BGS assumes 2026 in many places: `outings-2026.html` (and "Outings for 2026" in every page's menu), `OutingsConfig.OUTINGS_2026` (hard-coded images and links, used by the Next Outing card and to filter the scorecard's course list at [scorecard.js:445-470](../../assets/js/pages/scorecard.js#L445-L470)), and the gallery's year albums.
- `getOutings` ([index.ts:711](../../supabase/functions/bgs-api/index.ts#L711)) and `loadScores` return every year. Once 2027 outings exist, the leaderboard's **Overall Leaders** ("points over all outings") would mix 2026 and 2027.
- theGolfApp has no year picker on its outings, leaderboard or all-results pages.

**Direction (decided):** copy nothing. BGS shows the current season; theGolfApp shows any year.

**Change (BGS):**
- One shared notion of "current season" in `bgs-api`: the year of the next outing, or if there is none, the year of the most recent outing. So BGS switches to 2027 when the first 2027 outing is created in theGolfApp, and stays on 2026 until then.
- `getOutings`, `loadScores` and `getNextOuting` take an optional `year`, defaulting to the current season, and return `seasonYear`.
- Rename `outings-2026.html` to `outings.html`, titled "Outings for <year>", and keep `outings-2026.html` as a small redirect. Update the menu text and link on every page.
- Replace `OutingsConfig.OUTINGS_2026` with data from the `courses` table (image, club URL, map link): the scorecard's course list comes from the season's outings, and the config file goes once nothing reads it.
- Leaderboard: Overall Leaders counts the current season only.
- Enter Group Score (`assets/js/pages/group-score.js`, added after this plan was written) offers courses from every year's outings; limit it to the season's outings like the scorecard.
- Admins set up a new season's outings in theGolfApp as now; BGS adds no admin pages.

**Change (theGolfApp, its own repo):** a year picker on the outings, leaderboard and all-results pages, defaulting to the current year. Raise it there as its own work item.

**Open questions to settle before building:**
1. Does the season start on BGS when the first new outing is created (as above), or on 1 January?
2. Should handicaps and handicap history run across years (as now) or restart per season?
3. Should BGS link to theGolfApp for past years (e.g. "Previous seasons" in the menu)?
4. Do the editor's notes on the home page need a season too, or stay as they are?

**Files:** `supabase/functions/bgs-api/index.ts`, `assets/js/utils/bgs-data.js`, `assets/js/components/next-outing.js`, `assets/js/pages/scorecard.js`, `assets/js/pages/group-score.js`, `assets/js/pages/leaderboard.js` (and `assets/js/utils/leaderboard-shared.js`), `outings-2026.html` → `outings.html`, `components/` header and every page's menu, `assets/js/config/outings-config.js` (retire), `sw.js`.

**Docs to update:** `docs/SUPABASE_API_CONTRACT.md`, `CLAUDE.md` (page list: `outings` instead of `outings-2026`), `sw.js` `SHELL` and `CACHE`.

**Verify:** In a test, add a dummy 2027 outing for `botanic` dated in the future (then remove it): the outings page shows only it, titled "Outings for 2027"; the Next Outing card shows it; the leaderboard's Overall Leaders is empty for 2027. Remove the outing: everything is back on 2026.

**Size:** L (BGS part); the theGolfApp year picker is separate.
