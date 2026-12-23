# Shared patterns: review and plan

Status: **plan only** (review 2026-12-23). Nothing built.

This plan checks BGS against every `jp-*` shared pattern in `cursor-sites-shared`, using the specs in `ui/`, `installable-app/`, `account/`, `supabase/`, `jp-logo/` and `feedback/`. Two pages were left out: `outings-2026.html`, a redirect stub, and `golfScoreCheck.html`, a legacy standalone tool that nothing links to.

BGS uses theGolfApp's accounts (society `botanic`; see `docs/plans/user-accounts.md`), so the account gaps below depend on theGolfApp's own plan (`../theGolfApp/docs/plans/shared-patterns-2026-12-23.md`).

## Where the app stands

| Pattern | State | Notes |
|---|---|---|
| Brief message | Done, some leftovers | Synced and loaded. The scorecard still has its own `showMessage` overlay (13 calls, `scorecard.js:1053`), some of them for no-op feedback |
| Confirm dialog | Partly | Synced; used on Gallery, Group score and Reports. The scorecard has its own `showConfirm` overlay (`scorecard.js:1104`) for Delete score |
| Working indicator | **Missing** | Saves, deletes and uploads show only button text ("Saving…", "Deleting…", "Uploading…") |
| Contextual help | Not added | No engine, catalog or **?**; see decision 2 |
| Installable app | Done, one gap | `sw.js` doesn't precache the two JP logo images (item 5) |
| User account | Partly | Connect, Register (invite link) and Reset work. No Change password, and no `?reset=` link (items 6 and 7) |
| Shared Supabase | Mostly | `docs/SUPABASE_CUTOVER_RUNBOOK.md` still says to run `supabase db push`; `supabase/.temp/` is committed (item 8) |
| JP logo | Done | On every production page |
| Feedback reports | Done | Table, bucket, server, config, Reports page, `CLAUDE.md` section, `.feedback/` ignored |

## Decisions for you

1. **Working indicator: which actions?** The proposal is scorecard save and delete, group-score save, scorecard-photo upload and gallery upload: anything that waits on the network after a tap. Background loads stay as they are.
2. **Contextual help: add it or not?** BGS is phone-first, and its scorecard and leaderboard have controls that aren't self-explanatory, so it fits the "when to use" list. It is also the biggest item here (a catalog for nine pages). It could wait until theGolfApp decides, so that the two catalogs can share their wording.

## Plan

### 1. Scorecard confirm → shared confirm dialog (small)

`scorecard.js` builds its own confirm overlay (`showConfirm`, used by `deleteLoadedScore` at line 725). The confirm spec says never to keep a second confirm UI.

- Load `assets/css/confirm-dialog.css` (or `@import` it in `style.css`) and `assets/js/utils/confirm-dialog.js` on `scorecard.html` and `scorecard-sidescroll.html`.
- Replace `showConfirm(...)` with `await ConfirmDialog.show({ title: 'Delete score?', message: …, confirmLabel: 'Delete', danger: true })`, then delete `showConfirm`.
- Theme `.confirm-dialog` in `style.css` to match the scorecard.

### 2. Scorecard `showMessage` → brief message where it fits (small)

Go through the 13 `this.showMessage(...)` calls in `scorecard.js`:

- No-op or "nothing to do" feedback ("No score loaded to delete.", "Please enter your name", "Pick your name from the List…") becomes `BriefMessage.show(text, control)`.
- Messages that need the player to act, such as save errors, stay in the overlay.
- If no call is left, delete `showMessage` and its `.scorecard-message-overlay` CSS.

Keep this in step with theGolfApp's scorecard, which has the same code (its plan item 2).

### 3. Working indicator (medium)

1. Add `BGS` to `$workingTargets` in `cursor-sites-shared/scripts/sync-ui.ps1`, run it and commit that change in `cursor-sites-shared`.
2. Load `working-indicator.css` and `working-indicator.js` on every production page: edit `components/scripts.html` and the head, then paste the change into each page.
3. Wrap the actions from decision 1 in `WorkingIndicator.withWorking(promise, 'Saving…')`: `scorecard.js` (save at line 1341, delete at 736), `group-score.js` (save at 540 and 612), `scorecard-photo-upload.js`, and `gallery-upload.js` (line 86). The inline thumbnail spinner in `scorecard-photo-upload.js` can stay as per-photo progress.
4. Add both files to `SHELL` in `sw.js` and bump `CACHE`.

### 4. Contextual help (large, only if decision 2 is yes)

Follow `cursor-sites-shared/ui/CONTEXTUAL_HELP.md`, "Copying into another app". Copy the engine and CSS from ierne-snooker or CrossGunsSnooker, whose Publii-style header is closest to BGS's. Write `assets/js/utils/help-catalog.js` with a page entry for each `body[data-page]` and topics for the scorecard, leaderboard, gallery, handicap history and outings controls. Include the feedback keys from `FEEDBACK_REPORT.md` and the Connect, Register and Reset keys from `USER_ACCOUNT.md`. Then add the **?** to `components/header.html` and every page, add `docs/UI_CONTEXTUAL_HELP.md`, and update the `sw.js` shell and cache.

### 5. Precache the JP logo images (small)

`sw.js` has `jp-logo.js` and `jp-logo.css`, but not `assets/icons/jpLogo-white-rotated-2000.png` or `assets/icons/jpLogo-animated.svg` (JP logo spec, step 6). Add both and bump `CACHE` (currently `bgs-shell-v10`).

### 6. Change password (small in BGS, after theGolfApp)

Change password comes from theGolfApp's accounts. Once theGolfApp adds the `changePassword` action (its plan, item 5), add **Change password** (current password, then the new one twice) to the account menu in `assets/js/utils/account-session.js`, next to Sign out (line 608). Copy Alex's `openChangePassword`. It signs out the account's other devices.

### 7. Reset links fill in the form (small, after theGolfApp)

When theGolfApp's code dialog sends reset messages as `<website_url>?reset=<code>&handle=<nickname>` (its plan, item 5), make `account-session.js` read `reset` and `handle` the same way it reads `invite` (line 487). Remove them from the address with `history.replaceState`, open Reset password with both filled in, and focus the new-password field. If someone else is connected on the phone, say so on the form. Until then, reset messages say "Connect → Forgot password", as `user-accounts.md` decided.

### 8. Supabase docs and temp files (small)

- `docs/SUPABASE_CUTOVER_RUNBOOK.md` lines 16, 59 and 63 tell you to run `supabase db push`. Replace them with the `jp-shared-supabase` steps (`supabase migration new`, MCP `apply_migration`, never `db push`), or mark the runbook as historical at the top.
- `supabase/.temp/` is committed (9 files, one modified now). Add `supabase/.temp/` to `.gitignore` and run `git rm -r --cached supabase/.temp`.

### 9. Housekeeping (small)

- `git status` shows `assets/icons/jpLogo-animated.svg`, `assets/js/components/feedback-report.js` and `assets/js/vendor/modern-screenshot.js` as modified. Their content matches the shared copies; only the line endings differ. Commit them with the next sync, or restore them.
- `docs/plans/user-accounts.md` still says "Steps 2–6 in review". Update the status line if they are merged.

## Checked and fine

- No `window.confirm`. The only `window.alert` is the fallback in `gallery-upload.js` when `BriefMessage` is missing.
- Feedback reports match the spec, including edit, marks and attach on the Reports page.

## Test

On a phone:

- Delete a score: the shared confirm appears, and the working indicator shows only if the delete takes longer than half a second.
- Upload a scorecard photo and a gallery photo.
- Change your password, then check that your other device is signed out.
- Open a reset link: the form is filled in.
- Installed and offline: tap the footer logo.
