# Client rewrite plan: `src/client/main.js` → typed modules at a quality bar

The target design and the three steps that reach it (D18); every step agent reads this file. Line numbers are `git show 7b0f3a1:src/client/main.js` (3,834 lines): the working copy shrinks as steps land. **Done:** `149eee2` (`protocol.spec.ts`), `8f9834f` (layer and effect-home lint, `core/types`, `fingerprint`, `dates`, the import-cycle test, the pinned content test), `5d7ffbd` (`course.json`, `virtual:course`, C24), `7b0f3a1` (the one-rule server), `6d8f39d` (backend and scripts at the function limits).

## How the work runs

- **Three steps, one agent each, in order.** Each writes its part directly in the target design (no verbatim move first) and deletes the `main.js` code it replaces in the same step; until step 3, `main.js` imports the new modules and keeps only what is not yet rewritten. No review rounds between steps; one consolidated code review (`architecture-auditor`) after step 3.
- **Proof.** While working: the step's targeted specs (`npx playwright test tests/e2e/<spec>`) and unit tests, plus the `verify-app` drives it names (evidence in `.evidence/`). Once before the commit: the full `npm run check`. Once per step: `npm run verify:mutations`, with every `search` string the step moved retargeted (the script fails when one no longer matches exactly once).
- **Parity.** A rewrite keeps `Math.random` order, DOM output, focus and stored data identical; anything else goes to phase C (§5). Strict typing must not change semantics: `||` vs `??` with 0 or `""` (`syncReviewedAt || Date.parse(…)`), F4's `entry.sampleNumber ?? next`; a semantic edit needs a test or a finding. Leftovers carry `// D15 C<n>, phase C` (C2, C4, C8, C17–C22, the D14 code) or `// F1`, `// F4`.
- **Decode once, at the edge.** Storage, network, files, the DOM and the URL yield `unknown`; one decoder per shape (§1.6) returns a typed value or a typed error, and inner code never re-checks. A strict-lint finding on such a value is answered in the decoder, never by deleting a check.
- **One owner per piece of state** (§1.3): no module-level `let`, no top-level side effects outside `main.ts`, no global swaps. **Effects through homes:** clock, randomness, storage and `fetch` only in `state/clock.ts`, `random.ts`, `storage.ts`, `http.ts` (lint exists); `core/` gets them as arguments.
- **Unit tests** cover pure `core/` and `src/shared`, and only contracts a realistic change would break; `state/` and `ui/` are proven in the browser. Tags [C8], [C18], [C20], [D14], [F1], [F4] mark assertions phase C rewrites.

## Invariants every step re-proves

- **I1 `Math.random` order.** (a) The writer id at init (115). (b) Per render: `orderNewQuestions` shuffles only in "shuffle" order when a session is built; the shown card's options are shuffled the first time it is shown (`??=`, 1556). (c) The first-run tour comes after the initial render: `openQuickTour` shuffles the tour answers (2146), then each tour step renders a preview from a fresh session (2912–2928), which shuffles again. `random()` reads `Math.random` per call and reaches only these sites.
- **I2 Storage contract.** The key names; the progress document's top-level order `{"records","reviewSettings","questionSignatures","bankRevision"}` (tabs compare its text to skip re-reads); the tab view fields (101–113) plus `bankRevision` and `questionSignatures`; the `/scenario-samples` and `/pending-progress` suffixes; the preference values. Fields inside a record may be reordered, so storage dumps are compared with `stableStringify` of the parsed values.
- **I3 Sync contract.** GET, then PUT only when the records differ; query `bank`, `generation=2`, `bankRevision=<embedded revision>`, `progressVersion=6`; the Bearer header, an 8 s timeout, `keepalive` up to 64 KiB, up to 4 attempts on 409, the 410 text.
- **I4 Bank identity.** `decodeBank` returns its input object (§1.6); `withCompatibleEmbeddedFigures` (C8) runs on every load path; default-bank loads get the default variants and custom loads none (today `activeBank === defaultBank`, 443; from step 1 `LoadedBank.variants`). The served revision stays `tum-entrepreneurship-study-ws2627-reviewed-ededd6e4`.
- **I5 Prototype-free records.** `Object.create(null)` and `Object.defineProperty` writes (939), so an id such as `__proto__` stays data.
- **I6 One study state.** Only `ProgressStore.configure` replaces it; nothing holds it across `reconcile`, `configure` or a render (`main.js` reads it through the store, never a cached copy). From step 2 the tour preview renders a derived copy instead of swapping it.
- **I7 Startup order.** CSS imports first in today's order (1–11), DOM registry, writer id, embedded bank, listeners on `document` and `window` in today's order, `adaptFilters`, preferences (sidebar, sources, slide preview, shortcuts), `connect`, `initializeBank` (render, then the first-run tour).
- **I8 Same DOM.** Ids, markup, classes, attribute writes, focus targets and DOM moves; the only exceptions are the C7 `<html>` attributes and the C26 id.

## 1. Target design

### 1.1 Module map

`[n]` is the step that writes the module; later steps may extend it. Every module stays under 350 lines and splits along its data and DOM halves when it grows past that.

**src/shared/** (client, scripts, server): `decode.ts` [1]: `Result`, `DecodeError`, `Decoder<T>`, `decodeJson(text, decoder)` (the only `JSON.parse`), combinators `text`, `integer`, `boolean`, `literal`, `oneOf`, `optional`, `nullable`, `array`, `record`, `object(shape, { extra: "keep" | "reject" })`, `refine`, and `guard(decoder)`, which succeeds with the input reference. `course.ts` [1]: `decodeCourseMeta`, replacing `parseCourseMeta` and its `as unknown as` cast. `progress.ts` [1]: the protocol constants (exist) and `decodeProgressDocument` for the GET body.

**core/** is pure and type-checked by both tsconfigs. State changes only in functions named `apply*` or `prepare*` and in the merge engine, on the state passed in.

- `types.ts` (exists): `StudyState = ProgressData & TabView & BankStamp`, one sealed object whose facets the serializers pick; `QuestionFormat`, `CardContext`, `SampleNumber`.
- `bank-schema.ts` [1]: `decodeBank` (a guard with today's messages), `decodeVariants(input, bank)`, `safeRelativePath`, `withCompatibleEmbeddedFigures` (C8). `bank.ts` [1]: `indexBank(load, course, embedded): BankIndex` (what `configureBank` spreads over globals), `questionFormat`, `isUnscored`, `sourcePath`, `figureSource`. `labels.ts` [1–3]: lecture, paper, origin, result, status and chart-view labels, `reviewIntervalSummary`, `plural`.
- `records.ts` [1]: `normalizeProgressRecord`, `mergeProgressRecords` (always a new object; today it may return the incoming one), `mergeFirstRecalls`, `mergeStudyActivity`, review settings (`intervals`, frozen defaults), `mergeSampling` returning `{ value, changed }` instead of writing a global, `nextStamp` (`Math.max(Date.now(), prev + 1)`, 7 copies today), the C18/C19 helpers.
- `progress-format.ts` [1]: `decodeStoredProgress` → `StoredRead`, `encodeProgress` (I2), `decodePendingProgress`, `decodeSampling`, `toSyncRecords` / `fromSyncRecords` (with the pseudo-records), `decodeProgressFile`, `encodeProgressFile`. `tab-view.ts` [1]: `defaultTabView`, `restoreTabView(raw, bank, signatures)` (per-field fallback, never fails), `encodeTabView`, `normalizeDraft`. `progress-merge.ts` [1]: `mergeProgressData(target, incoming, bank): MergeResult`, the one merge engine and only writer of merged records (I5).
- `scheduling.ts` [2]: `nextSchedule`, `recordAttempt` (pure; were `scheduleReview`, `markSeen`, `saveProgress`), `isDue`, `isUnseen`, `eligible`, `readyForStudy`, `reviewRequested`, `tomorrowReviews`, `progressStatus`, `studyTotals` (rail and Progress). `queue.ts` [2]: `scopedQuestions`, `currentKey`, `diversify`, `compareLectures`, `orderNewQuestions(list, order, random)`, `updateSavedStudyOrder`, `startPracticeSession`, `prioritizeRequestedReviews`.
- `session.ts` [2]: `changeDay`, `sessionForCurrentMode`, `advance`, `skipUnavailable`, `addRetry`, `canReviewAgain`, `selectedOption`, `parkedQuestionWasUnparked`, and `prepareStudy(study, bank, env): ActiveCard | null`, the render-time mutations of 2911 and 2955–2991 in today's order.
- `card.ts` [2]: `shuffleOptionOrder(options, random)`, `displayOptionOrder`, `samplingEnabledFor`, `studySampleNumber`, `sampleQuestion`, `setSampleFeedback` (C17), `explanationForDisplay` (D14). `sources.ts` [2]: `resolveCitations(question, bank, course, adapted)`, `primarySlide(citations)`, `slidePreviewAsset`.
- `study-actions.ts` [2]: `StudyAction`, `applyStudyAction(study, bank, env, action): ActionOutcome`, a handler table exhaustive over `action.type`. `view-actions.ts` [2, 3]: `ViewAction` (mode, filters, order, sorts, history and parked open, queue, back), `applyViewAction`.
- `card-view.ts` [2]: `selectCardView(card, view): CardView` (labels, choices, citations, slide preview, controls, key hints, feedback, stats), `selectEmptyView`. `shortcuts.ts` [2]: `resolveStudyKey(key, card, enabled): StudyAction | "close-viewer" | null` (F1 kept).
- `progress-view.ts` [3]: `selectHistory(study, cards, filter)`, `selectParked(study, questions, filter)`, comparators, `statusCounts`. `chart.ts` [3]: `buildRecallTrend(cards, records, options)`, `layoutChart(trend, selected, box): ChartLayout`, `chartPointLabel`.

**state/** holds effects and services, no DOM (lint), and reaches the UI only through hooks.

- `clock.ts`, `random.ts`, `storage.ts`, `http.ts` [1]: `storageKeys` (every key name), `read`, `write`, `remove` returning `Result`s, `withLock` (Web Locks); `send(request): Promise<HttpResult>` (timeout, keepalive); `random()`, `createWriterId`, `createProfileKey`.
- `preferences.ts` [1]: `createPreferences(storage): Preferences` from one table of `PreferenceSpec`s: sidebar, sources, slide preview, shortcuts, chart view, tour seen. `bank-loader.ts` [1]: `loadInitial()` (the saved custom bank, else the variants and `questions.json` fetches in today's order), `importBank(text)`, `customBankForRevision(revision)`, `defaultBank()`; holds the defaults; decodes once per path.
- `progress-store.ts` [1]: `createProgressStore(deps, hooks)`; owns the active `BankIndex`, the `StudyState` and the `PersistStatus`. `persist.ts` [1]: its `save`: tab view and pending progress, the Web Lock, re-read and merge under it, a queued flag; no write while `corrupt` or `blocked`.
- `sync.ts` [1]: `createSyncClient(deps, hooks)`; owns the sync key, timer and running state; `connect` returns a `DeviceLink` and leaves the DOM to hooks. `study-controller.ts` [2]: `dispatch(action)`, `refreshBeforeAction()`.

**ui/** has one module per screen or feature, so a framework can later replace one screen.

- `dom.ts` [2]: `collectDom(document)` throws listing every missing or mistyped id; `Dom`, `DomId`, `FocusTarget` (the 8 focus ids), `queryAll(root, selector, type)`. `screen.ts`, `render-loop.ts` [2]: `Screen`, `Screens`, `RenderView`; `render(focus?)` and `refreshProgressDisplay()`, the light path that keeps the shown card mounted while shared progress arrives.
- `study/screen.ts`, `card.ts`, `feedback.ts`, `sources.ts`, `slides.ts`, `events.ts` [2]: dumb renderers of `CardView` for practice and an open parked card; `slides.ts` keeps the `#slide-preview` move and the viewer; `events.ts` turns clicks, draft input, keys and swipes into actions.
- `layout.ts` [3]: rail, header, filter options, sidebar, totals, parked count, `adaptFilters`; its controls dispatch `ViewAction`s. `progress/screen.ts`, `progress/chart-canvas.ts`, `parked.ts` [3]: Progress list, detail and ring; `drawChart(context, layout, theme)` with its `ResizeObserver`; the Parked list.
- `settings.ts`, `devices.ts`, `tour.ts`, `io.ts` [3]: review form, sampling toggles, bank controls, progress export and import; resume link, `#pair`, Start fresh; the Quick tour; `downloadJson`, `readJsonFile`, `copyText`.
- `bootstrap.ts` [3]: `startApp(app)`: window and document listeners, the storage-event router, preferences, `connect`, the UI half of `initializeBank`, the first-run tour.

`main.ts` [3] (~80 lines) is the composition root and the only importer of `virtual:course`: CSS imports, `collectDom`, `createWriterId`, the embedded bank through `decodeJson`, the services, the screens in today's listener order, the render loop, `startApp`.

### 1.2 Key types

<!-- prettier-ignore -->
```ts
// src/shared/decode.ts
type Result<T, E = DecodeError> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
type DecodeError = { kind: "syntax" } | { kind: "shape"; path: string; message: string };
type Decoder<T> = (input: unknown, path: string) => Result<T>;
// core
type QuestionFormat = { kind: "choice"; options: readonly string[]; answer: number | null } | { kind: "free-response"; selfAssess: boolean };
type CardContext = { kind: "session"; session: Session; entry: SessionItem } | { kind: "history"; record: ProgressRecord; feedback: Feedback };
type ProgressData = { records: ProgressRecords /* null prototype, I5 */; reviewSettings: ReviewSettings; sampling: SamplingPreferences };
type BankStamp = { questionSignatures: Readonly<Record<string, string>>; bankRevision: string };
type StudyState = ProgressData & TabView & BankStamp; // one sealed object
type LoadedBank = { bank: Bank; variants: Variants; custom: boolean; notice: string };
type BankIndex = { bank: Bank; custom: boolean; byId: ReadonlyMap<string, Question>; lectures: readonly string[]; papers: readonly string[];
  deadline: string | null; consolidationDay: string | null; variants: Variants; signatures: Readonly<Record<string, string>>;
  revision: string; reviewSettingsRecordId: string /* pseudo-record, phase C */ };
type StoredRead = { kind: "empty" } | { kind: "ok"; progress: StoredProgress; text: string } | { kind: "corrupt"; text: string; error: DecodeError };
type MergeResult = { changed: boolean; matched: number; settingsChanged: boolean; samplingChanged: boolean };
type ActionOutcome = { kind: "ignored" } | { kind: "changed"; focus?: FocusTarget; announce?: string; sync: boolean; closeParked?: boolean };
type RefreshPolicy = "refresh" | "reconcile" | "none"; // today's three guards, kept per action until phase C
// state
type PersistStatus = { kind: "ok" } | { kind: "unavailable" } | { kind: "corrupt"; key: string } | { kind: "blocked"; message: string };
type Reconcile = { kind: "unchanged" } | { kind: "merged" } | { kind: "reconfigured" } | { kind: "blocked"; message: string };
type SyncStatus = { kind: "syncing" } | { kind: "synced" } | { kind: "reload-required"; on: "get" | "put" }
  | { kind: "saved-locally"; reason: "network" | "unavailable" | "unauthorized" | "invalid-response" | "conflict" };
type ProgressStore = { configure(load: LoadedBank): void; study(): StudyState | null; bank(): BankIndex | null; status(): PersistStatus;
  save(): void; reconcile(): Reconcile; merge(incoming: IncomingProgress): MergeResult; snapshot(): SyncRecords; owns(key: string): boolean };
type SyncClient = { queue(): void; run(): Promise<SyncStatus>; connect(pair: string | null): DeviceLink; resumeUrl(): URL;
  resetDeviceKey(): Result<void, StorageError> };
type Preferences = { get<K extends PreferenceKey>(key: K): PreferenceValues[K]; set<K extends PreferenceKey>(key: K, value: PreferenceValues[K]): void;
  applyExternal(storageKey: string, raw: string | null): PreferenceKey | null };
// ui
type RenderView = { readonly bank: BankIndex; readonly study: DeepReadonly<StudyState>; readonly prefs: Readonly<PreferenceValues>;
  readonly card: ActiveCard | null; readonly preview: { readonly mode: Mode } | null; readonly blocked: boolean };
type Screen = { render(view: RenderView, focus?: FocusTarget): void; hide(): void; leave?(): void; update?(view: RenderView): void };
type Screens = { [M in Mode]: Screen };
```

Sketches; the code may use interfaces. `SyncStatus` and `Reconcile` carry the whole truth and the UI maps them to today's texts, so F6 becomes a phase-C change of one mapping. `Screen.leave` replaces the per-mode resets in the mode buttons (3371–3375); `update` is the light refresh. `ui/` receives `DeepReadonly` values, so a renderer that writes fails `tsc`.

### 1.3 State ownership (one writer each)

- **Active bank** (`BankIndex`, replaced whole): `ProgressStore.configure` from a `LoadedBank`; read through `RenderView`. The default bank and variants: `bank-loader`, set once.
- **Durable progress** (`ProgressData`, the progress key and `/scenario-samples`): `apply*` through the controller, `mergeProgressData` through the store. **Tab view** (sessionStorage): the same apply functions and `prepareStudy` through the render loop.
- **Persist status, last stored text, pending save:** `progress-store` and `persist`. **Sync key, timer, running and queued, resume pending, invalid link:** `sync`. **Device preferences:** `preferences`. **Writer id, attempt counter:** `main.ts` and the controller's env.
- **Screen-private UI state:** its factory closure (today's globals at 87 → Progress, 97 → Settings, 2083–2093 → Tour, 2377–2381 → chart, 3148 → slides, 3261 → study events).

### 1.4 Data flow

```text
DOM event → ui/*/events → controller.dispatch(action)
  → refreshPolicy(action): store.reconcile() → unchanged | merged | reconfigured (render) | blocked (ignored, F6)
  → core apply*(study, bank, env, action) → ActionOutcome
  → announce → loop.render(focus):
       prepareStudy(study, bank, env)     changeDay, session, sample number and option order (I1)
       RenderView                         a derived study copy while the tour previews (fresh sessions, copied drafts)
       screens[mode].render(view, focus); the other screens hide()
       store.save()                       lock and pending progress; refused while corrupt or blocked
  → sync.queue() when outcome.sync
storage event → bootstrap router → preferences.applyExternal | store.reconcile | bank-loader → render or refresh
sync.run → http GET → decodeProgressDocument → store.reconcile → store.merge(remote) → hooks.merged → refresh
         → PUT when the records differ (409: again, at most 4 attempts) → SyncStatus → hooks.status → text
```

No subscriptions or event bus: every render and refresh is an explicit call, so the call graph and the `Math.random` order stay visible (I1). **Late binding:** hooks passed to `create*` factories close over objects that `main.ts` (until step 3, `main.js`) declares later. A factory only stores hooks and registers listeners and never calls one synchronously; a violation throws a `ReferenceError` at startup and fails every e2e test.

### 1.5 Error policy (the user sees today's texts until phase C)

- **Bad JSON or shape in any input:** `decodeJson` and the decoders → `DecodeError` with a path; the caller shows today's text.
- **Web Storage throws** (disabled, quota): `state/storage.ts` → a `Result` error; today's notes (`#storage-note`, "could not persist the imported bank").
- **Unreadable stored progress:** `decodeStoredProgress` → `corrupt` → `PersistStatus` `corrupt`: that key is never written, `console.error` logs it, sync and the in-memory session keep working.
- **Network, timeout, HTTP status:** `state/http.ts` → `HttpResult` → `SyncStatus`; today's three sync texts.
- **Bank or variants load failure:** `bank-loader` → a `LoadedBank` notice; today's texts, but a failed variants patch is logged instead of vanishing (3755, 3771).
- **External bank revision:** `store.reconcile` → `blocked`; today's hidden `#bank-status` text, actions ignored.
- **Programming error:** not caught; it throws and `startApp(...).catch` logs it (today an unhandled rejection, 3834).

Rules (lint, §2): no catch block without a statement. `no-empty` accepts a comment-only block and all 38 catches in `main.js` have a comment, so `no-restricted-syntax` `CatchClause > BlockStatement[body.length=0]` closes the gap. `try`/`catch` and `.catch()` only in the effect homes, `decode.ts`, `ui/io.ts` and `ui/bootstrap.ts`, which turn exceptions into `Result`s; floating promises are errors.

### 1.6 Validation

Own zero-dependency decoders in `src/shared/decode.ts` (~150 lines with tests), one per shape, used by every reader: the client, `scripts/lib/course.ts`, the Vite plugin and `tests/content` (scripts may import the pure `src/client/core`, which `tsconfig.node.json` checks). `content/schemas/*.json` and the `$schema` key in `course.json` are deleted: the decoders, with path-precise errors, are the one schema.

- **Bank** (`questions.json`, embedded `#questions`, a custom bank file or key): `decodeBank`, a **guard that returns its input unchanged**. The fingerprint is computed over the bank object, and `questions.json` carries `relatedOriginals` (5 questions), which no rule checks; a rebuilt copy would drop it and change the fingerprint and every signature. Unknown fields are kept until phase C. Hence `decodeBank(b).value === b`.
- **Variants:** `decodeVariants(input, bank)`, a guard, then a `Map`. **`course.json`:** `decodeCourseMeta`, strict (unknown fields rejected).
- **Stored and pending progress, scenario samples:** `core/progress-format.ts`, normalizing, `empty`/`ok`/`corrupt`. **Tab view:** `restoreTabView`, per-field fallback. **Sync GET body:** `decodeProgressDocument`, normalizing. **Progress file:** `decodeProgressFile(input, bank)`, today's two messages. **Preferences, `#pair`:** the `PreferenceSpec` decoders and the sync-key pattern, falling back to the default.

## 2. Quality bar

On since `6d8f39d` for backend, scripts, `src/shared` and `core/`: `max-lines-per-function` 50 (`skipBlankLines`, `skipComments`), `complexity` 10, `max-statements` 25, `max-params` 4 (more become an options object), `max-depth` 3, `max-nested-callbacks` 3, `no-empty` with `allowEmptyCatch: false`; `max-lines` 350 in all source; tests outside `tests/e2e` at 80 lines per function. Step 1 adds:

- The function limits for all `src/client/**/*.ts`, and for `tests/{unit,server,content}/**/*.ts` with 80 lines per function (and 350 lines per file). Thin factories: helpers at module scope, the factory only wires.
- The comment-only-catch rule (§1.5) and `@typescript-eslint/switch-exhaustiveness-check`, all TS.
- In `src/client/**` outside the effect homes: no `globalThis`, `self`, `window.{Math,Date,crypto,performance,navigator}`. In `ui/`: no `DOMParser`, `createContextualFragment`, `parseFromString`, `setHTMLUnsafe`, `parseHTMLUnsafe`; no synthetic `.click()` except in `io.ts` (the mistakes at 3258 and 3572).
- Imports the layer rules can see (`src/client`, `src/shared`): relative specifiers end in `.ts` or `.css`; no `export *`, `index.ts` barrels or `import()`; layer patterns also match the bare folder. The import-cycle test resolves extensionless and folder specifiers, follows `import()` and `export * from`, and fails on an unresolved relative specifier.
- `JSON.parse` only in `decodeJson` (`src/**`, `scripts/**`); `try` and `.catch()` only where §1.5 allows (`src/client/**`). `noInlineConfig: true`, `reportUnusedDisableDirectives: "error"` in `src/client`, `src/shared`, with no exemption list.
- `consistent-type-assertions` `assertionStyle: "never"` in `src/**` and `scripts/**` except `decode.ts` and `ui/dom.ts` (not tests); `as const` stays. Decoders produce the types, so a cast can only hide a missing check.
- TypeScript: `exactOptionalPropertyTypes` on in `tsconfig.base.json` (absent and `undefined` differ here: `key in question`, `Object.keys(sample).length === 5`, the server's two-key checks; about 11 sites outside the client need a type fix); `noPropertyAccessFromIndexSignature` off (`noUncheckedIndexedAccess` already types index reads).
- Proof: one violating file per new rule fails with its message, then is deleted. `main.js` stays on the ESLint ignore list until step 3 deletes it.

## 3. Steps

### Step 1. Data, storage and sync core (running)

**Scope.** §2; `src/shared/decode.ts`, `course.ts`, `progress.ts`; `core/` `bank-schema`, `bank`, `labels` (bank labels), `records`, `progress-format`, `tab-view`, `progress-merge`; `state/` effect homes, `preferences`, `bank-loader`, `progress-store`, `persist`, `sync`. The DOM half of `configureBank` becomes `hooks.bankConfigured`, the DOM half of `connectProgress` a sync hook. `StudyState` is sealed, so a stray property write from `main.js` throws. Scripts and `tests/content` decode bank, variants and course with the shared decoders; `content/schemas/` and `$schema` go. **Riskiest:** I2 and I4, then I3 and I5.

**Closes.** Phase A: C5 (66, 1064, 3784–3790), C6 (72, 604–613, 3810), C7 (65, 71, 476, 1032, 2159–2161, 3670, 3695, 3704, 3752, `index.html:2`), C9 (491), C10 (529–535; `restoreTabView(null)` returns the defaults), C11 (127, 549–558), the tab-view half of C12 (571). Review findings: three merge paths (`mergeStoredProgress`, `mergeProgress`, the pending merge in `configureBank`) become one engine that normalizes every incoming record, stored ones included (540–542 trusted them); `validateBank` and `validateScenarioVariants` become decoders with today's messages, `contextTitle` and `slideSourceTitle` checked once; `loadState`'s outer `catch` reset unreadable progress and the next save overwrote it: now `corrupt` and never written (record it in `findings.md` first, then in D12 item 5); `storeState` dropped a save that arrived while a locked one was pending: now queued; `state !== previous` sniffing (`refreshBeforeAction`, `refreshProgressDisplay`, the storage handler) becomes `reconcile()`; six preference paths and their storage-event branches become one `PreferenceSpec` table; `syncProgress` splits into `http.send` and `SyncClient`, with `SyncStatus` instead of one folded error; the five bank decode paths (659, 3480, 3709, 3745, 3760) go through `bank-loader`. Backend review: the unchecked bank and variants casts in `scripts/lib/course.ts` `loadCourse` and its drifted copy of the course rules.

**Proof.** Unit: `decode` (`guard` keeps the reference; errors name the path, `questions[3].options[1]`; syntax vs shape; `extra: "reject"` names the key). `bank-schema` (security and contract rows only): `decodeBank(b).value === b`; duplicate ids; answer bounds; the free-response invariant; a `safeRelativePath` table (`..`, `/x`, `a\b`, `c:`, `%2e%2e`, an empty segment); variant eligibility, disputed excluded [D14]; `withCompatibleEmbeddedFigures` adds `figureFallbacks: {}` [C8]. `records`: no local record → incoming; newer `syncReviewedAt` wins, on a tie more attempts; same `lastReviewed` with one streak 0 → streak 0, stage 0 [C20], the earliest `due`; the earliest `firstSeen`; newer `syncParkedAt` wins, an undefined local `parked` takes the incoming one; `reviewRequestedAt` and `practiceCount` take the maximum; `everIncorrect` sticks [C18]; per-day maps keep 7 days; `mergeFirstRecalls` keeps the earliest attempt per day, on a tie the incorrect one; `mergeStudyActivity` drops ids outside `/^[a-z0-9-]{1,48}$/`; review-settings limits (fixed ≤ 365, growing ≤ 21, days ≥ 1, `updatedAt` > 0) with the same winner in either argument order; in `mergeSampling` a disable wins at equal times. `progress-merge`: signature mismatches and unknown ids skipped; the two pseudo-records; merging the same input twice changes nothing (sync relies on it to skip the PUT); the incoming object is never mutated; an `__proto__` id stays data. `progress-format`: empty, ok, corrupt; the I2 key order; every field `recordAttempt` and `nextSchedule` write survives `normalizeProgressRecord`. `tab-view`: a fresh tab without a tab view keeps its records; each invalid field falls back alone. Content: one broken case per file fails with its path. E2E: tabs (cross-tab answer, tab-local view, custom-bank reconfiguration, Web Lock and pending progress across a reload), sync, protocol, data (export, import, bank import and restore), variants, settings, slides, navigation, tour (tour seen); a new `protocol.spec.ts` case: unreadable JSON under the progress key is byte-identical after an answer. One scripted journey on `7b0f3a1` and on the step build gives equal storage dumps under `stableStringify`. `rg -n "Math\.random|Date\.now|new Date\(\)|localStorage|sessionStorage|fetch\(|performance\." src/client/main.js` finds nothing. `verify-app`: change the sidebar and slide-preview settings in one tab and watch the other. Mutations: the interval list moves to `core/records.ts`, `progressVersion` to its new home; new: "write over corrupt progress" in `persist.ts` (the new protocol case catches it) and "409 attempts 4 → 1" in `sync.ts`.

### Step 2. Study screen

**Scope.** `core/` `scheduling`, `queue`, `session` (with `prepareStudy`), `card`, `sources`, `study-actions`, `view-actions` (as far as study, filters and order need), `card-view`, `shortcuts`, their labels; `state/study-controller`; `ui/dom.ts`, `screen.ts`, `render-loop.ts`, `ui/study/*`. `Screens` covers every mode: screens not yet rewritten are `Screen` adapters around their `main.js` functions until step 3. **Riskiest:** I1 (b, c) and I8 (focus, `aria-keyshortcuts`, the `#slide-preview` move).

**Closes.** Phase A: the rest of C12 (1327, 1362; `session.continuous` → `mode === "practice"` at 2216, 2254), C13 (1292–1295), C14 (1329, 1363–1368, 3299), C15 (1553, 1577, 1957), C16 (1761, 1767). Review findings: render mutated and persisted (`changeDay`, session building, sample number, option shuffle, then `storeState`): now `prepareStudy` → pure view model → dumb renderers → `save`; the tour preview swapped `state` and `historyQuestionId` (2912–2928): now a derived `RenderView`; citation links read back from the DOM (`referencedSlide`): `resolveCitations` and `primarySlide`; keydown read `#unknown-key` and called `.click()` (3231–3259): `resolveStudyKey`; 7 handlers repeated one preamble (`reviewCorrectAnswerAgain`, `submitAnswer`, `revealExpectedResponse`, `finishSelfAssessment`, `parkCurrentQuestion`, `continueAfterFeedback`, the `#unknown-choice` listener): one `dispatch` with today's refresh policy per action (the sorts at 3284 and 3309 have none); `isFreeResponse` branched 9 times: `QuestionFormat`; the fake `{ history: true }` session (2824): `CardContext`; the mode switches in `renderStudyView`, `refreshProgressDisplay` and `renderRail`: `Screens`; `renderQuestion`'s 96 lines: `selectCardView` and `selectEmptyView`; `nextSchedule` and `recordAttempt` pure; `studyTotals` replaces the two stats loops (`updateStudyProgress`, `progressStats`); the textarea write leaves `nextQuestion`.

**Proof.** Unit: `scheduling` (growing gives 2, 4, 7, 14, 21 days capped by `days`, fixed repeats `days`; hard means tomorrow, streak 0, and never moves an earlier same-day `due` later; a second same-day success does not advance; the consolidation cap with exam 2026-12-11: day 12-09 with streak 0 → 12-10, streak ≥ 2 uncapped, no cap from 12-10; day rollover; `tomorrowReviews`; `isDue` when `reviewRequestedAt` > `syncReviewedAt`). `queue` (due and new cards alternate; due cards by date, round-robin over lecture and kind; slide order puts lecture 0 last; shuffle keeps lectures grouped with exactly n−1 `random()` calls, slide order makes none; requested reviews first, oldest first). `session` (`changeDay` keeps only answered or current sessions; `skipUnavailable` clears the per-card fields on each advance; `addRetry` inserts after 10–15 available cards, never with fewer than 10, with retries off or on a retry). `card` (`shuffleOptionOrder` is a permutation keeping "All/None of the above" last with exactly unpinned − 1 calls; `explanationForDisplay` renumbering incl. W23-24 and S25-1 [D14]; `studySampleNumber`: `recallCorrect` 0–3 → samples 1, 2, 3, 1, sampling off or previewing, parked, history → 0; the option order resets only when the sample changes and one side is above 1 [F4]). `study-actions` (each action's transition and outcome: answer, review again as retry or tomorrow, park and unpark, the assisted attempt, self-rating, early review [F4]). `shortcuts` (digits per option count, "I don't know" on 5 or 6, lowercase `r` only [F1], `f` in either case; modifiers, repeats and editable targets ignored). `sources` (primary-slide precedence: lecture source, prompt source, additional; an unsafe path). E2E: tour first (preview steps 3–5), study, slides, variants, tabs, navigation, data; all 43 screenshots unchanged. `verify-app`: swipe to continue on mobile; the R, F, Enter and Space keys. Mutations: the shuffle break moves to `core/card.ts`, the review-again text to `core/study-actions.ts`.

### Step 3. Other screens, layout, bootstrap

**Scope.** `core/progress-view`, `chart`, the remaining labels and view actions; `ui/layout.ts`, `progress/*`, `parked.ts`, `settings.ts`, `devices.ts`, `tour.ts`, `io.ts`, `bootstrap.ts`; `main.ts` (`index.html` `src="./main.ts"`); `main.js` deleted and dropped from the ESLint `globalIgnores`. **Riskiest:** I7 and late binding; I1 (c) and I8 in the tour; canvas pixels, `ResizeObserver` sizing, focus return in Parked.

**Closes.** Phase A: C26 (`accessibility.css:77`, `index.html:497`), C25 (the architecture markers, the `main.js` fact in AGENTS.md, line references in `findings.md`, the D7 and D15 states). Review findings: the remaining module-level `let`s (the tour's 11 at 2083–2093, 3821); filters read from inputs (2718–2722, 2835–2836): held in the screen closure; the status legend rewrote a `<select>` (3314–3321); the tour key handler's `.click()` (3547–3573): dispatch, keeping its F1 rules; tour answers read `hidden` (2188, 2196, 3528): tour state; the mode switches in the mode buttons (3367–3380) and `closeQuickTour`: `Screens` and `Screen.leave`; `renderRecallTrend` (121 lines), `drawRecallChart` (74), `renderHistoryList` (85): `buildRecallTrend`, `layoutChart`, `drawChart`, `selectHistory`; the sorts and the history detail become `ViewAction`s; chart colours as hex in JS (45–49, 2352–2359, 2442–2492): CSS custom properties with the same values, read once per draw; two clipboard fallbacks and two file imports: `ui/io.ts`; `initializeBank` (72 lines): split between `bank-loader` and `startApp`; the storage router: a table of owners that keeps today's precedence, including `key === null` (3702–3719).

**Proof.** Unit: `recall-trend` (the default view is "today" only when today is the only day with attempts; at most 7 evenly sampled attempts including the first and last; the activity scale max(4, ⌈max/4⌉·4); a stored preference overrides the default; the selected day is kept while it has attempts); `progress-view` (multi-term search, sort tie-breakers). E2E: progress, parked, settings, tour, sync, protocol, data, navigation, then the full suite; `dist/client/static/*.css` identical to the step-2 build apart from the deleted C26 rule; lint clean with no client ignore. `verify-app`: the chart view switch and day selection; a `localStorage.clear()` in a second tab behaves as on the step-2 build. Mutations: the full run.

## 4. Decisions on the open questions (D18, agreed: David)

1. **Validation:** own zero-dependency decoders for client and scripts; the two JSON Schema files are deleted, so there is one source of truth (§1.6).
2. **Unreadable stored progress** is never overwritten, from step 1; the visible warning waits for phase C.
3. **`Math.random` re-baseline** in phase C (C-4), with one reviewed screenshot re-record.
4. **No per-course storage keys** until a second course exists: a new course gets new keys, the current one keeps its keys, so nothing migrates; `storageKeys` is the one place to change.

## 5. Phase C (the clean-cut release, D15)

The server half (C1–C3, C23, C27) landed in `7b0f3a1`. The rest, by release step; the e2e specs each item changes are in brackets.

- **C-1 Content** (one bank revision): D14, the disputed category leaves bank, client and labels [study, variants S25-1, S25-16, S25-19]; C4 signature aliases, C8 figure fallbacks and `withCompatibleEmbeddedFigures` [pinned fingerprint]; course content out of code: `explanationForDisplay`'s W23-24 and S25-1 cases, the tour sample answer and texts (`answerTourQuestion`, `index.html` 637–650), "Historical material" (1495, 1846, 2844) [tour, study]; `title`, `examDate`, `lectureNames`, `sourceFiles` leave the bank for `course.json` [navigation, data]; a strict bank decoder that rejects unknown fields, `relatedOriginals` becomes known or goes [data].
- **C-2 Protocol and stored data** (`progressVersion` 7, S3 migration): the pseudo-records `@study/review-settings` and `@study/scenario-samples` become document fields and the `~` id loop goes (448–449) [sync, tabs]; C2 `generation=2` leaves the query and a custom bank sends its own revision (970) [sync]; C17–C21: `sampleTitle`/`sampleSelected`, `hadIncorrectAnswer`, `recordedPractices`, `firstSeenDay`/`stage`, the `Date.parse` fallback [progress "older sessions" note, data]; D13, the question order joins `Preferences` [settings, tabs]; only records whose id and signature match, the tab view only with a matching revision [tabs].
- **C-3 Behaviour and DOM:** F1, one shortcut map for study and tour (uppercase `R`, the tour obeys shortcuts off, no 5/6 collision) [study, tour]; F4, the sample badge after rotation off → on [variants]; F6, one visible reload prompt for 410 on GET or PUT, the external-revision block and an unloadable bank from another tab, own texts for 401/403 and bad responses [protocol]; a visible warning for unreadable local progress with "use the synced copy" or "start fresh" [the step-1 protocol case]; F7, Start fresh removes every app key and an invalid resume link suppresses the first-run tour [protocol, data]; C22, a neutral empty activity text (2519) [progress]; tour sample count and card badge from the variant count, not `/3` and `% 3` (1760, 1833, 2099, 3512) [tour, variants]; `initializeBank` latest-wins (3705), the router also sends `key === null` to preferences and progress, a failed variants patch shows a notice [tabs]; one refresh policy for every action, one focus rule in `Screen.leave` [navigation, parked, progress]; `#slide-preview` placed by CSS order instead of moved (1700–1704), no `save()` during the tour preview [slides, tour].
- **C-4 `Math.random` re-baseline:** options shuffled when a session is built, not when a card is first shown; a fixed demo session for the tour preview (2919); the affected screenshots re-recorded once, each reviewed.

## 6. Audit proposals dropped or deferred

- Per-course key scoping and key-isolation tests: until a second course exists (§4). `ajv`, valibot or zod: one approach, the own decoders (§4).
- Merge property tests and schema fuzzing: table cases instead; the record merge is not commutative by design (local wins exact ties) and decoders return `Result`, so they cannot throw.
- Unit tests for lock coalescing and the sync state machine: `tabs.spec` and `protocol.spec` prove `state/`; a fake lock manager would mirror the code.
- `Screen.mount(signal)` and `{ signal }` on every listener: no screen is ever unmounted. `state/bootstrap.ts` with `connectDevice`: folded into `SyncClient.connect`, one owner for the sync key.
- Single-flight `initializeBank` and the eager shuffle at session build: phase C (C-3, C-4), both change behaviour.
- `noPropertyAccessFromIndexSignature` (62 bracket rewrites for nothing the decoders miss); persisting `sampleIndex` instead of `sampleNumber` (renames a stored field; a `SampleNumber` type fixes the confusion); 70-line `mount*` and 45/80-line test limits, `complexity` 12, `max-lines` 250 (superseded by §2).
