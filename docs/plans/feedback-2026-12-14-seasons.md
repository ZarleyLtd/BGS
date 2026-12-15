# Feedback work package — 2026-12-14: seasons

**Closed (15 Dec 2026):** item 1 is done: BGS `2084e6f` (with `df22722`), theGolfApp `1d85a6f`. All checks passed, and report 511948da is marked done.

Split from [feedback-2026-12-14.md](feedback-2026-12-14.md) to be built as its own piece of work. Times are Dublin time.

| Item | Reports | Kind | Size |
|---|---|---|---|
| [1. Seasons: current year on BGS, older years in theGolfApp](#item-1-seasons-current-year-on-bgs-older-years-in-thegolfapp) | 511948da | idea | L |

Decision made in review (by the reporter, mrjohnpower): copy nothing; filter by year. BGS shows the current season only, and theGolfApp shows every year through a year picker. Settle the open questions below before building.

**Status (15 Dec 2026):** BGS part built and live (`2084e6f`, `bgs-api` deployed). theGolfApp items 1 and 2 are live; items 3 (year picker) and 4 (per-season settings) are live (`1d85a6f`). The season rules (current, results, per-season settings) are now shared functions in `season.ts`, the same file in both apps. **Tested (15 Dec 2026):** every check in *Verify: test checklist* below passed, including the 2027 test (added, checked and deleted, with 2026 showing again).

Builds on item 1 of [feedback-2026-12-14.md](feedback-2026-12-14.md#item-1-next-outing-after-the-season-ends) (`getNextOuting` returning `lastOuting`), built in b8884af.

---

## Item 1: Seasons: current year on BGS, older years in theGolfApp

**Reports:** `511948da` idea, `outings-2026`, 10 Dec 10:40, mrjohnpower

**What was reported:** A way to set up a new year of outings for Botanic, while keeping previous years so you can go back to old outings and players' results. The reporter suggests theGolfApp as the store of past years and BGS as the place for the current year only.

### What exists today

Live data on 14 Dec 2026: `botanic` has 9 outings and 196 scores, all in 2026. Handicap adjustments go back to 2021: historical imports for 2021–2025 (each with `season_year`), automatic ones for 2026, and 12 manual ones with no `season_year`.

- All outings and scores live in `thegolfapp.outings` and `thegolfapp.scores` for society `botanic`, keyed by date. Nothing is deleted at year end, so past years are already kept. A "season" exists nowhere as a record; it can only be derived from `outing_date`.
- BGS assumes 2026 in many places: `outings-2026.html` (and "Outings for 2026" in every page's menu), and `OutingsConfig.OUTINGS_2026` (hard-coded images, club links and map links). That config is used by the Next Outing card ([next-outing.js:186-193](../../assets/js/components/next-outing.js#L186-L193)) and to filter the scorecard's course list ([scorecard.js:397-425](../../assets/js/pages/scorecard.js#L397-L425)).
- The outings page already reads `getOutings` + `getCourses` from the API, so a 2027 outing would appear on it today, mixed in with 2026.
- `getOutings` ([index.ts:715](../../supabase/functions/bgs-api/index.ts#L715)), `loadScores` and `getCourseDefs` return every year. Once 2027 outings exist, the leaderboard's **Overall Leaders** ("points over all outings") would mix 2026 and 2027.
- `thegolfapp.courses` is shared by every society, and isn't per year. The 9 Botanic courses have `course_url` and `course_maploc` set, but `course_image` and `club_name` are empty. That's why BGS still needs `OutingsConfig` for the pictures. theGolfApp reads `course_image` as a file name under `assets/images/clubs/` and already has those files (`Corballis.png`, `Newlands.png` …), but the column is empty, so it shows its default image.
- The society's Overall competition settings (mode, "outings to count", visitors) are one value on `societies.status`, not per season. Per-outing competitions are in `outings.comps`, so they belong to the outing's year.
- The handicap index is one running value per player (`players.handicap_index`). The 2025 season-start "bulk discount" was imported as `historical` rows. There is no tool for a bulk start-of-season adjustment: in theGolfApp it would be one manual adjustment per player.
- The editor's notes on the home page are one text (`societies.captains_notes`).
- Automatic handicap adjustments store `season_year` as the calendar year of the outing date ([golfapp-api index.ts:464](../../../theGolfApp/supabase/functions/golfapp-api/index.ts#L464)).
- Gallery year albums are folders (`assets/images/Gallery/{year}`). A new year needs no code change: archive with `--album 2027` and the folder and manifest entry appear.
- theGolfApp has no year picker on its outings, leaderboard or all-results pages.

### Society season (year-end date)

Most societies' seasons match the calendar year, but not all. So each society gets a **season end date**, a day and month set in theGolfApp, defaulting to 31 December.

- **Storage:** a new column on `thegolfapp.societies`, `season_end text not null default '12-31'` (`MM-DD`, with a check constraint; 29 February isn't allowed). It's a theGolfApp schema change on the shared Apps project, so it goes through the `jp-shared-supabase` skill.
- **Which season a date is in:** a season ends on its end date and starts the day after the previous one. It's **named by the calendar year it ends in**. With the default `12-31`, season 2027 is 1 Jan–31 Dec 2027. With `10-31`, season 2027 is 1 Nov 2026–31 Oct 2027, so an outing on 15 Nov 2026 is in season 2027.
- **Label (decided, Q6):** the season's key is the year it ends in, used in URLs, `season_year` and the API. Its label shows both years, e.g. "2026/27", **only when that season's outings fall in two calendar years**; otherwise it's that one year, e.g. "2026". So Botanic, on `12-31`, always shows a single year.
- **One rule in both apps:** `seasonOf(date, seasonEnd)` → year. It's needed in `golfapp-api` and `bgs-api` (two Edge Functions in two repos, so it's written in each), and in each front end only where a page needs it. The copies must agree; a comment in each points at the other.
- **Setting it:** theGolfApp → Society admin → Profile, a "Season ends on" day and month. Changing it later reassigns past outings that fall between the old and new end dates to a different season. The field says so, and admins are expected to set it once.
- **Handicaps:** automatic adjustments store `season_year` from `seasonOf(outing date)`, not from the calendar year. The existing rows are all calendar-year seasons with Botanic on `12-31`, so they don't need a backfill.

### Setting up 2027: the process

This is what the captain or an admin does, once this plan is built. Everything is done in theGolfApp's society admin; BGS adds no admin pages.

1. **Courses (theGolfApp → Courses), before the outings.** For each 2027 course, check that a row exists with its pars and stroke indexes, club URL and map link. For a new course, add it. Set its **image** file name (for example `Corballis.png`) and **club name**. The image field needs the theGolfApp change below. Put the image in `assets/images/clubs/` in **both** sites: BGS and theGolfApp are separate sites, and the path is relative to each. Reusing a 2026 course is fine: course rows aren't per year, and its 2026 outing keeps pointing at the same row.
2. **Outings (theGolfApp → Society admin → Outings → + Add Outing).** Open society admin for Botanic (`society-admin.html?societyId=botanic`, the **Manage society** link). Every outing saved there is stored with `society_id = botanic`: the same society every year, with no new society or ID per season. Add the 2027 outings with date, time, course and competitions. Teams, if any, are set per outing as now.
3. **Season end and rules (Society admin → Profile).** Check that **Season ends on** is right; for Botanic it stays 31 December. Change the Overall competition and handicap rules only if the 2027 rules differ. Changing the Overall settings freezes the old ones for 2026 and earlier, so past tables don't change (theGolfApp item 4). **Do this after step 2:** the freeze protects seasons before the current one, and 2026 stays current until the first 2027 outing exists. Handicap rules apply from the next outing on.
4. **Start-of-season handicap changes**, if Botanic makes them (like 2025's bulk discount): enter a manual adjustment per player in theGolfApp before the first 2027 outing. See open question 2.
5. **New members:** add them as players in theGolfApp and send invites as now. Players who have left stay in the table, because their old scores point at them.
6. **Editor's notes:** rewrite them for 2027 in theGolfApp's Profile.
7. **Gallery:** when the first 2027 photos are archived, use `--album 2027`.

What happens on BGS, with no deploy needed:

- **As soon as the first 2027 outing is saved** (say in November 2026), BGS's current season becomes 2027 (see open question 1 for the alternative). The menu reads "Outings for 2027", the outings page lists only 2027, the Next Outing card shows the first 2027 outing, and the scorecard and Enter Group Score offer only 2027 courses.
- **The leaderboard** keeps showing the 2026 results until the first 2027 score is saved (decided, question 1b). It then shows 2027 only.
- **2026 disappears from BGS** and is seen in theGolfApp instead: its outings, leaderboard and all-results pages, using the year picker.

### Impact on prior years

| What | 2026 and earlier, after 2027 starts | Where to see it |
|---|---|---|
| Outings, scores, teams | Unchanged in the database; nothing is copied, moved or deleted | theGolfApp, year picker |
| Leaderboard and Overall Leaders | Computed from that year's outings only | theGolfApp, year picker |
| Per-outing competitions (`comps`) | Stored on each outing, so a year keeps its own | theGolfApp |
| Overall competition settings (mode, outings to count) | **Kept per season** (decided, Q5). Today it's one value for all years, so changing "outings to count" for 2027 would recompute 2026: in theGolfApp's year picker, and on BGS over the winter while its leaderboard still shows 2026. theGolfApp item 4 freezes each season's settings when they change | Both |
| Handicap index | Carries on from the end of 2026; it isn't reset | BGS and theGolfApp |
| Handicap history | All years, as now: it's one running chain per player | BGS handicap history page and theGolfApp |
| Scorecards for a past outing | Not offered on BGS (season courses only); viewable through theGolfApp's results | theGolfApp |
| Course rows | Shared; editing a course's image or URL changes it for every year it was played | Both |
| Gallery year albums | All years stay on BGS (the photos aren't in theGolfApp) | BGS gallery |
| Editor's notes | Overwritten; the 2026 text isn't kept | — |

The one exception to "BGS shows the current year only" is the gallery and handicap history. Photos exist only on BGS, and a handicap is one value that carries across years.

### Change (BGS)

- **Season in `bgs-api`.** Read `societies.season_end` for `botanic`, and use `seasonOf()` (see *Society season*) to put every outing in a season. `currentSeason()` is the season of the next outing (today or later), or if there's none, the season of the most recent outing. `resultsSeason()` is the season of the most recent outing that has scores (decided, question 1b). The `year` filters below are date ranges worked out from `season_end`, not calendar years.
- **API.** `getOutings`, `getCourseDefs`, `loadScores` and `getNextOuting` take an optional `year`. The outings, course and next-outing calls default to `currentSeason()`; `loadScores` defaults to `resultsSeason()`. Every response returns `seasonYear`. `getNextOuting`'s `lastOuting` is also limited to the season, so the card never shows a 2026 outing once 2027 has begun.
- **Outings page.** Rename `outings-2026.html` to `outings.html`, titled "Outings for <season label>" from `seasonYear`, and keep `outings-2026.html` as a small redirect for old links and installed apps. The menu text becomes "Outings" on every page and in `components/`. A fixed label avoids every page calling the API to learn the year.
- **Course images and links from the `courses` table.** Read `courseImage` as `assets/images/clubs/<file>`, like theGolfApp. Copy theGolfApp's `assets/images/clubs/*.png` into BGS's `assets/images/clubs/`. BGS's own `assets/images/2026-*.png` have the 2026 date and time printed on them, so they retire with the config; the card already prints the date under the picture. `course_image` and `club_name` for the 9 Botanic courses were set on 15 Dec (theGolfApp item 2). Then retire `OutingsConfig` and `outings-config.js`, and drop it from every page and `sw.js`.
- **Scorecard and Enter Group Score.** The course list comes from the season's outings (`getCourseDefs` for the season), replacing the `OUTINGS_2026` filter in `scorecard.js` and the all-years list in `group-score.js`.
- **Leaderboard.** Overall Leaders and the outing tabs use `loadScores` for `resultsSeason()`. The Overall settings come from that season too: `getSociety` (or the leaderboard's call) returns `status` for the season shown, read from `thegolfapp.society_season_settings` if there's a row, otherwise `societies.status` (theGolfApp item 4). Put the year in the heading, e.g. "Overall Leaders 2026".
- **Hard-coded "2026" text:** remove the comments and fallbacks that name 2026 in `next-outing.js` and `scorecard.js`.

### Change (theGolfApp, its own repo)

Planned in theGolfApp's [docs/plans/seasons.md](../../../theGolfApp/docs/plans/seasons.md), with files, steps and checks. In short:
- **Season end date (needed before BGS's part).** The `season_end` column and migration, the "Season ends on" field in Profile, `getSociety` returning `seasonEnd`, `seasonOf()` in `golfapp-api`, and automatic handicap adjustments setting `season_year` from it.
- **Course image field (needed before step 1).** The Courses page has no image field, and its save always sends `courseImage: ''` ([admin/courses.html:1064](../../../theGolfApp/admin/courses.html#L1064)). So editing a course in theGolfApp wipes any image set by SQL. Add an image file-name field, prefilled from the course and saved as entered.
- A year picker on the outings, leaderboard and all-results pages, defaulting to the current season (same rule as BGS, using the society's season end), listing every season that has outings for the society. Users never have to pick a year: they land on the current season, and they use the picker only to look back. Other societies get the same picker, scoped to their own outings.
- **Per-season Overall competition settings (decided, Q5):** theGolfApp item 4.
- Optional: a "start-of-season adjustment" tool that applies one amount, or a per-player list, to every player at once, recorded with `season_year` (open question 2).

### Questions (all decided 15 Dec 2026)

1. **When does BGS switch to 2027?** **Decided: the recommendations.**
   a. Schedule (outings, Next Outing, scorecard, Enter Group Score): when the first 2027 outing is created.
   b. Results (leaderboard): when the first 2027 score is saved, so the 2026 final standings stay up over the winter.
2. **Handicaps across years:** **Decided: one running index with full history, as now.** A start-of-season bulk discount, if Botanic wants one, is entered by hand per player in theGolfApp. The tool (theGolfApp item 5) isn't built for now.
3. ~~**Previous seasons link**~~ **Decided 15 Dec: no link.** BGS doesn't link to theGolfApp for past years.
4. ~~**Editor's notes**~~ **Decided: one text**, which the captain rewrites each season.
5. ~~**Overall competition settings**~~ **Decided 15 Dec: per season.** A settings change mustn't alter an earlier season's table, in theGolfApp or on BGS. Built as theGolfApp item 4, plus the BGS leaderboard change above.
6. ~~**Season label**~~ **Decided 15 Dec:** "2026/27" only when the season's outings fall in two calendar years, otherwise the single year. See *Society season*.

### Files

`supabase/functions/bgs-api/index.ts`, `assets/js/utils/bgs-data.js`, `assets/js/components/next-outing.js`, `assets/js/pages/scorecard.js`, `assets/js/pages/group-score.js`, `assets/js/pages/leaderboard.js` (and `assets/js/utils/leaderboard-shared.js`), `outings-2026.html` → `outings.html` (plus the redirect), `components/` header and every page's menu, `assets/js/config/outings-config.js` (retire) and the pages that load it, `assets/images/clubs/` (new), `sw.js`.

**Docs to update:** `docs/SUPABASE_API_CONTRACT.md` (`year` and `seasonYear`, and that a year is a society season), `CLAUDE.md` (page list: `outings` instead of `outings-2026`; a short "New season" note pointing at the process above), `sw.js` `SHELL` and `CACHE`.

### Verify: test checklist

Everything was built and deployed without browser tests; this is the full checklist (written 15 Dec 2026). The API answers in Part A were checked through the API on 15 Dec; the rest is for a browser.

Sites: BGS https://zarleyltd.github.io/BGS/ and theGolfApp https://zarleyltd.github.io/theGolfApp/ (add `?societyId=botanic`). In the installed app, reload once so it picks up the new version.

Before Part B:
- **While the 2027 outing exists, BGS switches its schedule to 2027 on purpose:** the outings page, Next Outing card and scorecard show only 2027. The leaderboard stays on 2026 until a 2027 **score** is saved. Deleting the outing puts everything back on 2026.
- **Deleting an outing also deletes its scores and teams** (database cascade). Two things survive it, so don't do them on the test outing: **applying handicap adjustments** (they stay, with `outing_id` set to null, and change the player's handicap) and **attaching a scorecard photo** (the file stays in Storage).

#### Part A: today, before adding anything (all 2026)

**BGS**
- [x] **Menu:** every page's menu says **Outings**, not "Outings for 2026".
- [x] **Old address:** `outings-2026.html` redirects to `outings.html`.
- [x] **Outings page:** titled **Outings for 2026**, with 9 cards, each with a course photo (no printed date) and the date and time underneath.
- [x] **Home page:** the Next Outing section is hidden, because the last outing (17 Oct) was more than 14 days ago; same as before these changes.
- [x] **Leaderboard:** **Overall Leaders 2026**, the same standings as before.
- [x] **Scorecard:** the course list has the 9 courses. With your own player and Corballis, it finds your existing 2026 Corballis score, as before.
- [x] **Enter Group Score** (connected): offers the 2026 courses.
- [x] **Handicap history:** unchanged, with all years.

**theGolfApp (Botanic)**
- [x] **No year picker:** outings, leaderboard and all results show no Season dropdown (only one season so far), and their content is unchanged.
- [x] **Course photos:** the outings page and Next Outing card show the photos instead of the default banner.
- [x] **Profile:** Society admin → Profile shows **Season ends on 31 December**.
- [x] **Courses page:** edit Corballis. **Image file** shows `Corballis.png` with a preview. Change only the URL and save, reopen, and the image is still there. Put the URL back.

#### Part B: the 2027 test

**B1. Add the test outing.** In theGolfApp, Society admin → Outings → **+ Add Outing**: date **Sat 10 Apr 2027**, **10:00**, course **Corballis** (a 2026 course, so this also tests that a repeated course counts as a new score), no competitions, no teams.

**B2. Expected with the outing, before any score:**
- [x] **BGS menu → Outings:** titled **Outings for 2027**, with only the test outing.
- [x] **BGS home:** the Next Outing card shows Corballis, Sat 10 Apr 2027, with the photo.
- [x] **BGS scorecard:** only Corballis is offered. With your player chosen, it does **not** pick up your 2026 Corballis score.
- [x] **BGS leaderboard:** still **Overall Leaders 2026**, unchanged.
- [x] **theGolfApp outings:** a **Season** dropdown appears, showing 2027 and 2026, set to 2027. Choosing 2026 shows the 9 outings of 2026, and the address gets `&season=2026`.
- [x] **theGolfApp leaderboard and all results:** the dropdown appears, set to **2026**, with the 2026 tables unchanged. Choosing 2027 shows "No scores found".

**B3. Optional: add a test score.** On the BGS scorecard, enter a score for yourself at Corballis, without a photo. Don't apply handicap adjustments for this outing in theGolfApp.
- [x] **BGS leaderboard:** switches to **Overall Leaders 2027**, showing only that score.
- [x] **theGolfApp leaderboard:** opens on 2027. Choosing 2026 shows the full 2026 table, unchanged.

**B4. Optional: the settings freeze** (only needed if the Overall settings will change for 2027).
- [x] In Profile, change "Outings to count" from All to 6 and save.
- [x] theGolfApp leaderboard on **2026** still counts all outings, while 2027 counts the best 6.
- [x] Set it back to All and save.

This leaves a `society_season_settings` row recording that 2026 used `O10`, which is true. Delete it with SQL if no trace is wanted.

**B5. Remove the test.** Society admin → Outings → delete the 10 Apr 2027 Corballis outing. Any test score and teams go with it.

**B6. Expected after removal (back to Part A):**
- [x] **BGS outings:** **Outings for 2026**, with 9 cards.
- [x] **BGS home:** the Next Outing section is hidden again, as in Part A.
- [x] **BGS scorecard:** 9 courses, and it finds your 2026 Corballis score again.
- [x] **BGS leaderboard:** **Overall Leaders 2026**, unchanged.
- [x] **theGolfApp:** no Season dropdown on outings, leaderboard or all results, and the 2026 content is unchanged.
- [x] **Your handicap** in handicap history is unchanged.

If anything looks wrong while the test outing exists, delete it: everything goes back to 2026.

#### Part C: already covered

- [x] **Season end on a non-calendar season:** `seasonOf`, `seasonRange` and `seasonLabel` were unit-tested on 15 Dec on the boundary days (31 Oct / 1 Nov with `10-31`, 31 Dec / 1 Jan with `12-31`, and 29 Feb with `02-28`). No live test, because Botanic stays on 31 December.

### Size

L for the BGS part. The theGolfApp year picker is separate.
