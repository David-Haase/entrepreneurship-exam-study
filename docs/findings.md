# Findings

Record problems here by cause before fixing them. Link to a regression test for a behavior fix or parity evidence for a refactor. Record behavior and architecture decisions in `decisions.md`.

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

- Every app version handles 410 only on PUT ("Reload to sync with the updated question bank"); a 410 on GET shows "Sync will retry when you return" forever (verified in v2–v6).
- When another tab has stored a newer bank revision, this tab silently ignores answer clicks: the explanation is written to `#bank-status`, which is hidden in the study view (verified live, `tests/e2e/protocol-tabs.spec.ts`).

Fix (D15, phase C): reads are always allowed and writes require the current release; one visible reload prompt serves every stale-tab case, including 410 on GET.

### F7 Not yet checked

- "Start fresh" leaves some old localStorage entries behind (probably the retired keys of C6).
- An invalid resume link and the first-run tour open on top of each other.

### F8 Backend and tooling failures are silent or misreported (fixed)

The backend and tooling audit (2026-12-03) found failures that returned a status without logging what went wrong.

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

### F16 Rendering owns study transitions and progress saves (fixed)

The render loop used to prepare the study session, advance its day, and save after drawing it. A sync merge depended on a UI callback to reach local storage, and screens received mutable study data. The controller now prepares the session and requests tab saves. The store persists imports and sync merges. Screens receive read-only data, and an in-place update leaves the visible card and draft alone. See the [progress store tests](../tests/unit/progress-store.test.ts) and [cross-tab browser tests](../tests/e2e/protocol-tabs.spec.ts).

### F17 Action tables accept mismatched payloads (fixed)

Handlers used to take the full discriminated union and repeat the action check. Each table key now has its own payload type. TypeScript checks the wiring, and the [study and view action tests](../tests/unit/study-actions.test.ts) exercise the dispatch paths.

### F18 Primary slide precedence has two owners (fixed)

The browser and preview renderer used to repeat the order for selecting a reference slide. They now share the order. The browser resolves links before selecting a preview, and the generator validates the selected deck and page. See the [browser citation tests](../tests/unit/card-sources.test.ts) and [preview generator test](../tests/content/slide-previews.test.ts).

### F19 Saved progress settings repeat their field definitions (fixed)

Sync, local progress, backups and the API now use the same settings definitions. Sync rejects an invalid settings section, backup import skips it, and local sampling recovers valid individual preferences. The [schema tests](../tests/unit/schemas.test.ts) exercise those policies. The [API tests](../tests/server/api.test.ts) check the serialized settings order.

### F20 A visible answer can be graded against a different sample (fixed)

The study screen keeps the displayed card during an in-place progress refresh. Grading looks up the active sample again after a second tab changes sample settings. The visible correct answer can then be recorded as incorrect.

Grading uses the displayed sample and option order. When a setting invalidates that card, the next click redraws it. [Browser test](../tests/e2e/slides-variants.spec.ts).

### F21 A bank switch during resume leaves the opening screen pending (fixed)

The old sync response correctly stops when its bank is replaced, but it was also the only path that could finish opening the resume link. The replacement bank must take over the pending resume.

Startup waits for the replacement bank's sync before opening the resumed study screen. [Browser test](../tests/e2e/resume-bank-switch.spec.ts).

### F22 Migration guesses a question set from an unrecognized file path (fixed)

The directory converter treats an unknown path as course progress. Pointing it at the profiles folder of a valid snapshot can discard uploaded questions' progress. Resolve and validate the storage slot before any writes.

Both supported directory layouts resolve to the same storage slots. The converter validates the entire batch before applying writes. [Directory tests](../tests/server/migrate-progress-v7-cli.test.ts) and [S3 tests](../tests/server/migrate-progress-v7-s3.test.ts).

### F23 Browser question sets and progress can disagree with the release format (fixed)

Earlier uploads contain metadata excluded from the current question format. The app drops back to the course without converting the saved upload, even though its progress still exists. Progress also fails to sync when the bank ID cannot be stored, or when an uploaded file shares the course ID and the client sends the upload's revision as the app's release revision. Course explanation overrides use the question ID alone and can replace a different uploaded question's explanation.

An unreadable saved upload can share the course's storage slot. Reconciliation may clear a stale revision when progress changes in another tab. Bank recovery needs its own block, cleared only when a readable bank is selected.

The browser offers the original upload for download and blocks saves until a valid bank is selected. Cloud storage and bank import share the ID rule. Course explanation overrides require a question signature match. [Storage tests](../tests/unit/progress-store.test.ts) and [conversion tests](../tests/server/migrate-custom-bank-v7.test.ts).

### F24 The owner of a progress write cannot identify the release (fixed)

An older Netlify deployment can still reach Lambda with the current protocol version after a bank-only release. The proxy checks the bank revision it shipped with, and Lambda sees only the protocol version. The bank's network revision is also pinned manually and build validation does not recompute it. Enforce the released revision at Lambda before the store opens, and fail the build when the revision and the bank disagree.

A current bundle could fetch a previous release of `questions.json` during promotion and send its progress with the current release stamp. The default bank must match the release in the page before the app activates it.

The build derives the revision from the question file. The browser checks the fetched default against the page, and the proxy and Lambda use the same release check before a write. [Content tests](../tests/content/bank.test.ts), [startup tests](../tests/unit/storage-bootstrap.test.ts) and [Lambda test](../tests/server/lambda-bundle.test.ts).

### F25 The count of recorded practices can lag the event history (fixed)

Two devices can practice a card offline. On merge, both events are kept but the displayed count can stay at one. Use the same lower bound for current attempts, merges and stored data conversions while retaining a larger saved count.

The recorded count includes the distinct merged practice events and retains a larger saved count. [Record tests](../tests/unit/records.test.ts).

### F26 The cutover runbook lacks checks for fresh profiles and rollback access (runbook fixed)

A missing profile can look like an S3 permission failure. The former deploy may also need invoke permissions restored before rollback can reopen sync. The authenticated staging check must reach the candidate Lambda, not the current production version.

The [release runbook](deployment.md) requires the fresh profile check through the staged release and restoration of the previous invoke access on rollback.

### F27 A storage error can expose the private resume credential (fixed)

The diagnostic includes the full browser storage key, which embeds the private resume key. Report the decoding problem without the storage key.

The storage error now reports the problem without the key. [Progress store tests](../tests/unit/progress-store.test.ts).

### F28 Verification can accept unrelated failures, reuse stale builds or target a live server (fixed)

The mutation checker treated any failing or flaky test as a caught mutation, even when the report also contained a runner error. The browser suite accepted arbitrary base URLs even though it writes progress. The suite now requires a literal loopback IP, and mutation runs require a clean runner and the same test inventory as a passing control.

Vite's checkout-wide preview lock blocked isolated instances on separate ports, and comparing only the newest input timestamp missed a deleted asset. Private previews bypass the preview lock and record fingerprints of the inputs used for build and startup. The doctor and `--no-build` check those fingerprints before trusting earlier output.

The mutation report now identifies the failed assertion and its position in the designated browser test. The stale-bank mutation requires the named assertion that a stale tab only sends GET requests when it reconnects. Regression tests cover the report rules, loopback validation and input deletion.

### F29 Rendering can interrupt a completed study action before saving (fixed)

An exception while drawing feedback could skip the checkpoint and sync for an answer already recorded in memory. The controller requests both even when the prepared frame fails to render. [Controller tests](../tests/unit/study-controller.test.ts).

### F30 A broken course citation can pass content checks (fixed)

The course validator checks question fields. It can accept a PDF page outside the document or a deck the browser resolves to plain text. The [citation test](../tests/content/citation-integrity.test.ts) checks that the browser resolves explicit references and verifies the PDF page bounds and primary previews.

## Compatibility inventory (D15)

Phase **A** = deleted during the TS split (done), invisible to current users and data, the e2e suite stayed unchanged. Phase **C** = the clean-cut release, together with the bank revision bump and the S3 migration, with deliberate e2e updates.

| ID  | What                                                                                            | Where                            | Replacement                                                      | Phase     |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------- | --------- |
| C1  | Protocol versions 2–5: analytics strip/restore, practice-count and scenario carry-over          | `proxy.ts`, `shared/progress.ts` | One rule: writes need current version + bank revision, else 410  | C         |
| C2  | `generation=2` gate from the 30 Nov reset                                                       | `proxy.ts`, client query         | Delete                                                           | C         |
| C3  | Lazy pruning of 226 retired ids and 201 revised signatures, `retired-questions.json`            | `proxy.ts`, content              | Preserve unmatched records offline and delete the live pruner    | C         |
| C4  | `preservedProgressSignatures`: 7 aliased signatures                                             | bank, client signature lookup    | S3 migration rewrites the 7; delete map (changes bank revision)  | C         |
| C5  | Sites handoff (`moveToOrigin`)                                                                  | client                           | Delete                                                           | A (fixed) |
| C6  | Cleanup of retired localStorage keys                                                            | client                           | Delete                                                           | A (fixed) |
| C7  | Standalone `file://` / no-sync mode, `data-progress-sync`, `data-scenario-variants` flags       | client, `index.html`             | Delete                                                           | A (fixed) |
| C8  | `figureFallbacks` validation and `withCompatibleEmbeddedFigures` shim                           | client                           | Delete (changes bank revision, ships with C4)                    | C         |
| C9  | `historyChart` fallback before the chart-view key                                               | client                           | Delete                                                           | A (fixed) |
| C10 | Tab view read from localStorage when sessionStorage is empty                                    | client                           | Tab view only from sessionStorage                                | A (fixed) |
| C11 | String drafts and `session.response` migration                                                  | client                           | Delete                                                           | A (fixed) |
| C12 | `session.continuous` filter for pre-queue sessions                                              | client                           | Delete; use the mode                                             | A (fixed) |
| C13 | `lectureOrdered` → `questionOrder` migration                                                    | client                           | Delete                                                           | A (fixed) |
| C14 | Retry stripping on old `retryDelay`                                                             | client                           | Delete                                                           | A (fixed) |
| C15 | Unshuffled-letters fallback for pre-shuffle sessions                                            | client                           | Delete                                                           | A (fixed) |
| C16 | Old `entry.sample` field                                                                        | client                           | Delete                                                           | A (fixed) |
| C17 | `sampleTitle`/`sampleSelected` shim for pre-v5 tabs                                             | client                           | Delete                                                           | C         |
| C18 | `hadIncorrectAnswer` fallback and "older sessions may be missing" note                          | client, `index.html`             | S3 migration backfills `everIncorrect`; delete                   | C         |
| C19 | `recordedPractices` fallback for records without `practiceCount`                                | client                           | Backfill offline and keep the count at least as large as history | C         |
| C20 | Dead record fields `firstSeenDay`, `stage`                                                      | client                           | S3 migration strips; stop writing                                | C         |
| C21 | `Date.parse` fallback for missing `syncReviewedAt` / `syncParkedAt`                             | client                           | S3 migration backfills; delete                                   | C         |
| C22 | "Activity starts with attempts recorded after this update." rollout copy                        | client                           | Neutral empty state                                              | C         |
| C23 | `Retry-After` relay (D1 only)                                                                   | `proxy.ts`                       | Delete                                                           | C         |
| C24 | `knownLectureNames`, `question.lectureTitle` (unused)                                           | client                           | Course data (`course.json`)                                      | A (fixed) |
| C25 | `app.html`, `scripts/build.mjs`, `scripts/preview.mjs`, `course-pdfs/`, stale docs and comments | repo                             | Delete; rewrite docs                                             | A (fixed) |
| C26 | Unused CSS `#question-order-field`, unused `id="sample-exam-settings"`                          | CSS, markup                      | Delete                                                           | A (fixed) |
| C27 | Server tests for C1–C3                                                                          | `tests/server`                   | Replace with one-rule tests                                      | C         |

Checked and not legacy: `#old-resume-link` (current Start-fresh backup), the `study-progress-v2:` key salt, `schemaVersion: 1`, `figureRevision`.

Open design point: `/variants_patch.json` was split from the bank so wording variants do not change the bank fingerprint. That reason still holds (a variant edit must not reset progress), but the "patch" name is historical; the course content layout decides its final name.
