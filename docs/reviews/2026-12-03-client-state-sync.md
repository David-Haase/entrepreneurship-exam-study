# Gemini code-quality audit: client DATA/STATE/PERSISTENCE/SYNC (agent 81a37dc8), main.js at 5d7ffbd

Scope: 29–1089 plus tails 1401–1421, 1728–1742, 2909–2933, 3080–3121, 3418–3504, 3574–3834.

## Verdict

Not a sound base if ported statement for statement. The algorithms (FNV bank fingerprint, LWW+monotonic record merge, Web Locks cross-tab saves, optimistic 409 sync) are worth keeping, but the implementation is 32 module globals, mixed I/O+DOM+domain functions, silent catch {} blocks that can wipe progress, two diverging merge paths, and single-course assumptions in storage keys and sync. Refactor state, validation, persistence and error boundaries during the split.

## Findings

- CRITICAL hidden state: 32 module lets (35–36, 60, 67–70, 73–87, 94–100, 114, 116) without owner. configureBank (441–504) mutates 16 globals and 5 DOM nodes; syncStudyStateFromStorage (661) can call it mid-action → callers sniff `state !== previous` (1402–1407, 3662–3664, 3722–3724). render() swaps global state/historyQuestionId for tour preview (2912–2928), shares state.records by reference, then storeState() (2932). Hidden writes: loadState mutates revisionNotice, lastStoredStateText (526–527, 563); mergeProgress mutates state and calls storeSamplingPreferences() (915, 923, 939), which mutates samplingPreferences (399).
- CRITICAL second-course/feature blockers: hardcoded tum-entrepreneurship-* keys (61–63, 71–72, 88–93), customBankKey tied to embeddedBank.id (61). activeBank.id === embeddedBank.id gates sampling, filters, aliases (122, 389, 398, 538, 835, 920); activeBank === defaultBank gates variants (443); syncProgress sends embeddedBank.revision even for a custom bank (970). validateBank couples bank schema to course metadata (154–181) and hardcodes course rules (lecture<=0 ineligible 324, fixed variants v2/v3 with Object.keys.length===5 336–343, fixed option counts per kind 218–233). Every new synced setting (D13 questionOrder) needs another @study/* pseudo-record or another localStorage key + storage branch (3677–3727).
- HIGH errors / data loss: 20+ empty catch {} (145, 392, 402, 485, 493, 532, 594, 610, 651, 665, 704, 726, 729, 1018, 1039, 1046, 1739, 3084–3118, 3771, 3804). loadState (525–596) wraps everything in one catch { return initial; }: corrupt localStorage JSON silently resets progress and the next storeState() overwrites it with empty state. readSavedProgress (599–602) relies on callers catching JSON.parse. Web Locks write-drop race: storeState returns early when pendingProgressSave matches (707, 737–744) without a saveQueued flag; mutations between save() finishing and .finally() clearing are dropped until a later render. F6: syncStudyStateFromStorage (668–671) blocks saves and writes only to hidden #bank-status; syncProgress (987, 1018) folds 410-on-GET, 401/403 and bad JSON into one generic "Sync will retry".
- HIGH validation: four untrusted boundaries (questions.json 150–310, variants_patch.json 312–358, Web Storage 528–593/617–638, /api/progress + imports 988–995/3614–3623) use ad-hoc imperative checks, no shared parser/schema layer. Settings smuggled into records as pseudo-records (@study/review-settings with `while (questionById.has(...)) id += "~"` 448–449, 832; @study/scenario-samples 41, 838). loadState trusts progress.records without normalizeProgressRecord (540–542); mergeProgressRecords returns incoming uncloned when !local (866); defaultReviewSettings shared by reference (521, 590); persistence relies on JSON.stringify key-order text equality (679, 689).
- MEDIUM size: validateBank 161 lines ~60 branches (150–310); loadState 92 (506–597); initializeBank 72 (3738–3809); syncProgress 70 (955–1024, HTTP+retry+merge+DOM); configureBank 64 (441–504); storeState 64 (682–745).
- MEDIUM duplication: mergeStoredProgress (615–640) vs mergeProgress (910–943) duplicate and diverge (no normalize, direct assignment vs defineProperty). Bank decode pipeline validateBank(withCompatibleEmbeddedFigures(JSON.parse(...))) 5x (659, 3480, 3709, 3745, 3760); contextTitle/slideSourceTitle validated twice (282–285, 304–307, 1-item loop 249); 6 preference storage paths; Math.max(Date.now(), prev+1) 3x.
- LOW naming: `state` blurs durable progress, per-tab UI and bank metadata; validReviewSettings rejects defaultReviewSettings (updatedAt 0); sharedProgress returns a JSON string (677); bankIdentity hashes both a bank and {id, question}; magic literals (8000, 64*1024, 4, ^[a-z0-9-]{1,48}$).

## Target design

- core/schemas.ts: zero-dep typed parser combinators decode<T>(input: unknown): Result<T, ValidationError>; one schema per external shape (bank, variants, progressRecord, storedProgress, tabView, syncDocument, exportFile). No `as` casts.
- core/bank.ts: BankIndex {questions, byId, lectureValues, paperValues, consolidationDay, variants, signatures, revision}; createBankIndex(bank, variants, course).
- core/records.ts: ProgressData {records, reviewSettings, sampling}; normalizeProgressRecord; mergeProgressRecords (always clones, pure); mergeProgressData(local, incoming, index): MergeResult — ONE merge engine for storage, cross-tab, sync and import.
- core/view-state.ts: TabViewState (day, mode, filters, sessions, drafts, pendingPeeks); createTabView; restoreTabView(raw, index).
- state/storage.ts: sole Web Storage + Web Locks adapter; createStorageKeys(courseId, bankId, syncKey) (current course keeps tum-entrepreneurship-*); readJson(area, key, schema): Result; writeJson; requestLock(key, fn) with coalescing queue.
- state/preferences.ts: one PreferencesStore (sidebar, sources, slidePreview, shortcuts, chartView, tourSeen; ready for D13 questionOrder) + one handleStorageEvent dispatcher.
- state/bank-loader.ts: one validated loader (loadInitialBank, importCustomBank, restoreDefaultBank, loadCustomBankForRevision).
- state/progress-store.ts: owns BankState, ProgressData, TabViewState, PersistStatus ("ok"|"storage-unavailable"|"corrupt-storage"|"external-revision-blocked"); configureBank, save() (coalesces via saveQueued), reconcileFromStorage(), mergeSnapshot(), snapshot(). No DOM.
- state/sync.ts: SyncClient (queue, run, connect, resetDeviceKey, resumeUrl) with discriminated SyncStatus ("idle"|"syncing"|"synced"|"offline"|"reload-required"|"error"); 410 on GET and PUT; sends activeBank.revision.
- Flow: storage/sync → schemas decode → mergeProgressData → progress-store commits → typed hooks notify UI → UI renders readonly snapshots. Tour preview passes a PreviewOverride, never mutates global state.
- Error policy: no empty catch; boundaries return Result<T, AppError>; corrupt local progress → corrupt-storage, REFUSE to overwrite localStorage; storage-unavailable shows #storage-note; any 410 or external revision → one visible reload-required prompt.

## Constraints

- ESLint: max-lines-per-function 50, complexity 10, max-statements 25, max-depth 3, max-params 4, no-empty allowEmptyCatch:false, no-explicit-any, consistent-type-assertions never in core/state, JSON.parse only in state/storage.ts, state/http.ts, core/schemas.ts.
- TS: exactOptionalPropertyTypes, noPropertyAccessFromIndexSignature; Readonly snapshots to ui/.
- Tests: merge properties (commutative, idempotent, immutable), schema fuzz (never throws/wipes), lock coalescing, 409/410 (GET+PUT) sync state machine, storage-key isolation per course.

## Schedule

- Parity-safe: ProgressData vs TabViewState split with the same serialized text; schemas replacing hand validators; unified merge; bank-loader and preferences (same keys); storeState lock-coalescing fix; PreviewOverride instead of the tour state swap.
- Math.random: none of these change it if createWriterId stays at startup before first render and the tour preview still creates a fresh preview session.
- DOM changes (phase C): visible reload prompt for 410-on-GET and external revision (F6); visible corrupt-storage warning.
- Stored data / contract (phase C + S3 migration): @study/review-settings and @study/scenario-samples out of records into document fields; send activeBank.revision for custom banks; questionOrder persisted (D13); new courses' keys scoped by courseId.
