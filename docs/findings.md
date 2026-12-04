# Findings

The buffer between noticing a problem and fixing it. Agents and reviews append here; problems are grouped by shared cause before anyone fixes them, so one structural fix replaces several patches. Each fix lands with a test that fails before it, and moves to `decisions.md` if it changes behaviour.

Status values: **open**, **planned** (fix decided, phase named), **verified-in-code** (read in source, not yet reproduced live), **fixed**.

## Grouped by cause

### F1 Keyboard shortcuts are implemented twice (planned, phase C)

The study view and the Quick Tour each parse keys with their own ad-hoc checks. Symptoms (verified-in-code):

- `R` (Review again) only works lowercase; `F` works in both cases.
- With shortcuts turned off, the tour still reacts to 1–5 and R.
- The "I don't know" key is `5` (or `6` for 5-option questions), so a 6-option question would collide with option 5. Unreachable today.

Fix: one shortcut map module used by both views.

### F2 Settings have no single model (planned, D13)

Each preference has its own storage key and code path; "New question order" lives with the per-tab view state, so new tabs and other devices start at "Slide order". Fix: one settings store; question order joins it.

### F3 "Disputed" category (planned, D14)

### F4 Sample rotation off → on (verified-in-code, phase C)

`entry.sampleNumber` is set to 0 while rotation is off and `0 ?? next` keeps it, so the current card loses its sample badge until the next card. Fix in the session model.

### F5 Server protocol leniency (planned, clean cut)

- Bearer keys are accepted case-insensitively but hashed as sent, so `AAAA…` and `aaaa…` are different profiles. The app only creates and accepts lowercase keys. Fix: lowercase only.
- Unknown `progressVersion` values get analytics stripped on GET and 410 on PUT. Disappears with the one-rule protocol (D15).

### F6 Stale tabs are not clearly told to reload

- Every app version handles 410 only on PUT ("Reload to sync with the updated question bank"); a 410 on GET shows "Sync will retry when you return" forever (verified in v2–v6 by Gemini).
- When another tab has stored a newer bank revision, this tab silently ignores answer clicks: the explanation is written to `#bank-status`, which is hidden in the study view (verified live, `tests/e2e/protocol-tabs.spec.ts`).

Fix (D15, phase C): reads are always allowed and writes require the current release; one visible reload prompt serves every stale-tab case, including 410 on GET.

### F7 Not yet checked

- "Start fresh" leaves some old localStorage entries behind (probably the retired keys of C6).
- An invalid resume link and the first-run tour open on top of each other.

### F8 Backend and tooling failures are silent or misreported (fixed)

From the Gemini code-quality audit of the backend and scripts (2026-12-03, verified in code). Cause: error paths were written to answer the client correctly and nothing else, so an outage looks like a quiet 503 or a wrong status.

- `catch {}` in `api.ts` and `proxy.ts` turns IAM, Blobs, S3 and corrupt-document failures into 503 without a log line.
- The proxy invents `Content-Type: application/json` when the client sent none (bypassing the API's 415) and forwards it on GET.
- A request-body stream that fails to read answers 400 `invalid_progress`, as if the client sent bad JSON.
- `scripts/vite/course-content.ts` reloads the course uncaught in the watcher, so a typo in course.json crashes `vite dev`; `virtual:course` is never invalidated on change.
- `scripts/verify/lib.ts` leaves course.json and the course public dir out of the build inputs, so `doctor` passes a stale build; a corrupt pidfile throws instead of reporting.

- Found while fixing: V8's `JSON.parse` errors quote the text they fail on, so logging them would leak saved progress or the invoke credentials blob.

Fix: forward Content-Type only when sent and never on GET; an `onError` dependency (default `console.error`) sees every 503, and JSON that may hold progress or credentials is parsed with an error that does not quote it; only decoding and parsing answer 400; the watcher reports through Vite's logger and error overlay and invalidates `virtual:course` before the reload; the doctor watches every build input and rejects a foreign pidfile by name. Tests: `tests/server/{api,proxy,netlify}.test.ts`, `tests/content/course-content.test.ts`.

### F9 Backend and tooling functions do several jobs (fixed)

Same audit. Cause: no function-level size limits, so functions grew by accretion.

- `serve.ts start` (preflight, build, spawn, poll), `doctor` (process, HTTP, freshness), the `courseContent` plugin (nine inline hooks), the S3 store and the proxy factory.
- `ProgressTransport.connect()` wraps a plain upstream function; the Lambda adapter repeats the API's method guard; `isObject`, `readJson` and the S3 mock each live twice.
- `proxy.ts` imports the 500 KB question bank for its id and revision, which puts the whole bank into the Netlify function bundle.

Fix: ESLint function limits for backend, shared, client core, adapters and scripts (D16, architecture.md); thin factories with module-scope helpers; a plain `Upstream` function; one home per helper (`src/shared/decode.ts`, `scripts/lib/json.ts`, `mockS3Bucket` in `tests/server/support.ts`); `currentBank` in `src/shared/progress.ts`, pinned to questions.json by `tests/content/bank.test.ts`, which takes the Netlify function's main file from 573 KB to 8 KB.

### F10 Unreadable stored progress was silently overwritten (fixed)

From the client data/storage audit (2026-12-03, verified in code). Cause: `loadState` wrapped reading and decoding `localStorage` in a single `catch { return initial; }` without marking storage corrupt, so the next save overwrote the unreadable progress key with empty progress.

Fix: `decodeStoredProgress` reports corrupt local progress as `corrupt-storage`, logs the error through `console.error`, leaves the key untouched in `localStorage` on every subsequent save, and keeps the in-memory session and sync working. Tests: `tests/unit/progress-store.test.ts`, `tests/e2e/protocol-tabs.spec.ts`.

Final standards review: while "Use synced copy" waits for the server, another tab can switch the active bank or repair the same local progress. The delayed response then replaces the current browser progress. Bind the recovery to the active bank and corrupt bytes at the click, and verify both again under the progress write lock.

### F11 The cutover does not isolate old and new sync writes

- The v7 app syncs on startup. A GET before migration can lead to a PUT that drops the `@study/*` records containing review and sample settings, before the migration can extract them.
- Published Netlify deploys retain their own functions. A v6 function reached through its deploy URL can still invoke the shared Lambda with a legacy write, bypassing the version check in the v7 proxy.

Fix: pause sync while capturing and migrating production data. Require the current transport version on Lambda writes so the pause can end without reopening the old write path.

### F12 A bank update could discard an answer waiting to save (fixed)

Startup treats a pending progress document like the tab view and requires an exact bank revision. If another tab holds the write lock when the user reloads, a pending answer for an unchanged question can disappear before it reaches localStorage or sync. Pending progress needs the same per-question signature check as saved progress. The tab view still requires the current revision.

### F13 Migration re-runs could change recorded v7 practice counts (fixed)

Two devices can record separate activity events for the same card while offline. The merge retains both event IDs and keeps the larger of the two practice counts. The migration mistakes the event count for a missing practice count and rewrites an existing value. A backfill should compute a practice count only when the stored value is absent or invalid.

### F14 Old progress backups need offline conversion

Both backup formats have `schemaVersion: 1`. A v6 backup stores review and sampling settings as `@study/*` records, which the v7 importer skips. The offline backup mode in `scripts/migrate-progress-v7.ts` moves those settings, updates known question signatures, and writes a separate file for the current importer.

### F15 Custom question IDs can be accepted by import and rejected by sync

The bank decoder accepts any non-empty question ID. The progress API rejects reserved names such as `@study/...`, control characters and oversized IDs. An answer to one of these imported questions blocks the entire progress upload.

Fix: validate question IDs against the same rule before installing the bank.

## Compatibility inventory (D15)

From the Gemini inventory of 2026-12-03. Phase **A** = deleted during the TS split (done), invisible to current users and data, the e2e suite stayed unchanged. Phase **C** = the clean-cut release, together with the bank revision bump and the S3 migration, with deliberate e2e updates.

| ID  | What                                                                                            | Where                            | Replacement                                                     | Phase     |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------------- | --------- |
| C1  | Protocol versions 2–5: analytics strip/restore, practice-count and scenario carry-over          | `proxy.ts`, `shared/progress.ts` | One rule: writes need current version + bank revision, else 410 | C         |
| C2  | `generation=2` gate from the 30 Nov reset                                                       | `proxy.ts`, client query         | Delete                                                          | C         |
| C3  | Lazy pruning of 226 retired ids and 201 revised signatures, `retired-questions.json`            | `proxy.ts`, content              | S3 migration prunes once; delete file and pruner                | C         |
| C4  | `preservedProgressSignatures`: 7 aliased signatures                                             | bank, client signature lookup    | S3 migration rewrites the 7; delete map (changes bank revision) | C         |
| C5  | Sites handoff (`moveToOrigin`)                                                                  | client                           | Delete                                                          | A (fixed) |
| C6  | Cleanup of retired localStorage keys                                                            | client                           | Delete                                                          | A (fixed) |
| C7  | Standalone `file://` / no-sync mode, `data-progress-sync`, `data-scenario-variants` flags       | client, `index.html`             | Delete                                                          | A (fixed) |
| C8  | `figureFallbacks` validation and `withCompatibleEmbeddedFigures` shim                           | client                           | Delete (changes bank revision, ships with C4)                   | C         |
| C9  | `historyChart` fallback before the chart-view key                                               | client                           | Delete                                                          | A (fixed) |
| C10 | Tab view read from localStorage when sessionStorage is empty                                    | client                           | Tab view only from sessionStorage                               | A (fixed) |
| C11 | String drafts and `session.response` migration                                                  | client                           | Delete                                                          | A (fixed) |
| C12 | `session.continuous` filter for pre-queue sessions                                              | client                           | Delete; use the mode                                            | A (fixed) |
| C13 | `lectureOrdered` → `questionOrder` migration                                                    | client                           | Delete                                                          | A (fixed) |
| C14 | Retry stripping on old `retryDelay`                                                             | client                           | Delete                                                          | A (fixed) |
| C15 | Unshuffled-letters fallback for pre-shuffle sessions                                            | client                           | Delete                                                          | A (fixed) |
| C16 | Old `entry.sample` field                                                                        | client                           | Delete                                                          | A (fixed) |
| C17 | `sampleTitle`/`sampleSelected` shim for pre-v5 tabs                                             | client                           | Delete                                                          | C         |
| C18 | `hadIncorrectAnswer` fallback and "older sessions may be missing" note                          | client, `index.html`             | S3 migration backfills `everIncorrect`; delete                  | C         |
| C19 | `recordedPractices` fallback for records without `practiceCount`                                | client                           | S3 migration backfills; delete                                  | C         |
| C20 | Dead record fields `firstSeenDay`, `stage`                                                      | client                           | S3 migration strips; stop writing                               | C         |
| C21 | `Date.parse` fallback for missing `syncReviewedAt` / `syncParkedAt`                             | client                           | S3 migration backfills; delete                                  | C         |
| C22 | "Activity starts with attempts recorded after this update." rollout copy                        | client                           | Neutral empty state                                             | C         |
| C23 | `Retry-After` relay (D1 only)                                                                   | `proxy.ts`                       | Delete                                                          | C         |
| C24 | `knownLectureNames`, `question.lectureTitle` (unused)                                           | client                           | Course data (`course.json`)                                     | A (fixed) |
| C25 | `app.html`, `scripts/build.mjs`, `scripts/preview.mjs`, `course-pdfs/`, stale docs and comments | repo                             | Delete; rewrite docs                                            | A (fixed) |
| C26 | Unused CSS `#question-order-field`, unused `id="sample-exam-settings"`                          | CSS, markup                      | Delete                                                          | A (fixed) |
| C27 | Server tests for C1–C3                                                                          | `tests/server`                   | Replace with one-rule tests                                     | C         |

Checked and not legacy: `#old-resume-link` (current Start-fresh backup), the `study-progress-v2:` key salt, `schemaVersion: 1`, `figureRevision`.

Open design point: `/variants_patch.json` was split from the bank so wording variants do not change the bank fingerprint. That reason still holds (a variant edit must not reset progress), but the "patch" name is historical; the course content layout decides its final name.
