# Navigation and layout

The frame around every view: the four modes, the Study filters with their active count, the daily counters, the collapsible filter panel on narrow screens, the collapsible sidebar on wide screens, and the bank load error.

## Sub-features

- **Modes.** `[data-mode="practice"|"parked"|"history"|"settings"]` (Study, Parked, Progress, Settings) with `aria-pressed`; one of `#question-view`/`#empty-view`, `#parked-view`, `#history-view`, `#settings-view` is visible. Parked focuses `#parked-title`, Settings `#settings-title`. End state: the mode survives a reload in the same tab.
- **Filters.** `#lecture-filter` (`all` plus one option per lecture, e.g. `Lecture 1: Introduction`), `#origin-filter` (`all`, `original`, `generated`, `lecture`), `#paper-filter` (`all`, `W22` … `S25`, labelled `Summer 2024 (S24)`). Visible in Study and Progress. End state: `#filter-summary` `Filters (2 active)`; the card matches (`#lecture-label` `Lecture 2 · Slide n`, `#origin` `Original exam question · Summer 2024 · Q…`); no match shows `#empty-title` `No questions match` and `#empty-message` `Choose another lecture, origin or exam paper.`; filters survive a reload in the same tab.
- **Daily counters.** `#daily-plan` (`#questions-done`, `#daily-due`, `#daily-recalled`) in Study only; `#daily-plan-details` "Study progress" with `#daily-plan-detail`.
- **Mobile filter panel.** Below `47rem` the `details#filter-panel` starts closed; `#filter-summary` opens it. End state: `open` property true and `#lecture-filter` visible.
- **Sidebar.** `#sidebar-toggle` on wide screens. End state when collapsed: `aria-expanded="false"`, `aria-label="Expand sidebar"`, `#study-layout` has `data-sidebar-collapsed`, `#sidebar-controls` hidden, `preferences.sidebarCollapsed.value` is `true` and follows the resume link.
- **Bank load error.** When `/questions.json` fails: `#empty-title` `Question bank could not load`, `#empty-message` `Check your connection and reload to continue studying.`, `#copy-resume` hidden and no `/api/progress` call.
- **Header.** `#bank-title`, `#exam-date-caption` `Exam 11 December 2026`, `#progress-link` "Devices" (Settings with Progress and devices open), `#copy-resume` (see [sync.md](sync.md)); skip link to `#quiz`.

## How to get to it (user POV)

The sidebar holds the mode buttons, counters and filters; on phones tap "Filters" to open the filter panel. The sidebar toggle is the panel icon above the modes.

## Driving it with Playwright

- `switchMode(page, mode)` clicks the mode and waits for `aria-pressed="true"`.
- `setFilter(page, "lecture" | "origin" | "paper", value)` opens the narrow-screen panel first when needed.
- Layout per viewport: run with `--project=mobile` (narrow, touch, `@mobile` tests) or `--project=desktop`.
- Bank failure: `page.route("**/questions.json", route => route.abort())` before `page.goto("/")` (the only mock the suite uses for the network).
- Side effects: `savedPreference(page, "sidebarCollapsed")`; mode and filters live in the tab's sessionStorage view.
- Spec reference: `navigation-parked.spec.ts` (modes, filters and empty state, mobile panel and touch swipe, sidebar, bank load error).

## Gotchas

- The sidebar toggle does not exist on narrow screens; desktop-only tests run in the `desktop` project and narrow-screen tests use the `@mobile` tag in `mobile`.
- Mode and filters are remembered per tab (sessionStorage): a new browser context starts in Study with all filters at `all`.
- The filter panel is hidden in Parked and Settings, so `setFilter` works only from Study or Progress.
- Each filter combination keeps its own queue (session `practice/<lecture>/<origin>/<paper>`): switching back returns to that queue's position, not to a fresh card.
- The bank failure route is a test-only network break: a proof of normal behaviour must not use it.
