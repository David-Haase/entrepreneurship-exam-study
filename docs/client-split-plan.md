# Client split plan: `src/client/main.js` → strict TypeScript modules

Design only, nothing implemented. It was reviewed by Gemini 4 Neon High ("proceed with listed changes, no redesign") and those changes are applied here. Line numbers are `src/client/main.js` at `b00051d` (Prettier-formatted, 3,904 lines; the C-numbers in `docs/findings.md` cite the pre-format file). Gate for every step: `npm run check` (format, lint, `tsc` ×3, `node --test`, build, and the full e2e suite including `tests/e2e/tabs.spec.ts` and the step-0 specs, against its own fresh build on :4175), plus `npm run verify:mutations` where a step says so.

## 0. Rules for the port

- **Move, don't rewrite.** Port statement for statement. Types are erased (`erasableSyntaxOnly`), so the only intended runtime changes are the phase-A deletions named in each step.
- **Untrusted input stays `unknown`.** Data from storage, the network, files and the DOM keeps its original checks. A strict-lint finding on such a value (`no-unnecessary-condition`, `||` → `??`, `!navigator.locks`) is answered with a type, never by deleting the check (R3).
- **No hidden state.** No module-level `let` and no top-level side effects (lint). Mutable data lives in `AppContext`. A screen's private state lives in the closure of its own `mount*` factory. Only `main.ts` runs startup code.
- **Clock and randomness are arguments** of `core/` functions. Only the four home modules touch the platform (§4).
- **CSS imports stay in `main.ts`** in today's order (lines 1–11) because the cascade depends on it.
- **Phase-C code stays** and is marked `// D15 C<n>, phase C`: C2 `generation=2`, C4 signature aliases, C8 figure fallbacks, C17 sample-feedback fields, C18–C21, C22 activity empty text, and the D14 disputed code. F1/F4 behaviour stays as it is until a deliberate change after parity.

**Invariants every step re-proves**

- I1 **`Math.random` order.** (a) The writer id at init (line 128). (b) In each render, `orderNewQuestions` shuffles only in "shuffle" order and `displayOptionOrder` shuffles an entry the first time it is shown (`??=`). (c) The first-run tour comes after the initial render: `openQuickTour` shuffles the tour answers, then renders its preview (a fresh preview session, so it shuffles again).
- I2 **Storage contract.** The same key names, the progress document text `{"records","reviewSettings","questionSignatures","bankRevision"}` in that key order (tabs compare it as text, `lastStoredText`), the tab view (`studyViewFields` + `bankRevision` + `questionSignatures`; sessions lose only the C12/C14 fields `continuous` and `retryDelay`), the `/scenario-samples` and `/pending-progress` suffixes, and the preference values.
- I3 **Sync contract.** GET, then PUT only when the records differ. Query `bank`, `generation=2`, `bankRevision=<embedded revision>`, `progressVersion=6`, the Bearer header, an 8 s timeout, `keepalive` up to 64 KiB, up to 4 attempts on 409, and the 410 message.
- I4 **Bank identity.** `validateBank` returns its argument. `bank.active === defaults.bank` gates the scenario variants. `withCompatibleEmbeddedFigures` runs on every load path and adds `figureFallbacks: {}`. The served revision stays `tum-entrepreneurship-study-ws2627-reviewed-ededd6e4`.
- I5 **Prototype-free records.** `Object.create(null)` creates the records (`loadState`), and `mergeProgress` writes them with `Object.defineProperty`.
- I6 **`ctx.study` identity.** Only `configureBank` replaces it and only the tour preview swaps it. No code holds it across a call that can reconfigure (`syncFromStorage`, `refreshBeforeAction`, `configureBank`).
- I7 **Startup order.** CSS imports, `collectDom`, writer id, embedded bank, listeners on a shared target in today's order (only `document` and `window` are shared), `adaptFilters`, preferences (sidebar, sources, slide preview, shortcuts), `connect`, then `initializeBank` (render, then the first-run tour).
- I8 **Same DOM.** The same ids, markup, classes, attribute writes, focus targets and DOM moves. The only exceptions are the deletions of the C7 `<html>` attributes and the C26 id.

## 1. Module map (37 modules plus `virtual-course.d.ts`, about 4,000 lines including types)

`main.ts` (~80 lines) runs, in order: the CSS imports (1–11), `collectDom(document)`, `createWriterId(now())` (128), `JSON.parse(dom.questions.textContent)` (71) and `createContext`; then `createStore` and `createSync`, whose hooks close over `app` and the screens (§2 rule); the `App` object; the `mount*` calls in today's listener order (3167–3806); `createRenderLoop`; and `startApp(app, { tour })` (3880–3904). It is the only importer of `virtual:course`.

**core/**: deterministic logic. It is type-checked twice: by `tsconfig.json`, and by `tsconfig.node.json`, which has no DOM lib. It may mutate the records and sessions it is given wherever `main.js` mutates them.

| Module               | Exports (responsibility)                                                                                                                                                                                                                                                                                                                                                              | From main.js                                                               | ~Lines | Imports                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------ | ------------------------------------------------ |
| `types.ts`           | `Bank`, `Question`, `ScenarioSample`, `ProgressRecord`, `ReviewSettings`, `SamplingPreferences`, `StudyState`, `Session`, `HistoryCard`, `SessionItem`, `Feedback`, `Draft`, `Mode`, `BankIndex`, `Random`; `CourseMeta` re-exported                                                                                                                                                  | shapes of 195–362, 573–664, 858–888, 1386–1410                             | 150    | `src/shared/course.ts` (type)                    |
| `fingerprint.ts`     | `stableStringify`, `bankIdentity`, `encodeStorageId`, `questionSignatures(questions, aliases?)` (C4)                                                                                                                                                                                                                                                                                  | 131–169                                                                    | 50     | types                                            |
| `dates.ts`           | `isCalendarDate`, `localDay(date)` (no default; the clock passes `new Date()`), `calendarDate`, the 4 en-GB formatters                                                                                                                                                                                                                                                                | 43–46, 459–463, 1158–1165                                                  | 30     | –                                                |
| `bank-validation.ts` | `validateBank(value: unknown): Bank` (identity), `validateScenarioVariants`, `safeRelativePath`, `withCompatibleEmbeddedFigures(value, embedded)` (C8)                                                                                                                                                                                                                                | 183–410, 487–496                                                           | 245¹   | types, dates (`isCalendarDate` at 201)           |
| `records.ts`         | merge rules for synced data: `normalizeProgressRecord`, `mergeProgressRecords`, `mergeFirstRecalls`, `mergeStudyActivity`, `hadIncorrectAnswer` (C18), `recordedPractices` (C19), `validReviewSettings`, `reviewDaysLimit`, `latestReviewSettings`, `defaultSamplingPreferences`, `mergeSamplingPreferences(target, incoming)`; `intervals`, `defaultReviewSettings`, `activityTypes` | 21–33, 412–438, 814–888, 910–975, 1862–1865                                | 185    | types, dates                                     |
| `scheduling.ts`      | card predicates and review rules: `isFreeResponse`, `isUnscored`, `isProgressQuestion`, `reviewRequested`, `isDue`, `isUnseen`, `eligible`, `readyForStudy`, `dueDateFor`, `scheduleReview`, `markSeen`, `saveProgress`, `progressStatus`, `progressStats`, `recallAccuracy`, `studyTotals` (count half of `updateStudyProgress`)                                                     | 27, 1180–1217, 1258–1276, 1290–1331, 2067–2098, 2453–2480                  | 160    | types, dates, records                            |
| `queue.ts`           | queue building: `currentKey`, `scopedQuestions`, `diversify`, `lecturePage`, `compareLectures`, `orderNewQuestions(list, order, random)`, `updateSavedStudyOrder`, `startPracticeSession`, `prioritizeRequestedReviews`, `tomorrowReviews`                                                                                                                                            | 1196–1256 (parts), 1333–1430                                               | 130    | types, dates, scheduling                         |
| `session.ts`         | session lifecycle: `changeDay(study, today)`, `sessionForCurrentMode`, `availableInSession`, `skipUnavailable`, `advance` (`nextQuestion` minus the textarea line), `addRetry`, `clearQuestionDraft`, `canReviewAgain`, `selectedOption`, `parkedQuestionWasUnparked`; `retryDelay`, `minimumRetryDelay`                                                                              | 39–40, 1167–1178, 1432–1519, 1816–1818, 2100–2126, 2972–2977               | 120    | types, fingerprint, scheduling, queue            |
| `card.ts`            | what a card shows: `shuffleOptionOrder(options, random)`, `displayOptionOrder`, `samplingEnabledFor`, `studySampleNumber(…, previewing)`, `sampleQuestion`, `setSampleFeedback` (C17, phase C), `explanationForDisplay`                                                                                                                                                               | 1611–1630, 1820–1860, 1991–2009                                            | 90     | types                                            |
| `labels.ts`          | text and paths: `lectureDisplayName(bank, course, n)`, `lectureFilterLabel`, `paperLabel`, `originText`, `sourcePath`, `figureSource` (C8), `slidePreviewAsset`, `historyResultLabel`, `progressStatusLabels/Colors`, `chartViewTitles`, `reviewIntervalSummary`                                                                                                                      | 34–38, 465–485, 498–503, 1228–1235, 1733–1738, 2402–2429, 3070–3082 (text) | 95     | types, bank-validation                           |
| `progress.ts`        | Progress and Parked data: `historyComparators`, `parkedComparators`, `historySelection(study, cards, filter)`, `parkedSelection(study, questions, filter)` (the DOM reads become `filter`), `recallTrend(input): RecallTrend` (the data half of `renderRecallTrend`), `chartPointLabel`, `recallEmptyDetail` (C22, phase C)                                                           | 2430–2446, 2571–2654 (parts), 2786–2812, 2904–2926                         | 170    | types, dates, records, scheduling, queue, labels |

¹ One schema in one file. If it passes 350 lines, `validateScenarioVariants` moves to `core/variant-validation.ts`.

**state/**: effects and data, no DOM (lint). It reaches the UI only through `StoreHooks` and `SyncHooks`.

| Module              | Exports (responsibility)                                                                                                                                                                                                                                                                             | From main.js                                                                                               | ~Lines | Imports                                            |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------- |
| `clock.ts`          | **only** `Date.now`, `new Date()`, `performance`: `now()`, `today()`, `preciseNow()` (`timeOrigin + now()`)                                                                                                                                                                                          | `Date.now` 128, 2080, 2144, 3138, 3428–3431, 3500, 3517, 3529; `new Date()` 1158; `performance` 1465, 3259 | 15     | core/dates                                         |
| `random.ts`         | **only** `Math.random`, `crypto.getRandomValues`: `random()` (reads `Math.random` at call time, so the e2e seed applies), `createWriterId(now)`, `createProfileKey()`                                                                                                                                | 128, 1093–1096                                                                                             | 20     | –                                                  |
| `storage.ts`        | **only** `localStorage`, `sessionStorage`, `navigator` (for `locks`): `storageKeys` (every `tum-entrepreneurship-*` name, `progressKey(syncKey, bankId)`, `customBankKey(id)`), `local`/`session` get/set/remove that **throw like Web Storage** (callers keep main.js's try/catch), `lockManager()` | 73–76, 101–106                                                                                             | 70     | core/fingerprint                                   |
| `http.ts`           | **only** `fetch`: `request(url, init)`                                                                                                                                                                                                                                                               | 1041, 3823, 3828                                                                                           | 10     | –                                                  |
| `context.ts`        | `AppContext`, `BankContext`, `createContext(embedded, course, writerId)`                                                                                                                                                                                                                             | the `let`s in 18–129                                                                                       | 110    | core/types                                         |
| `preferences.ts`    | device preferences with their original try/catch: sources, slide preview, shortcuts, sidebar, tour seen, chart view (`setChartViewPreference`)                                                                                                                                                       | 1807–1814, 2234–2238, 3150–3191 (storage half), 3871–3876, 3881–3902                                       | 80     | storage                                            |
| `progress-store.ts` | local progress and tab view: `loadState`, `normalizeDraft`, `mergeStoredProgress`, `syncFromStorage(reconfigure)`, `sharedProgress`, `storeState` (lock and pending-progress protocol), `readLocalSampling`, `storeSampling`                                                                         | 171–181, 440–457, 573–664, 682–812                                                                         | 230    | core/*, storage                                    |
| `bank.ts`           | `configureBank` (data half; the DOM half goes to `hooks.bankConfigured`), `readCustomBank`/`saveCustomBank`/`clearCustomBank`, `loadInitialBank(ctx, pageUrl)` (the saved custom bank, else start the `variants_patch.json` fetch, then fetch `questions.json`, in the same request order)           | 505–571, 3546–3574 (storage half), 3808–3844                                                               | 170    | core/*, storage, http, progress-store, preferences |
| `store.ts`          | `createStore(ctx, hooks): Store`, plus the snapshot format shared by sync and file export/import (`progressSnapshot`, `mergeProgress`); passes `configureBank` into `syncFromStorage`, so the imports stay acyclic                                                                                   | 890–908, 977–1010                                                                                          | 130    | bank, progress-store, core/records                 |
| `sync.ts`           | `createSync(ctx, store, hooks, pageUrl): Sync`: `queue`, `run` (`syncProgress`, constants from `src/shared/progress.ts`), `connect(pair)` (storage half of `connectProgress`), `resumeUrl`, `resetDeviceKey`                                                                                         | 1016–1134, 3661–3671 (storage half)                                                                        | 120    | shared/progress, storage, http, random             |

**ui/**: one module per screen or feature. A framework can later take over one screen by replacing its module.

| Module              | Responsibility                                                                                                                                                                                                                                                                      | From main.js                                                                       | ~Lines |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------ |
| `dom.ts`            | typed id registry (§3): `collectDom`, `Dom`, `DomId`, `FocusId`, `isDomId`, `queryAll`, and the `App` type                                                                                                                                                                          | 13–17                                                                              | 240²   |
| `render.ts`         | `createRenderLoop(app, { tour, settings, progress })` → `render` (tour-preview swap via `tour.previewMode()`), `refreshBeforeAction`, `refreshProgressDisplay`; also `renderStudyView` and `renderEmpty`                                                                            | 1473–1493, 2365–2400, 2979–3068, 3712–3729                                         | 170    |
| `layout.ts`         | navigation chrome: `renderRail`, `updateParkedCount`, `renderStudyTotals`, `setSidebarCollapsed`, `adaptFilters`, and `renderBankHeader` (title, exam caption, filter options); mode, filter and order listeners                                                                    | 528–538, 564–567, 1258–1288, 1677–1694, 1704–1719, 3171–3179, 3437–3472, 3799–3803 | 145    |
| `slides.ts`         | `renderSlidePreview`, `openSlideViewer`; `mountSlides(app)` (backdrop-press state in its closure)                                                                                                                                                                                   | 1721–1731, 1740–1805, 3158–3166, 3180–3182, 3192–3224, 3804–3806                   | 130    |
| `study/question.ts` | `renderQuestion`, `makeOption`, `renderCardStats`, `renderFeedback`, `clearFeedback` (shared by Study, Progress and Parked)                                                                                                                                                         | 1632–1675, 1867–2065                                                               | 230    |
| `study/sources.ts`  | citations and the "Show sources" toggle                                                                                                                                                                                                                                             | 1521–1609, 1696–1702, 3150–3157, 3167–3170                                         | 115    |
| `study/actions.ts`  | `mountStudyActions(app)`: answer, reveal, self-rating, assisted attempt, review again, park, next, the recall draft input, early review in the empty state                                                                                                                          | 2128–2151, 2277–2363, 3131–3148, 3225–3279, 3351, 3524–3539                        | 210    |
| `shortcuts.ts`      | `mountShortcuts(app)`: study keys (`setStudyShortcuts`, `keydown`) and swipe to continue (touch state in its closure). Tour keys stay in `tour.ts` until F1                                                                                                                         | 3094–3120, 3183–3191, 3280–3350                                                    | 110    |
| `progress/view.ts`  | `mountProgress(app, chart)` → `{ renderHistory, renderHistoryList }`: the Progress screen, list, queue and back                                                                                                                                                                     | 2752–2902 (parts), 3376–3391, 3414–3436                                            | 170    |
| `progress/chart.ts` | `mountChart(app)` → `{ renderTrend }`: recall and activity canvas, status ring, chart controls, `ResizeObserver`; series, selected day, view and scale (2447–2451) live in its closure                                                                                              | 2482–2569, 2582–2595, 2655–2750, 3392–3413                                         | 210    |
| `parked.ts`         | `renderParkedList`, `closeParkedQuestion` (imported directly by `render.ts` and `study/actions.ts`); list listeners                                                                                                                                                                 | 2928–2970, 3352–3375                                                               | 80     |
| `settings.ts`       | `mountSettings(app)` → `{ render, onBankConfigured }`: the review form (`reviewFormDirty` in its closure), sampling toggles, progress export and import, `downloadJSON`, the bank status and restore button, bank download, import and restore                                      | 515, 568–570, 3010–3031, 3070–3082, 3122–3129, 3473–3523, 3540–3574, 3672–3711     | 225    |
| `devices.ts`        | resume link: hash parsing, `history.replaceState`, the DOM half of `connectProgress`, copying the link, `openDeviceSettings`, the "Start fresh" dialog, `hashchange`                                                                                                                | 1098–1156 (DOM half), 3084–3092, 3575–3577, 3644–3671, 3739–3741                   | 100    |
| `tour.ts`           | `mountTour(app)` → `{ open, previewMode, wasOpened }`: the Quick tour, with its state (2155–2165) in the closure                                                                                                                                                                    | 2167–2275, 3578–3643                                                               | 200    |
| `bootstrap.ts`      | `startApp(app, { tour })`: initial preferences, `connect`, the UI half of `initializeBank` (load error, invalid link, waiting for the resume sync, render, first-run tour), `refreshStudyView`, and the window and document events (online, focus, visibility, cross-tab `storage`) | 3731–3798, 3845–3904 (UI half)                                                     | 145    |

² One line per id that the code uses (197 of 204). It is declarative, so there is nothing to split.

**Key types and signatures**

```ts
// core/types.ts (excerpt)
export type Random = () => number;
export interface SessionItem { id: string; retry: boolean; optionOrder?: number[]; sampleNumber?: number }
export interface Feedback { title: string; schedule?: string; hard?: boolean; assisted?: boolean;
  awaitingSelfRating?: boolean; sample?: number; sampleTitle?: string; sampleSelected?: number | null } // C17 fields: phase C
export interface Session { items: SessionItem[]; index: number; selected: number | null; feedback: Feedback | null;
  questionOrder?: QuestionOrder; openPeekId?: string | null; response?: string } // no continuous/retryDelay/lectureOrdered/sample
export interface HistoryCard { history: true; selected: null; feedback: Feedback }
export interface StudyState { records: Record<string, ProgressRecord>; sessions: Record<string, Session>;
  drafts: Record<string, Draft>; pendingPeeks: Record<string, true>; day: string; mode: Mode; lecture: string;
  origin: "all" | QuestionKind; paper: string; questionOrder: QuestionOrder; historySort: HistorySort;
  parkedSort: ParkedSort; reviewSettings: ReviewSettings; questionSignatures: Record<string, string>; bankRevision: string }
export interface BankIndex { questions: readonly Question[]; byId: ReadonlyMap<string, Question>;
  consolidationDay: string | null; variants: ReadonlyMap<string, readonly ScenarioSample[]> }
// core functions (study state and bank are explicit; nothing global)
validateBank(value: unknown): Bank                                            // returns `value` (I4)
scheduleReview(record: ProgressRecord, hard: boolean, plan: { day: string; consolidationDay: string | null; settings: ReviewSettings }): string | undefined
markSeen(study: StudyState, question: Question, entry: SessionItem, stamp: { now: number; attemptId(): string }): ProgressRecord
sessionForCurrentMode(study: StudyState, bank: BankIndex, random: Random): Session
shuffleOptionOrder(options: readonly string[], random: Random): number[]
studySampleNumber(study: StudyState, bank: BankIndex, prefs: SamplingPreferences, question: Question,
  session: Session | HistoryCard, previewing: boolean): number
// state/context.ts
export interface AppContext {
  readonly course: CourseMeta; readonly embedded: Bank; readonly writerId: string;
  defaults: { bank: Bank; variants: Variants };    // set once by initializeBank
  bank: BankContext;                               // BankIndex + active, custom, revision, lectureValues, paperValues,
                                                   // deadline, reviewSettingsRecordId; replaced whole by configureBank
  study: StudyState | null;                        // I6
  persist: { key: string; lastStoredText: string | null | undefined; pendingSave: { key: string; revision: string } | null;
             blocked: boolean; revisionNotice: string };
  sync: { key: string; timer?: ReturnType<typeof setTimeout>; running: boolean; queued: boolean;
          resumePending: boolean; invalidResumeLink: boolean };
  sampling: SamplingPreferences;
  prefs: { chartView: ChartView | ""; slidePreview: boolean | null; shortcuts: boolean };
  view: { historyQuestionId: string | null; attempts: number };
}
// state hooks and services
export interface StoreHooks { bankConfigured(custom: boolean): void; bankBlocked(message: string): void; storageSaved(ok: boolean): void }
export interface SyncHooks { status(message: string): void; progressMerged(): void }
export interface Store { configureBank(bank: Bank, custom?: boolean): void; storeState(): void; syncFromStorage(): boolean;
  mergeProgress(snapshot: Readonly<Record<string, unknown>>): { changed: boolean; matched: number; settingsChanged: boolean };
  progressSnapshot(): Record<string, ProgressEntry>; readLocalSampling(): boolean; storeSampling(): void }
export interface Sync { queue(): void; run(): Promise<boolean | undefined>; connect(pair: string | null): DeviceLink;
  resumeUrl(): URL; resetDeviceKey(): void }
// ui/dom.ts: the App is data plus the three cyclic callbacks
export interface App { readonly ctx: AppContext; readonly dom: Dom; readonly store: Store; readonly sync: Sync;
  render(focus?: FocusId): void; refreshBeforeAction(): boolean; refreshProgressDisplay(): void }
// screen factories: private state stays in the closure, only these methods leave it
mountTour(app: App): { open(opener?: HTMLElement | null): void; previewMode(): Mode | null; wasOpened(): boolean }
mountSettings(app: App): { render(focus?: FocusId): void; onBankConfigured(custom: boolean): void }
mountChart(app: App): { renderTrend(cards: readonly Question[]): void }
createRenderLoop(app: App, screens: { tour: Tour; settings: Settings; progress: Progress }): Pick<App, "render" | "refreshBeforeAction" | "refreshProgressDisplay">
```

## 2. State model

**Pattern: explicit context with an immediate-mode render.** `AppContext` holds the mutable, DOM-free data. `App` is `{ ctx, dom, store, sync }` plus the three callbacks that would otherwise form cycles: `render`, `refreshBeforeAction` and `refreshProgressDisplay`. It is passed explicitly. An action reads `app.ctx`, changes it through `core/` and `state/` functions, then calls `app.render(focus)` and `app.sync.queue()` exactly where main.js does today. `state/` reports changes as return values or through hooks. There are no subscriptions, observers or event bus. Keeping the explicit calls keeps the render call graph and therefore the `Math.random` order (I1).

| Group                   | Owner (only writer)                                   | Variables from main.js                                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bank                    | `state/bank.ts`, replaced whole                       | `activeBank` 85, `scenarioVariants` 87, `questions` 90, `questionById` 91, `lectureValues` 93, `paperValues` 94, `activeBankRevision` 97, `deadline` 19, `consolidationDay` 20, `reviewSettingsRecordId` 89; `lectureTitles` 92 deleted (C24) |
| Defaults                | `state/bank.ts` (`loadInitialBank`)                   | `defaultBank` 72, `defaultVariants` 86; `embeddedBank` 71 becomes `ctx.embedded` (const)                                                                                                                                                      |
| Study                   | `state/progress-store.ts` (load) + actions via core   | `state` 95; swapped only by `ui/render.ts` (tour preview)                                                                                                                                                                                     |
| Persistence             | `state/progress-store.ts`                             | `storageKey` 96, `lastStoredStateText` 112, `pendingProgressSave` 113, `blockedByExternalRevision` 127, `revisionNotice` 111                                                                                                                  |
| Sync                    | `state/sync.ts`                                       | `syncKey` 79, `syncTimer` 80, `syncing` 81, `syncQueued` 82, `resumePending` 98, `invalidResumeLink` 99; `syncEnabled` 77 (C7) and `moveToOrigin` 78 (C5) deleted                                                                             |
| Sampling                | `state/progress-store.ts`, `core/records.ts`          | `samplingPreferences` 88                                                                                                                                                                                                                      |
| Device preferences      | `state/preferences.ts`                                | `chartViewPreference` 107, `slidePreviewPreference` 108, `studyShortcutsEnabled` 109                                                                                                                                                          |
| Ids                     | `main.ts` (const), `ui/study/actions.ts` via core     | `draftWriterId` 128, `studyAttemptSequence` 129 (`ctx.view.attempts`)                                                                                                                                                                         |
| Shared screen state     | `ui/progress/view.ts`, `ui/layout.ts`, `ui/render.ts` | `historyQuestionId` 100 (`ctx.view`, because the preview swaps it)                                                                                                                                                                            |
| Screen-private UI state | the closure of its screen's factory                   | `reviewFormDirty` 110 → `mountSettings`; tour 2155–2165 (10) → `mountTour`; chart 2447–2451 (5) → `mountChart`; `pressOnSlideBackdrop` 3218 → `mountSlides`; `reviewTouch` 3331 → `mountShortcuts`                                            |

The constants (18 groups in 18–129, 2414–2446) move to the module that uses them. Storage names all go to `state/storage.ts`.

**Render call graph (unchanged)**

```text
listener (ui) → app.refreshBeforeAction() → store.syncFromStorage() [→ store.configureBank() → hooks.bankConfigured]
             → core mutation of ctx.study (scheduling/session/card) → app.render(focus) → app.sync.queue()
render (ui/render.ts): guard study && !resumePending → changeDay → tour.previewMode()? swap ctx.study + ctx.view.historyQuestionId
  → renderStudyView: settings → settings.render + slides.renderSlidePreview(false) + layout.renderRail/renderStudyTotals
                     history  → progress.renderHistory → study/question.renderQuestion | stats + chart.renderTrend + list
                     practice/parked → core.sessionForCurrentMode/skipUnavailable → layout → study/question.renderQuestion
                                       (→ sources.addCitation, renderCardStats, renderFeedback, slides.renderSlidePreview)
                                       | parked.renderParkedList | renderEmpty
  → store.storeState()
sync.run (async) → hooks.status(text); merged remote → hooks.progressMerged → app.refreshProgressDisplay()
  (light path: totals, parked count, card stats, storeState; or closeParkedQuestion; or render)
partial renders as today: parked search/origin, history search/status/wrong, sort changes (+ storeState),
chart view/day, tour sample, shortcut and slide-preview toggles, sources toggle
```

**Cross-feature calls**

- **Late-bound:** only `render`, `refreshBeforeAction` and `refreshProgressDisplay`, which `main.ts` fills from `createRenderLoop`.
- **Direct imports:** everything else is a plain function, imported where needed: `closeParkedQuestion` (`parked.ts`), `renderSlidePreview` and `openSlideViewer` (`slides.ts`), `study/question.ts`, `layout.ts`. `openDeviceSettings` lives in `devices.ts`, its only caller.
- **Screen instances:** a screen with private state returns a small instance for the modules that need it: `tour` to `render.ts` (`previewMode`) and `bootstrap.ts` (`open`, `wasOpened`), `settings` to `render.ts` and the `bankConfigured` hook, `chart` to `progress/view.ts`.
- **State to UI:** only through hooks. `bankConfigured` covers the DOM writes at 515, 528–538 and 564–570 (via `layout.renderBankHeader` and `settings.onBankConfigured`), `bankBlocked` 736 and the storage-event error, `storageSaved` 790/797, `SyncHooks.status` 1012–1014, `progressMerged` 1067. `pageUrl` (`() => location.href`) is passed in, so `state/` never reads `window`. The import-cycle unit test (§4) keeps the graph acyclic.

**Rule for hooks and callbacks.** The hooks given to `createStore`/`createSync`, and the `App` callbacks, close over `app`, `settings` and `loop`, which `main.ts` declares after them. That is safe only because `create*` and `mount*` factories never call a hook, a callback or `app.*` synchronously: they only store them and register listeners. A violation reads a `const` in its temporal dead zone and throws a `ReferenceError` at startup, which fails every e2e test. Code review checks the rule.

## 3. Typed DOM registry

```ts
// ui/dom.ts
const ids = {
  questions: HTMLScriptElement, // injected by the course plugin
  "bank-title": HTMLHeadingElement,
  "lecture-filter": HTMLSelectElement,
  "daily-plan-progress": HTMLProgressElement,
  "recall-canvas": HTMLCanvasElement,
  "filter-panel": HTMLDetailsElement,
  "quick-tour": HTMLDialogElement
  // … one entry per id the code uses (197), in index.html order
} as const satisfies Record<string, abstract new () => HTMLElement>;
export type DomId = keyof typeof ids;
export type Dom = { readonly [K in DomId]: InstanceType<(typeof ids)[K]> };
export const isDomId = (value: string | undefined): value is DomId => value !== undefined && Object.hasOwn(ids, value);
export function collectDom(root: Document): Dom {
  const dom: Partial<Record<DomId, HTMLElement>> = {};
  const problems: string[] = [];
  for (const id of Object.keys(ids) as DomId[]) {
    const element = root.getElementById(id);
    if (element instanceof ids[id]) dom[id] = element;
    else problems.push(`#${id}: expected ${ids[id].name}, found ${element?.tagName ?? "nothing"}`);
  }
  if (problems.length) throw new Error(`index.html does not match ui/dom.ts:\n${problems.join("\n")}`);
  return dom as Dom;
}
```

- Access keeps today's shape: `elements["bank-title"]` becomes `app.dom["bank-title"]`, with the element type known. The markup does not change. Like today, it is a snapshot taken at startup, so references survive the DOM moves of `#slide-preview`.
- A missing or retyped id throws at startup and lists every problem, so every e2e test fails loudly instead of one screen breaking quietly.
- Dynamic lookups get types. `render(focus)` takes a `FocusId`, an `Extract<DomId, …>` of the 8 ids it is called with (`question-title`, `feedback-title`, `hide-slide`, `unknown-choice`, `settings-title`, `history-title`, `parked-title`, `empty-title`). `data-tour-target` values go through `isDomId` once in `mountTour`, throwing on unknown values. `[data-mode]`, `[data-self-rating]`, `[data-tour-step]` and `[data-tour-answer]` go through `queryAll(root, selector, type)` plus a small guard per dataset value (`asMode`). Event targets use `event.target instanceof Element ? event.target.closest(…) : null`.

## 4. ESLint, tsconfig and the cycle test

```js
// eslint.config.js: replaces the three layer(...) lines at the end (they still say `app/`, not `state/`)
const effects = [
  { home: "src/client/state/random.ts", members: [["Math", "random"], ["crypto", "getRandomValues"], ["crypto", "randomUUID"]] },
  { home: "src/client/state/clock.ts", members: [["Date", "now"], ["performance", "now"], ["performance", "timeOrigin"]],
    syntax: ["NewExpression[callee.name='Date'][arguments.length=0]", "CallExpression[callee.name='Date']"] },
  { home: "src/client/state/storage.ts", globals: ["localStorage", "sessionStorage"],
    members: [["window", "localStorage"], ["window", "sessionStorage"], ["globalThis", "localStorage"],
              ["globalThis", "sessionStorage"], ["navigator", "locks"]] },
  { home: "src/client/state/http.ts", globals: ["fetch"], members: [["window", "fetch"], ["globalThis", "fetch"]] }
];
const moduleState = ["Program > VariableDeclaration[kind='let']", "Program > ExportNamedDeclaration > VariableDeclaration[kind='let']"];
const htmlStrings = [{ property: "innerHTML" }, { property: "outerHTML" }, { property: "insertAdjacentHTML" },
                     { object: "document", property: "write" }, { object: "document", property: "writeln" }];
const domGlobals = ["document", "window", "location", "history", "navigator", "matchMedia", "ResizeObserver",
                    "HTMLElement", "Element", "Node", "CSS"];
const domTypes = "TSTypeReference[typeName.name=/^(Window|Document|Element|Node|ParentNode|SVGElement|HTML\\w*|\\w*Event)$/]";
const pureGlobals = ["setTimeout", "setInterval", "URL", "console"];     // core/ only: time, URLs and logging come in as values
// tier: "ui" (no DOM limits), "state" (DOM-free), "core" (DOM-free and pure)
const clientRules = ({ home, tier = "ui" } = {}) => {
  const others = effects.filter(effect => effect.home !== home);
  const only = effect => `Only ${effect.home} may do this (D16).`;
  const noDom = "core/ and state/ never touch the page; ui/ passes values or hooks in (D7).";
  const dom = tier === "ui" ? [] : domGlobals.filter(name => !(name === "navigator" && home === "src/client/state/storage.ts"));
  return {
    "no-restricted-globals": ["error",
      ...others.flatMap(effect => (effect.globals ?? []).map(name => ({ name, message: only(effect) }))),
      ...dom.map(name => ({ name, message: noDom })),
      ...(tier === "core" ? pureGlobals.map(name => ({ name, message: "core/ is pure (D7)." })) : [])],
    "no-restricted-properties": ["error",
      ...others.flatMap(effect => effect.members.map(([object, property]) => ({ object, property, message: only(effect) }))),
      ...htmlStrings.map(rule => ({ ...rule, message: "Build nodes with the DOM API; no HTML strings." }))],
    "no-restricted-syntax": ["error",
      ...moduleState.map(selector => ({ selector, message: "Module-level state belongs in AppContext or a factory closure." })),
      ...others.flatMap(effect => (effect.syntax ?? []).map(selector => ({ selector, message: only(effect) }))),
      ...(tier === "ui" ? [] : [{ selector: domTypes, message: noDom }])]
  };
};
const notClient = ["**/server/**", "**/scripts/**"];
// inside defineConfig(...), after the globals blocks:
  { files: ["src/**/*.ts", "scripts/**/*.ts"], rules: { "max-lines": ["error", { max: 350, skipBlankLines: true, skipComments: true }] } },
  { files: ["src/client/**/*.ts"], rules: clientRules() },
  { files: ["src/client/state/**/*.ts"], rules: clientRules({ tier: "state" }) },
  { files: ["src/client/core/**/*.ts"], rules: clientRules({ tier: "core" }) },
  ...effects.map(({ home }) => ({ files: [home], rules: clientRules({ home, tier: "state" }) })),
  layer(["src/client/*.ts"], notClient),
  layer(["src/client/core/**"], ["**/state/**", "**/ui/**", "**/main.ts", "virtual:*", ...notClient]),
  layer(["src/client/state/**"], ["**/ui/**", "**/main.ts", "virtual:*", ...notClient]),
  layer(["src/client/ui/**"], ["**/main.ts", "virtual:*", ...notClient]),
  layer(["src/server/**", "src/shared/**"], ["**/client/**"])
```

- **Homes.** `Math.random` and `crypto.getRandomValues` live in `state/random.ts`; `Date.now`, `new Date()` without arguments, `Date()` and `performance` in `state/clock.ts`; `localStorage`, `sessionStorage` and `navigator` (for `locks`) in `state/storage.ts`; `fetch` in `state/http.ts`. `new Date(y, m, d)`, `new Date(string)` and `Date.parse` (C21) stay allowed because they do not read the clock.
- **No DOM in core or state.** `core/` and `state/` may not name page globals (`location`, `history`, `navigator` except in `storage.ts`, `matchMedia`, `ResizeObserver`, …) or DOM types (`Window`, `Document`, `ParentNode`, `SVGElement`, `HTML*`, `*Event`). `core/` additionally gets no `setTimeout`, `setInterval`, `URL` or `console`.
- **No HTML strings.** `innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write` are banned in all client code; there are 0 uses today.
- **tsconfig:** add `"src/client/core"` to `tsconfig.node.json` `include` (lib `es2023`, no DOM). A DOM name in `core/` then fails `tsc`, and `node --test` imports core directly.
- **Cycle test.** `tests/unit/import-cycles.test.ts` (~25 lines, no new dependency) reads every `src/client/**/*.ts`, follows relative `import`/`export … from` value edges (it skips `import type`, which is erased), runs a DFS and fails with the cycle path. It covers cycles inside a layer, which the layer rules cannot see.
- `main.js` stays on the ESLint ignore list until step 9. The rules apply to the TypeScript modules from step 1 on.

## 5. Course metadata (`content/courses/tum-entrepreneurship/course.json`)

```json
{
  "$schema": "../../schemas/course.schema.json",
  "id": "tum-entrepreneurship",
  "title": "Entrepreneurship",
  "examDate": "2026-12-11",
  "lectureNames": { "0": "Historical exam material", "1": "Introduction", "…": "…", "14": "Course wrap-up" },
  "nameOnlyLectures": [0, 5, 6, 8, 12],
  "paperNames": { "W22": "Winter 2022/23", "S23": "Summer 2023", "…": "…", "S25": "Summer 2025" },
  "tour": {
    "sampleQuestionId": "W23-27",
    "slide": { "href": "slides/L4.pdf#page=11", "title": "Opportunity development and planning" }
  }
}
```

- **Where each field comes from.** `lectureNames` from `knownLectureNames` (55–70, C24); `paperNames` from 47–54; `nameOnlyLectures` from the literal list in `lectureFilterLabel` (498–503); `tour` from 2205 and 3610–3613. `title` and `examDate` (`string | null`) come from the static header markup (`<title>`, `#bank-title`, `#exam-date-caption`), which is what shows before JS runs and on the bank-load-error screen; `examDate: null` renders "Lecture and exam practice", like main.js 565–567. The bank-driven deadline logic is unchanged (`activeBank.examDate || null`), so a custom bank without `examDate` still shows "Lecture and exam practice" (data spec).
- **Build.**
  - `src/shared/course.ts` holds the `CourseMeta` type, shared by the plugin, the content tests and the client.
  - `scripts/lib/course.ts` adds `coursePaths().course`, `loadCourse().meta`, and these checks in `courseProblems`: `examDate` and `title` equal the bank's (until phase C); every bank lecture has a name equal to `bank.lectureNames`; every bank paper has a name; `nameOnlyLectures` are bank lectures; the tour question has variants and its slide preview file exists.
  - `scripts/vite/course-content.ts` serves `virtual:course` (`resolveId`/`load` → `export default <meta JSON>`). In `transformIndexHtml` (`order: "pre"`) it replaces `{{course.title}}` and `{{course.examCaption}}` in `index.html`, HTML-escaping both (`& < > "`), with the en-GB long date built from the date parts. It keeps injecting `#questions` and watches `course.json`.
  - `src/client/virtual-course.d.ts` declares the module. Only `main.ts` imports it and puts it in `ctx.course`.
- **Proof that the bank stays unchanged** (all recorded in the step-2 evidence):
  - `bankJson`, `variantsJson` and `bootstrapJson` are computed from the bank and variants files only.
  - `shasum -a 256 dist/client/questions.json` = `89d255646954ade91ae66c1b58492e45cfe732c1375981dbf1880564b2204cf0` before and after.
  - The `#questions` bootstrap text and the rest of `dist/client/index.html` are identical apart from the hashed `/static/` names.
  - `tests/content/bank.test.ts` pins `bankIdentity({ ...bank, figureFallbacks: {} })` = `…-ededd6e4` [C8], `bank.revision` = `c5916b224d14428b` and one signature (`S23-1-a610822d`).
  - The e2e sync specs assert `bankRevision` on every request.

## 6. Steps (each one commit, `npm run check` green, evidence in `.evidence/`)

- **Step 0. Characterize the protocol paths first.** Before any porting, add `tests/e2e/protocol.spec.ts` (no app change) with Playwright `page.route` stubs on `/api/progress`. **409 retry:** PUT answers 409 once, then goes through; the requests are GET, PUT 409, GET, PUT 200 and the status reads "Progress synced.". **410:** the status reads "Saved on this device. Reload to sync with the updated question bank.". **Invalid `#pair`:** `/#pair=<invalid>` clears the hash and opens Settings with "Progress and devices" open and "This resume link is incomplete.". **External revision:** a second tab writes the progress key with another `bankRevision`; this tab's next action shows "… changed in another tab. Reload this page to continue with the current question bank." (735–738) and saves nothing. The specs must be green on the frozen baseline (`E2E_BASE_URL=http://127.0.0.1:4101`) and on the current build; then run `npm run verify:mutations`. Day rollover is covered by the step-4 unit tests instead.
- **Step 1. Skeleton and guard rails (lowest risk).** Add the §4 ESLint block, the tsconfig include and `tests/unit/import-cycles.test.ts`. Create `core/types.ts`, `core/fingerprint.ts` and `core/dates.ts`; main.js imports them, with one-line adapters such as `const questionSignatures = () => fp.questionSignatures(questions, aliasesFor(activeBank))`. Add `tests/unit/fingerprint.test.ts` and `tests/content/bank.test.ts`. _Phase A:_ none. _Riskiest:_ I4 (fingerprint, storage ids). _Check:_ the pinned values, the sync and data specs. Also add one violating file per rule (a core→ui import, a client→`src/server` import, `Math.random()` in ui, `localStorage` in core, `document` in state, `setTimeout` in core, `innerHTML` in ui, a module-level `let`, a 351-line file, a two-module cycle), confirm that lint or the cycle test fails with its message, then delete the files.
- **Step 2. Course metadata.** Add §5 (`course.json` with its schema, the loader, the plugin, `virtual:course`, the `index.html` placeholders); main.js reads names from `course`. _Phase A:_ C24 (`knownLectureNames` 55–70, `lectureTitles` 92/516–520, the `lectureTitle` check at 331). _Riskiest:_ the served bytes. _Check:_ the §5 proof list; the navigation and data specs ("Lecture 1: Introduction", "Summer 2024 (S24)", "Lecture and exam practice").
- **Step 3. Core data rules.** Move `core/bank-validation.ts`, `core/records.ts` and `core/labels.ts`, with adapters in main.js that read `activeBank`, `samplingPreferences` and `course` at call time; add the unit tests from §7. _Phase A:_ C11 (the string branch of `normalizeDraft` at 172 and the `session.response` loop at 616–627). _Riskiest:_ I4 (identity, which gates the variants) and the record merge. _Check:_ unit tests, the variants spec (`scenario-sample-2` screenshot), the record shape in the sync spec, the progress import in the data spec.
- **Step 4. Core study rules.** Move `scheduling`, `queue`, `session`, `card` and `progress` (data halves only). main.js passes `() => Math.random()` and its clock values for now. `displayOptionOrder` moves with its C15 branch, which step 7b deletes. _Phase A:_ C12 (`continuous` at 638, 1399, 1434; `session.continuous` → `mode === "practice"` at 2286 and 2324), C13 (1364–1367), C14 (`retryDelay !==` at 1435 and the session field at 1401, 1440, 3369), C16 (1833, 1838–1839). _Riskiest:_ I1. _Check:_ the random-call-count and day-rollover unit tests (§7); the study, variants, tour, tabs and sync specs including option order after reload, and all 43 screenshots; the tour preview steps 3–5. Retarget the mutations (intervals → `core/records.ts`, shuffle → `core/card.ts`), then run `npm run verify:mutations`.
- **Step 5. Context and effect homes.** Add `state/context.ts`. Inside main.js, rename the closure `let`s (18–129) to `ctx.*` and delete the declarations, so a missed rename throws at once. Add `state/clock.ts`, `random.ts`, `storage.ts`, `http.ts` and `preferences.ts`, and route every platform call in main.js through them. _Phase A:_ C6 (84, 671–680, 3880), C9 (558 fallback, `readSavedProgress` 666–669). _Riskiest:_ I2 and I6. _Check:_ `rg -n "Math\.random|Date\.now|new Date\(\)|localStorage|sessionStorage|fetch\(|performance\." src/client/main.js` finds nothing; the sync, tabs, data, settings and navigation specs. Run one scripted journey on the step-4 and step-5 builds, dump localStorage and sessionStorage on both, and require them to be identical.
- **Step 6. State services.** Move `progress-store`, `bank` (with `loadInitialBank`), `store` (with the snapshot format) and `sync`; main.js passes `StoreHooks`/`SyncHooks` that call its DOM functions. _Phase A:_ C5 (78, 1131, 3854–3863); C7 (77, `progressStoragePrefix` 83, which is dead once sync is always on, 1099, the offline tour text 2229–2231, 3740, 3765, 3774, 3821–3826, and the `<html>` attributes `data-progress-sync`/`data-scenario-variants`, which no CSS or test reads); C10 (596–602: the tab view comes only from sessionStorage). _C10 trap:_ write `const saved = tabView || {}`, not plain `tabView`; otherwise `saved.bankRevision` (603) throws in every fresh tab and `loadState`'s outer `catch` returns `initial`, which silently drops the records it has just loaded. _Riskiest:_ I2–I5. _Check:_ `tabs.spec.ts` (cross-tab answer, tab-local view, custom-bank reconfiguration, Web Lock + pending-progress across a reload); the step-0 `protocol.spec.ts` stubs (409 retry, 410 text, invalid `#pair`, external-revision block); the request assertions in the sync spec; the data, settings and variants specs. Retarget the `progressVersion` mutation to `state/sync.ts`, then run `npm run verify:mutations`.
- **Step 7a. Typed DOM only.** Add `ui/dom.ts`. main.js replaces `elements` with `collectDom(document)` and changes nothing else. _Phase A:_ none. _Riskiest:_ I8 (every type in the table matches the markup). _Check:_ the full suite; a wrong type or a missing id throws at startup, so every test fails.
- **Step 7b. The Study screen.** main.js builds `App` from `ctx`, `dom`, `store`, `sync` and its local render functions, then moves `ui/slides.ts`, `ui/study/question.ts`, `ui/study/sources.ts`, `ui/study/actions.ts` and `ui/shortcuts.ts`. _Phase A:_ C15 (1625 in `core/card.ts`, and 1649 and 2029 become `session.history` checks). _Riskiest:_ I8 (focus, `aria-keyshortcuts`, the peek figure move) and I1 inside `renderQuestion`. _Check:_ the study, slides and data specs and their screenshots; a `verify-app` drive for swipe to continue on mobile and the R, F, Enter and Space keys. Retarget the review-again mutation to `ui/study/actions.ts`, then run `npm run verify:mutations`.
- **Step 8a. Progress and Parked.** Move `ui/progress/view.ts`, `ui/progress/chart.ts` (its state in the `mountChart` closure) and `ui/parked.ts`. _Phase A:_ none. _Riskiest:_ the canvas sizing via `ResizeObserver`, the chart view and selected-day state, and focus return in Parked. _Check:_ the progress specs (3 screenshots) and the parked spec; drive the chart's view switch and day selection.
- **Step 8b. Settings, Devices and Tour.** Move `ui/settings.ts` (with the bank controls and `onBankConfigured`), `ui/devices.ts` (with `openDeviceSettings`) and `ui/tour.ts` (`mountTour`). _Phase A:_ none (C22 is phase C). _Riskiest:_ in the tour, I1 (render → tour-answer shuffle → preview render) and I6 (the preview swap). _Check:_ the tour spec (2 screenshots); the settings, sync, data and protocol (invalid `#pair`) specs.
- **Step 9. Bootstrap and cleanup.** Move `ui/render.ts` (`createRenderLoop`), `ui/layout.ts` (with `renderBankHeader`) and `ui/bootstrap.ts` (with the window events). What is left of main.js becomes `main.ts` (`index.html` `src="./main.ts"`), wired by the §2 rule; drop `main.js` from the ESLint ignore list. _Phase A:_ C26 (`#question-order-field` at `accessibility.css` 77, `id="sample-exam-settings"`) and the rest of C25 (stale docs and comments: the architecture markers, the main.js fact in AGENTS.md, the findings line references, D7/D15 states). _Riskiest:_ I7 and the hook TDZ rule. _Check:_ the full suite; the `dist/client/static/*.css` bytes identical to step 8b; lint clean with no client ignores; `npm run verify:mutations`.

## 7. Unit tests (`tests/unit`, `node --test`, core only)

Each file covers a contract with many cases that the browser covers poorly. None restates an implementation line. Tags mark the assertions that phase C deletes or rewrites: [C8], [C18], [C20], [D14].

- **`fingerprint.test.ts`.** `stableStringify` ignores key order at every depth and keeps array order. `bankIdentity` sanitises the id (`"a b/c"` → `a_b_c-…`). `encodeStorageId("é")` = `"00e9"`. The pinned bank values live in `tests/content/bank.test.ts` [C8], which also checks `course.json` against the bank (§5).
- **`records.test.ts`.** `mergeProgressRecords`:
  - no local record → incoming;
  - the newer `syncReviewedAt` wins; on a tie, more `recallAttempts` wins;
  - the same `lastReviewed` with one streak 0 → streak 0, stage 0 [C20], the earliest `due`;
  - the earliest `firstSeen` is kept (and `firstSeenDay` [C20]);
  - the newer `syncParkedAt` wins; an undefined local `parked` takes the incoming one;
  - `reviewRequestedAt` and `practiceCount` take the maximum; `everIncorrect` sticks (including the `lastResult: "incorrect"` fallback [C18]);
  - the per-day maps merge and keep 7 days;
  - idempotence: merging the same incoming record twice changes nothing (sync uses this to skip the PUT).

  `normalizeProgressRecord` drops invalid dates, negative or fractional counters and unknown results. `mergeFirstRecalls` keeps the earliest attempt per day, and on a tie the incorrect one. `mergeStudyActivity` drops ids outside `/^[a-z0-9-]{1,48}$/` and unknown types. `latestReviewSettings` picks the same winner in either argument order. `validReviewSettings` limits fixed to ≤365 and growing to ≤21, with days ≥ 1 and `updatedAt` > 0. In `mergeSamplingPreferences`, a disable wins at equal times and invalid input is ignored.

- **`scheduling.test.ts`.** In growing mode, successes give 2, 4, 7, 14, 21 days, capped by `days`; fixed mode repeats `days`. A hard answer means tomorrow, streak 0 and stage 0, and never moves an earlier `due` from the same day later. A second success on the same day does not advance. Consolidation, with the exam on 2026-12-11 (consolidation 12-10): day 12-09, streak 0 → 12-10; an established streak (≥2) is not capped; there is no cap on or after 12-10. Day rollover: a card reviewed today is due again on its `due` day; `tomorrowReviews` lists exactly tomorrow's cards. `isDue` is true when `reviewRequestedAt` > `syncReviewedAt`.
- **`queue.test.ts`.** `startPracticeSession` alternates due and new cards; due cards are ordered by date and spread round-robin over lecture and kind. Slide order puts lecture 0 last and sorts by `lecturePage` (`slideSourcePage`, `page`, `additionalSlideSources`). Shuffle mode keeps lectures grouped and makes exactly n−1 `random()` calls; slide mode makes none. Requested reviews come first, oldest request first, and keep the card in progress.
- **`session.test.ts`.** `changeDay` (rollover) sets the day and keeps only answered or current sessions. `skipUnavailable` steps over parked, removed and not-yet-due items, stops at feedback, and clears `selected`, `feedback`, `openPeekId` and `response` on each advance. `parkedQuestionWasUnparked` is true only in Parked mode with the current card unparked. `addRetry` inserts after 10–15 available cards, not at all with fewer than 10, and never with retries off or on a retry entry; turning retries off removes the pending retries.
- **`card.test.ts`.** `shuffleOptionOrder` is a permutation that keeps "All/None of the above" last in their order, using exactly (unpinned − 1) `random()` calls; this pins I1. `explanationForDisplay` renumbers "Option B", "Options A and C" and "A or B", leaves letters that are not displayed unchanged, and handles W23-24 and S25-1 [D14]. `studySampleNumber`:
  - `recallCorrect` 0, 1, 2, 3 → samples 1, 2, 3, 1;
  - sampling off → 0, and the exam toggle applies only to originals;
  - previewing, parked or history → 0;
  - `optionOrder` is reset only when the sample changes and one side is above 1.
- **`bank-validation.test.ts` (security and contract rows only).** `validateBank(b) === b`. Duplicate ids are rejected. Answer bounds and the free-response invariant (no options ⇒ lecture kind, `answer: null`, `selfAssess`). A `safeRelativePath` traversal table (`..`, `/x`, `a\b`, `c:`, `%2e%2e`, an empty segment). The `validateScenarioVariants` eligibility rules (excluding disputed [D14]). `withCompatibleEmbeddedFigures` adds `figureFallbacks: {}` (I4) [C8]. There are no per-field type rows.
- **`recall-trend.test.ts` (`core/progress.ts`).** The default view is "today" only when today is the only day with attempts. The today view samples at most 7 attempts evenly, including the first and last, with running accuracy. The activity scale is max(4, ⌈max/4⌉·4). A stored preference overrides the default. The selected day is kept while it still has attempts.
- **`import-cycles.test.ts`** (§4): no value-import cycle in `src/client`.

Not unit-tested, because e2e or server tests cover them: labels, comparators, storage, sync, DOM.

## 8. Risks and open questions (ranked)

1. **R1 `Math.random` order drift.** An extra or missing render, a shuffle in a new place, a changed `??=`, or a reordered startup changes option order and screenshots. _Mitigation:_ I1; `random` reaches only the three shuffle sites; the random-call-count unit tests; all 43 screenshots at every step.
2. **R2 Paths the suite does not exercise.** Two tabs are covered by `tests/e2e/tabs.spec.ts` (4 scenarios × desktop/mobile, green on the frozen baseline and the new build); 409 retry, 410, invalid `#pair` and the external-revision block by the step-0 `protocol.spec.ts`; day rollover by the step-4 unit tests. Still uncovered: focus/visibility/online refresh, swipe and the `R` key. _Mitigation:_ the mechanical port and the `verify-app` drive in step 7b.
3. **R3 Strict TS/lint changing semantics.** Examples: `no-unnecessary-condition` on `!navigator.locks` or `state.drafts ||= {}`; `||` vs `??` with 0 or "" (`syncReviewedAt || Date.parse(…)`, `aliases?.[s] || s`); F4's `entry.sampleNumber ?? next` must stay as it is. _Mitigation:_ §0 rule 2; review diffs behaviour, not style; a semantic edit needs a test or a finding.
4. **R4 Contract identities that break silently.** A validator that returns a copy; a load path without `withCompatibleEmbeddedFigures` (the revision changes, so every card's progress resets); records with a prototype; a new key order in the progress document; `null` vs `undefined` in `lastStoredText`; the C10 trap in `loadState` (step 6). _Mitigation:_ I2–I5, the pinned tests, the step-5 storage dump comparison, `tabs.spec.ts`.
5. **R5 The tour preview swaps `ctx.study`.** Caching it (I6) breaks parity in the tour and after `configureBank`. The tour spec covers preview steps 3–5; the rest relies on the I6 review rule.
6. **R6 Hook and callback timing.** A factory that calls a hook or callback synchronously reads `app` in its temporal dead zone. That throws at startup, so it is loud, but the §2 rule must hold for every new factory.
7. **R7 Mutation-check targets move with the code.** The script fails loudly when a `search` no longer matches. It is retargeted and run in steps 4, 6, 7b and 9.
8. **R8 The 350-line limit** pushes toward rewrites. Split along data and DOM halves instead (as with `core/progress` vs `progress/chart`), never by restructuring the logic.
9. **R9 `{{course.*}}` placeholders in `index.html`.** If Prettier or Vite treat them oddly, keep the literal text and add a content test that it equals `course.json`.

Resolved: C17 and C22 move to phase C; the two-tab characterization exists (`tests/e2e/tabs.spec.ts`); import cycles are checked by a unit test with no new dependency.

Open questions for David:

- **Q1 (decided: yes, phase C).** Course content still in code: the `explanationForDisplay` cases for W23-24 and S25-1 and the tour's sample question markup. Fold them into the bank text in phase C together with D14 (S25-1 is rewritten anyway)?
- **Q2 (decided: yes).** In phase C, drop `title`, `examDate`, `lectureNames` and `sourceFiles` from the fingerprinted bank so `course.json` is the only source (one revision bump with C4, C8 and D14)?
- **Q3 (decided: yes).** F1 (one shortcut map) and F4 (sample badge) stay out of the split and land after parity as deliberate changes with tests. Confirm?
