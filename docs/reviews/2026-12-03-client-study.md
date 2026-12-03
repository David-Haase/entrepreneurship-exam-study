# Gemini code-quality audit: client STUDY area (agent 2f4be5be), main.js at 5d7ffbd

Scope: 1095–2330 (scheduling, queues, sessions, sources, sampling, card/feedback/slide rendering, actions, empty view; tour 2081–2205 excluded), 2909–2998 render loop, 3024–3281 shortcuts/park/listeners, 3454–3469, 3642–3659.

## Verdict

Not a sound base if ported statement for statement. Domain rules (spaced repetition, interleaving, retry insertion, scenario rotation) are compact and worth keeping, but fused with DOM scraping, render-time state mutation and ~15 module globals. A verbatim split freezes the worst flaws: rendering mutates state and calls Math.random, controls read UI state back from the DOM, binary `options.length === 0` checks block new question types and redesigns.

## Findings

- CRITICAL hidden state / DOM-as-state: render() (2909–2933) calls changeDay(); renderStudyView() builds/skips sessions; renderQuestion() mutates entry.sampleNumber (1768) and lazily shuffles entry.optionOrder (1556, 1764); render() then persists via storeState() (2932). referencedSlide() (1649–1655) scrapes <a href> written by addCitation() (1847) → hidden call-order dependency for canPeek (1872), unknown-choice (3165), renderSlidePreview (1684). keydown (3231–3259) reads unknown-key.textContent/.hidden and calls .click(). setSlidePreviewPreference (1732), setStudyShortcuts (3027, 3037) read DOM .hidden/.textContent. render() (2912–2928) swaps global state and historyQuestionId for tour previews and still calls storeState(); studySampleNumber (1755) and refreshProgressDisplay (3645) branch on tour.open. renderHistory (2824) passes a fake {history:true} session to renderQuestion → session.history checks in 5 places (1553, 1577, 1908, 1913, 1948).
- HIGH oversized functions: renderQuestion 1822–1917 (96 lines, ~40 DOM writes: sampling, shuffling, citations, stats, figures, drafts, shortcut attrs, peek state machine, actions, feedback, slide preview); addCitation 1477–1537 (path resolution, course fallbacks, YouTube regex, DOM); renderStudyView 2935–2998 (routing, session repair, visibility, focus); nextQuestion clears #recall-response (1431).
- HIGH blockers: isFreeResponse (1108, options.length===0) branched in 9 places → new question types touch every action/renderer/draft/shortcut. explanationForDisplay (1928–1935) hardcodes ids "W23-24", "S25-1"; slidePreviewAsset (1661–1666) assumes slides/<deck>.pdf#page=n; studySampleNumber (1760) hardcodes %3 instead of variant count; helpKey (1875, 3243) breaks above 5 options (F1). renderSlidePreview (1700–1704) reparents #slide-preview; ~45 fixed ids toggled .hidden.
- HIGH render model: four divergent DOM paths: render(), refreshProgressDisplay() (3642–3659, skips renderQuestion, can drift), preference setters (1624, 1728, 3024), direct #announcement writes (2073, 3069, 3464). One new control touches index.html, dom, renderQuestion, clearFeedback, setStudyShortcuts, refreshProgressDisplay.
- MEDIUM duplication/errors: 7 handlers repeat refreshBeforeAction→currentSession→entry→questionById→sampleQuestion (2056, 2229, 2261, 2281, 3061, 3160, 3200). Study (3210–3260) and Tour (3547–3573) duplicate shortcut parsing (F1); renderTourSample duplicates sample badge (2095 vs 1826). sourcePath() (411–415) throws inside addCitation during render with no catch; openSlideViewer NaN aspect masked by ||4/3 (1671); refreshBeforeAction (1408) silently swallows clicks when blockedByExternalRevision (F6); entry.sampleNumber ?? nextSample sticks at 0 (F4).
- LOW naming: three names for written items (isFreeResponse, recall-response, selfAssess); unknown-choice renders "Practice with slide"; sampleNumber off-by-two (1773); mode "history" is the Progress tab.

## Target design (state → pure view-model → dumb DOM)

- core/types.ts: derive discriminated QuestionFormat {kind:"mcq";options;answer:number|null} | {kind:"free-response";selfAssess} at bank load (fingerprint unchanged). CardContext = {mode:"practice"|"parked";session;entry} | {mode:"history";record} instead of fake sessions. sampleIndex: number|null.
- core/scheduling.ts, core/queue.ts: pure scheduleReview(record,outcome,plan), recordAttempt(record,attempt,clock), buildPracticeSession(study,bank,random), prepareActiveCard(study,bank,prefs,random) — the ONLY place sampleIndex and optionOrder are materialized (never in render).
- core/sources.ts: resolveCitations(question,bank,course,adaptedExam): CitationModel; primarySlide(); slidePreviewAsset(). No DOM scraping.
- core/study-actions.ts: discriminated StudyAction (answer|peek-slide|hide-slide|reveal-response|self-rate|review-again|park-toggle|next|queue-tomorrow|update-draft) + pure reduceStudyAction(study,bank,prefs,action,env): {changed,sync,announce?,focus?}. Removes 7x guard boilerplate.
- core/study-vm.ts, core/shortcuts.ts: selectStudyViewModel(study,bank,prefs,ui): {screen:"card";card:CardViewModel}|{screen:"empty";...}; CardViewModel has precomputed labels, choices, citations, slidePreview {visible, placement, asset}, controls/key hints, feedback, stats. resolveStudyShortcut(key,vm,enabled) shared with Tour.
- state/study-controller.ts owns ctx.study writes: dispatch(action) → refreshBeforeAction once → reduceStudyAction → prepareActiveCard when advancing → storeState → render(vm, focus) → queue sync. Tour preview passes a cloned StudyState to the selector, never mutates ctx.study or stores.
- ui/study/: card-view.ts renderCard(dom,vm), sources-view.ts, feedback-view.ts, slide-view.ts, study-events.ts mountStudyEvents(dom,dispatch,getVm) (clicks, drafts, keydown via resolveStudyShortcut, swipe). Framework seam = StudyViewModel + dispatch(StudyAction).

## Constraints

- ESLint src/client: max-lines-per-function 50 (70 for mount* factories, skip blanks/comments), complexity 10, max-statements 25, max-params 4, max-depth 3; ban synthetic .click() in ui/.
- TS: switch-exhaustiveness-check, no-non-null-assertion, readonly view models, exhaustive switches on QuestionFormat and StudyAction.
- Unit tests (core only, mutation-checked): scheduling (growing/fixed, same-day idempotence, consolidation cap, tomorrowReviews), queue (diversify, seeded shuffle, updateSavedStudyOrder, prioritizeRequestedReviews, addRetry bounds), study-actions (every transition + F4), sources (primarySlide precedence, unsafe paths), shortcuts (4/5/6 options, disabled).

## Behaviour-change schedule

- Parity-safe during split: extract core/sources, core/study-actions, core/study-vm and dumb ui/study renderers; keep lazy prepareActiveCard right before render (preserves Math.random order I1); map sampleIndex↔sampleNumber in progress-store.
- Changes Math.random order (re-baseline deliberately): eager shuffle at session build; removing the tour preview's fresh-session shuffle (2919). Keep lazy optionOrder unless re-baselining.
- Changes stored data (phase C): persist sampleIndex, drop C12–C17 session/feedback fields.
- Changes DOM/focus/UX: F1 shortcut fixes, F4, F6 stale-tab banner, CSS order instead of reparenting #slide-preview, no storeState during tour preview.
