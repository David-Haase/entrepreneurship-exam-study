# Quick tour

A six-step modal walkthrough (`#quick-tour`) that opens once on the first visit and can be reopened from Settings. Steps 3 to 6 preview the real Settings, Progress, Parked and device views behind the dialog without touching the learner's queue.

## Sub-features

- **First-run opening.** End state: the dialog is open after the first load and localStorage `tum-entrepreneurship-quick-tour-v2` is `"seen"` immediately; after Done and a reload it stays closed.
- **Step 1, sample question** (`1 of 6`, "Try a sample question"): four shuffled answers `[data-tour-answer]` numbered 1–4 and `#tour-peek` ("Practice with slide") on 5. End state after a wrong pick: `#tour-score` names Revenue Streams, the right button has `choice-correct`, the picked one `choice-incorrect`, all answers disabled.
- **Step 2, review options** ("Choose what comes back"): `#tour-review` and `#tour-park` set `#tour-review-note`; `#tour-expand-slide` opens `#slide-viewer` on `slides/L4.pdf#page=11` / `slide-previews/L4-11.webp`.
- **Step 3, samples** ("See how samples rotate"): `#settings-view` visible behind, `#sample-settings` highlighted (`data-tour-highlight`), `#tour-sample-status` `Sample 1/3`, `#tour-next-sample` cycles W23-27's three wordings.
- **Steps 4–6**: `#history-view` with `#history-title` highlighted; `#parked-view`; `#progress-tools` open with `#tour-devices` text.
- **Navigation.** `#tour-next` (label names the next step, `Done` last), `#tour-back`, `#tour-skip`, Escape. End state after Done: dialog closed, Study visible with `[data-mode="practice"]` pressed, `#progress-tools` closed, focus on `#question-title`; reopened from Settings, focus returns to `#open-tour` and Settings stays selected.
- **Keys inside the tour.** When study shortcuts are enabled: 1–4 answer and 5 peeks on step 1, `r`/`R` reviews on step 2, `f`/`F` expands, Enter/Space advance. When shortcuts are off in Settings, `aria-keyshortcuts` are removed and tour keys do nothing (Escape still closes the dialog).

## How to get to it (user POV)

Opens by itself on a first visit. Later: Settings → "Progress and devices" (or the header "Devices") → "Quick tour".

## Driving it with Playwright

- First run: `test.use({ tourSeen: false })` in a `test.describe` block, then `openApp(page)`; reopen: `openDevices(page)` then `page.locator("#open-tour").click()`.
- Selectors: `#quick-tour`, `#tour-counter`, `#tour-title`, `#tour-next`, `#tour-back`, `#tour-skip`, `tour.getByRole("button", { name: "Revenue Streams", exact: true })`, `#tour-score`, `#tour-review`, `#tour-park`, `#tour-review-note`, `#tour-expand-slide`, `#tour-sample-status`, `#tour-sample-stem`, `#tour-next-sample`, `#tour-devices`.
- Side effects: `localStorage.getItem(KEYS.tour)`; the study queue and mode are unchanged after closing (compare `currentCard` before and after).
- Spec reference: `tour.spec.ts` (first run through all steps; reopen, keyboard answer, Escape, shortcuts off).

## Gotchas

- Every drive's `test` marks the tour seen before the page loads; without `tourSeen: false` the first-run path never happens. `agent-browser` sessions see the tour on first open.
- The answer order is shuffled with `Math.random`; find answers by name, never by position.
- Step 3 exists only when scenario samples are loaded (default bank); with a custom bank the tour has 5 steps.
- An invalid `#pair` resume link suppresses the first-run tour so Devices stays visible on load.
