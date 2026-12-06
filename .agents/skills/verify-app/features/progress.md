# Progress dashboard and history

The Progress mode: metrics, a recall/activity chart, a card-status ring that filters the list, a per-lecture table, and a searchable history of seen cards that open read-only and can be queued for review.

## Sub-features

- **Metrics.** `#history-seen` (`3 / <cards in scope>`), `#history-accuracy` (`67%`, title `2 of 3 scored attempts correct`, `—` before any attempt), `#history-repeat` (cards with 2+ attempts), `#history-recalled` (recalled on 2+ days).
- **Chart views.** `[data-chart-view="today"|"week"|"activity"]` with `aria-pressed`. End state: `#recall-trend-title` `Accuracy today` / `Recall over the last 7 days` / `Study activity over the last 7 days`; `#recall-chart button` per attempt or day (`.recall-date`, `.recall-weekday`); `#recall-day-detail` text such as `Attempt 3 at 10:00 · 67% · 2/3 correct`, `1 Dec · 3 attempts across 3 cards · 3 new, 0 recall, 0 retry`, or `No study activity recorded yet.` when Activity is empty; the choice persists in localStorage `tum-entrepreneurship-chart-view-v1` and survives a reload.
- **Card status ring and legend.** `#status-legend [data-progress-status="new|learning|due|recalled|parked|ungraded"]` buttons with counts; clicking one sets `#history-status` to that status, clicking again returns to `seen`. `#status-seen-percent` shows the seen share.
- **By lecture.** `#history-lectures` table, one `#history-lecture-rows tr` per lecture in scope (Seen, Due, Accuracy).
- **History list.** `#history-list` rows `[data-history-question="<id>"]` (only seen cards are buttons) with `.history-stem`, `.history-status`, `.history-meta` (`Generated practice question · Incorrect`), `.history-attempts`. Controls: `#history-search`, `#history-status` (`Seen (3)`, `All cards (…)`, per status), `#history-sort` (`recent`, `most-attempts`, `fewest-attempts`, `accuracy`, `due`, `lecture`), `#history-wrong`. End state: `#history-count` `3 questions`, `1 question` or `No questions match these filters.`; empty profile: `Questions you work through will appear here.`
- **Open a seen card.** End state: `#question-view` with `#history-actions`, the original option order lettered A–D, `#feedback-title` as last result, `#schedule` `Next review on 2 December 2026.`, no Next/Park buttons.
- **Queue for review.** `#queue-history-question` → `Queued for review` (disabled), `#announcement` `Question added to Study.`, `#schedule` `Due now.`; `#history-back` returns with focus on `#history-title`, the row badge reads `Due now`. In Study `#daily-due` is `1`. The card follows the one on screen in mixed practice. While reviews are paused, the card waits unless it is already a same-session retry. A parked card queued this way is unparked.

## How to get to it (user POV)

Sidebar → Progress (chart icon). The Study filters stay visible and scope everything on the page.

## Driving it with Playwright

- Create history through the UI first: `openApp`, `setFilter(page, "origin", "generated")`, then `answer(page, outcome)` + `nextQuestion(page)` per card, then `switchMode(page, "history")` (the `studyThreeCards` helper in `progress.spec.ts` does correct, incorrect, correct).
- Selectors as listed above; chart: `page.locator('[data-chart-view="week"]')`, days `#recall-chart button`.
- Side effects: `localStorage.getItem(KEYS.chartView)`; queueing writes `reviewRequestedAt` into the record (`savedProgress`) and syncs a PUT.
- Spec reference: `progress.spec.ts` (empty activity copy, dashboard and chart views, legend, sort, wrong-before, search, open and queue).

## Gotchas

- The chart itself is a canvas; assert on `#recall-chart` buttons, `#recall-day-detail` and the titles, never on pixels outside snapshots.
- When today is the only day with attempts the chart opens on `Today`, otherwise on 7-day accuracy; a clicked view is stored and wins from then on.
- The 7-day window is relative to the fixed clock (25 Nov to 1 Dec); a drive with the real clock sees other dates.
- `#history-sort` is remembered per tab (sessionStorage view); the chart view is remembered per browser (localStorage).
- Unseen cards appear only under `All cards`/`New` and are not clickable.
