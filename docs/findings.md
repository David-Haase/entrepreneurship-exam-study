# Findings

The buffer between noticing a problem and fixing it. Agents and reviews append here; problems are grouped by shared cause before anyone fixes them, so one structural fix replaces several patches. Each fix lands with a test that fails before it, and moves to `decisions.md` if it changes behaviour.

Status values: **open**, **planned** (fix decided, phase named), **verified-in-code** (read in source, not yet reproduced live), **fixed**.

## Grouped by cause

### F1 Keyboard shortcuts are implemented twice (planned, TS split)

The study view and the Quick Tour each parse keys with their own ad-hoc checks. Symptoms (verified-in-code):

- `R` (Review again) only works lowercase; `F` works in both cases.
- With shortcuts turned off, the tour still reacts to 1–5 and R.
- The "I don't know" key is `5` (or `6` for 5-option questions), so a 6-option question would collide with option 5. Unreachable today.

Fix: one shortcut map module used by both views.

### F2 Settings have no single model (planned, D13)

Each preference has its own storage key and code path; "New question order" lives with the per-tab view state, so new tabs and other devices start at "Slide order". Fix: one settings store; question order joins it.

### F3 "Disputed" category (planned, D14)

### F4 Sample rotation off → on (verified-in-code, TS split)

`entry.sampleNumber` is set to 0 while rotation is off and `0 ?? next` keeps it, so the current card loses its sample badge until the next card. Fix in the session model.

### F5 Server protocol leniency (planned, clean cut)

- Bearer keys are accepted case-insensitively but hashed as sent, so `AAAA…` and `aaaa…` are different profiles. The app only creates and accepts lowercase keys. Fix: lowercase only.
- Unknown `progressVersion` values get analytics stripped on GET and 410 on PUT. Disappears with the one-rule protocol (D15).

### F6 Stale tabs are not clearly told to reload

- Every app version handles 410 only on PUT ("Reload to sync with the updated question bank"); a 410 on GET shows "Sync will retry when you return" forever (verified in v2–v6 by Gemini).
- When another tab has stored a newer bank revision, this tab silently ignores answer clicks: the explanation is written to `#bank-status`, which is hidden in the study view (verified live, `tests/e2e/protocol.spec.ts`).

Fix (D15, phase C): reads are always allowed and writes require the current release; one visible reload prompt serves every stale-tab case, including 410 on GET.

### F7 Not yet checked

- "Start fresh" leaves some old localStorage entries behind (probably the retired keys of C6).
- An invalid resume link and the first-run tour open on top of each other.

## Compatibility inventory (D15)

From the Gemini inventory of 2026-12-03 (line numbers refer to `src/client/main.js` as moved verbatim, and the TS backend). Phase **A** = deleted during the TS split, invisible to current users and data, the e2e suite stays unchanged. Phase **C** = the clean-cut release, together with the bank revision bump and the S3 migration, with deliberate e2e updates.

| ID  | What                                                                                            | Where                            | Replacement                                                     | Phase |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------- | ----- |
| C1  | Protocol versions 2–5: analytics strip/restore, practice-count and scenario carry-over          | `proxy.ts`, `shared/progress.ts` | One rule: writes need current version + bank revision, else 410 | C     |
| C2  | `generation=2` gate from the 30 Nov reset                                                       | `proxy.ts`, client query         | Delete                                                          | C     |
| C3  | Lazy pruning of 226 retired ids and 201 revised signatures, `retired-questions.json`            | `proxy.ts`, content              | S3 migration prunes once; delete file and pruner                | C     |
| C4  | `preservedProgressSignatures`: 7 aliased signatures                                             | bank, client signature lookup    | S3 migration rewrites the 7; delete map (changes bank revision) | C     |
| C5  | Sites handoff (`moveToOrigin`)                                                                  | client                           | Delete                                                          | A     |
| C6  | Cleanup of retired localStorage keys                                                            | client                           | Delete                                                          | A     |
| C7  | Standalone `file://` / no-sync mode, `data-progress-sync`, `data-scenario-variants` flags       | client, `index.html`             | Delete                                                          | A     |
| C8  | `figureFallbacks` validation and `withCompatibleEmbeddedFigures` shim                           | client                           | Delete (changes bank revision, ships with C4)                   | C     |
| C9  | `historyChart` fallback before the chart-view key                                               | client                           | Delete                                                          | A     |
| C10 | Tab view read from localStorage when sessionStorage is empty                                    | client                           | Tab view only from sessionStorage                               | A     |
| C11 | String drafts and `session.response` migration                                                  | client                           | Delete                                                          | A     |
| C12 | `session.continuous` filter for pre-queue sessions                                              | client                           | Delete; use the mode                                            | A     |
| C13 | `lectureOrdered` → `questionOrder` migration                                                    | client                           | Delete                                                          | A     |
| C14 | Retry stripping on old `retryDelay`                                                             | client                           | Delete                                                          | A     |
| C15 | Unshuffled-letters fallback for pre-shuffle sessions                                            | client                           | Delete                                                          | A     |
| C16 | Old `entry.sample` field                                                                        | client                           | Delete                                                          | A     |
| C17 | `sampleTitle`/`sampleSelected` shim for pre-v5 tabs                                             | client                           | Delete                                                          | A     |
| C18 | `hadIncorrectAnswer` fallback and "older sessions may be missing" note                          | client, `index.html`             | S3 migration backfills `everIncorrect`; delete                  | C     |
| C19 | `recordedPractices` fallback for records without `practiceCount`                                | client                           | S3 migration backfills; delete                                  | C     |
| C20 | Dead record fields `firstSeenDay`, `stage`                                                      | client                           | S3 migration strips; stop writing                               | C     |
| C21 | `Date.parse` fallback for missing `syncReviewedAt` / `syncParkedAt`                             | client                           | S3 migration backfills; delete                                  | C     |
| C22 | "Activity starts with attempts recorded after this update." rollout copy                        | client                           | Neutral empty state                                             | A     |
| C23 | `Retry-After` relay (D1 only)                                                                   | `proxy.ts`                       | Delete                                                          | C     |
| C24 | `knownLectureNames`, `question.lectureTitle` (unused)                                           | client                           | Course data (`course.json`)                                     | A     |
| C25 | `app.html`, `scripts/build.mjs`, `scripts/preview.mjs`, `course-pdfs/`, stale docs and comments | repo                             | Delete; rewrite docs                                            | A     |
| C26 | Unused CSS `#question-order-field`, unused `id="sample-exam-settings"`                          | CSS, markup                      | Delete                                                          | A     |
| C27 | Server tests for C1–C3                                                                          | `tests/server`                   | Replace with one-rule tests                                     | C     |

Checked and not legacy: `#old-resume-link` (current Start-fresh backup), the `study-progress-v2:` key salt, `schemaVersion: 1`, `figureRevision`.

Open design point: `/variants_patch.json` was split from the bank so wording variants do not change the bank fingerprint. That reason still holds (a variant edit must not reset progress), but the "patch" name is historical; the course content layout decides its final name.
