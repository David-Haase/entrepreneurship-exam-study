# Gemini code-quality audit: client OTHER SCREENS + STARTUP (agent f177b137), main.js at 5d7ffbd

Scope: 2081–3834 plus shared layout/devices 1031–1216, 1605–1742.

## Verdict

Not a sound base to port statement for statement. Works because it is one closure over ~40 globals and 197 fixed DOM ids. A verbatim port bakes in global state-swapping hacks, DOM-as-state, 85–120-line mixed renderers, 95+ unowned listeners, hardcoded course content and JS-hardcoded colours: every new screen, second course or redesign touches 5+ files. Refactor the worst seams during the split, keep parity where invariants require, schedule behaviour changes explicitly.

## Findings

- CRITICAL hidden state: ~26 module-level lets here (2083–2093 tour, 2377–2381 chart, 3148, 3261, 3821, plus 67–116). render() (2909–2933) previews the tour by mutating global state and historyQuestionId in place. DOM-as-state: renderHistoryList (2718–2722) and parkedSelection (2835–2836) read filter inputs from the DOM while sorts live in state; status-legend (3314–3321) mutates <select>; sidebar-toggle (3102), question-meta-toggle (3098), tour-peek/answerTourQuestion (2188, 2196, 3528), empty-action (3456), refreshProgressDisplay (3644) branch on DOM hidden/aria-expanded. modeButtons (3367–3380) manually resets historyQuestionId, reviewFormDirty, #review-settings-status, parked sessions.
- CRITICAL blockers: a new screen edits 5 hardcoded mode switches (renderStudyView 2935–2998, renderRail 1611–1612, modeButtons 3367–3380, closeQuickTour 2181–2184, refreshProgressDisplay 3644). Second course: answerTourQuestion (2192–2201) and index.html 637–650 hardcode answer 2 and "Revenue Streams"; renderTourSample/tour-next-sample (2099, 3512) hardcode 3 samples; "Historical material" (2844), "Lecture N" (2788), tum-entrepreneurship-* keys (61–63, 71, 88–93). Redesign: hex colours in JS (45–49, 2352–2359, 2442–2492); no mount/unmount lifecycle; 197 flat id lookups.
- HIGH function size: renderRecallTrend 2527–2647 (121: aggregation, downsampling, scale, DOM, legend, redraw); renderHistoryList 2716–2800 (85: DOM filter reads, counting, sorting, ring, list DOM); drawRecallChart 2426–2499 (74: DPR, geometry, colours, canvas); initializeBank 3738–3809 (72: storage, 2 fetches, validation, error DOM, resume sync, render, first-run tour; unawaited at 3834; re-entered unguarded from storage at 3705); window storage handler 3676–3728 (53, 6 subsystems; returns early on key===null 3702–3719, skipping pref/progress sync).
- HIGH event wiring: 84 addEventListener (~95 listeners) in one flat 640-line block (3097–3736) plus an undisposed ResizeObserver (3343). Handlers mutate state, globals and localStorage directly with inconsistent stale-tab guards (refreshBeforeAction vs syncStudyStateFromStorage vs none: parked-sort/history-sort 3284, 3309).
- MEDIUM duplication: preference storage + storage-event sync 5x (3080–3121, 3677–3692, 3811–3832, F2); stats loops updateStudyProgress (1186–1216) vs progressStats (2392–2406); JSON import bank-file (3475–3496) vs progress-file (3609–3641); clipboard fallback 2x (1069–1089, 3581–3590); list rows and sort fallbacks (2759–2793 vs 2867–2884); keydown guards (3210–3221 vs 3547–3557); monotonic Math.max(Date.now(), prev+1) 6x (3068, 3358, 3361, 3430, 3447, 3462); pluralization 8x; renderRail+updateStudyProgress in 3 branches.
- MEDIUM errors: 20 catch blocks here, 16 silent (1039, 1046, 1739, 2166, 3084, 3093, 3106, 3118, 3500, 3755, 3771, 3804, 3813–3830). variants_patch.json failure invisible (3755, 3771); initializeBank() has no rejection handler; confirm-reset leaves old keys (F7).
- LOW naming: mode "history" renders Progress; chartPointLabel reads global activeChartView; magic numbers.

## Target design

- core/progress.ts: computeStudyTotals, computeProgressStats, selectHistory(study,cards,filter), selectParked(study,questions,filter), computeStatusRing(counts), formatReviewInterval(settings,intervals).
- core/chart.ts: buildRecallTrend(cards,records,{day,pref,days}): RecallTrend; layoutChart(trend,selectedKey,box): ChartLayout (bars, segments, points, selectedX, yScale, pointLabel). No DOM/canvas.
- state/preferences.ts: one typed Preferences store (sidebar, sources, slidePreview, shortcuts, chartView, later questionOrder D13), one safe storage adapter, onStorageChange(key,newValue) dispatcher.
- state/bootstrap.ts: loadInitialBank(deps): Promise<BankLoadResult> with single-flight guard; connectDevice(url,storage): ConnectResult.
- ui/screen.ts: Screen { root; showFilters?; mount(signal: AbortSignal); render(view: RenderView, focus?); leave?() } and registry Record<Mode, Screen>; render.ts never hardcodes per-screen flags. RenderView { study; preview; bank } immutable; tour preview = derived snapshot, never mutates ctx.
- ui/progress/{screen.ts, chart-canvas.ts} (drawChart(ctx, layout, theme); CSS custom properties read once per draw; ResizeObserver disconnected on signal abort), ui/parked.ts, ui/settings.ts, ui/devices.ts, ui/tour.ts, ui/layout.ts, ui/io.ts (downloadJson, bindJsonFileImport, copyWithFallback).
- ui/bootstrap.ts startApp(app, screens): mount layout + global listeners (online, focus, visibilitychange, hashchange, storage router) + screens in preserved order; apply Preferences; connectDevice; await initializeBank in try/catch with visible fallback and single-flight; initial render; first-run tour guarded against invalidResumeLink (F7). Every addEventListener gets { signal }.

## Constraints

- ESLint: max-lines-per-function 50 (skip blanks/comments), complexity 12, max-statements 25, max-params 4, max-depth 3, no-empty with allowEmptyCatch:false (explicit safeStorage helper instead of catch {}), consistent-type-assertions never outside ui/dom.ts and validators.
- TS: add exactOptionalPropertyTypes, noPropertyAccessFromIndexSignature; exhaustive Record<Mode, Screen>; discriminated ChartView/HistoryFilter.
- Unit tests (core only): buildRecallTrend (7-day window, downsampling 1/2/7/20 attempts, activity totals/scale rounding), layoutChart (gap splitting, single point, empty, stacking), selectHistory/selectParked (counts, multi-term search, sort tie-breakers), computeStatusRing, formatReviewInterval.

## Behaviour schedule

- Math.random: tour preview keeps a fresh empty sessions:{} during parity (I1c); do not reorder openQuickTour answer shuffle vs showTourStep(0) preview until re-baselined.
- DOM: hex → CSS custom properties keeps pixels if tokens match; tour sample count from variants and neutral empty copy (C22) are phase C.
- Focus: unified Screen.leave() focus targets and F7 are post-parity with targeted e2e updates.
- Stored data: questionOrder into Preferences (D13/F2) and course-scoped keys are post-parity / second-course milestone; history/parked filters stay ephemeral in screen closures.
