# Settings

The Settings mode: the review schedule (synced), study preferences (remembered per browser or per tab), and entry points for samples, devices, data and the quick tour.

## Sub-features

- **Review schedule.** `#review-settings` form: `#review-mode` (`growing` = "Increase the interval", `fixed`), `#review-days` (max 21 when growing, 365 when fixed), `#same-session-retries`, submit button `Save review schedule`. `#review-intervals` previews `2 → 4 → 7 → 14 → 21 days` or `Repeat every 5 days after a successful review.`; `#review-days-label` switches to `Repeat every (days)`. End state after saving: `#review-settings-status` `Review schedule saved.`, localStorage progress `reviewSettings` `{ mode, days, retry, updatedAt }`, a PUT carrying top-level `reviewSettings`; after a reload the form shows the saved values and the next correct answer is due per the new rule (`Review 6 Dec` for fixed 5 days).
- **Question sources.** `#settings-show-sources` (mirrors `#question-meta-toggle` on the card). End state: localStorage `tum-entrepreneurship-show-sources-v1` `"true"`/`"false"`, `#question-meta` visible on every card, `#question-meta-toggle` reads `Hide sources`, survives reload.
- **Source preview after answering.** `#settings-slide-preview`: `auto` (Desktop only), `true` (all screen sizes), `false` (off). End state: localStorage `tum-entrepreneurship-slide-preview-v1` `"true"`/`"false"`, removed for `auto`; `body` has class `slide-preview-enabled` when the preview is on for this screen. Behaviour of the preview itself: [slides.md](slides.md).
- **Keyboard shortcuts.** `#settings-shortcuts`. End state: localStorage `tum-entrepreneurship-study-shortcuts-v1` `"false"`, no `aria-keyshortcuts` on study or tour buttons, keys do nothing, survives reload.
- **New question order.** `#question-order`: `slide` (Slide order, default) or `shuffle` (Shuffle within lectures). End state: unseen cards later in the queue are reordered randomly inside each lecture (lectures stay in order); remembered in localStorage `tum-entrepreneurship-question-order-v1` across reloads and synced across tabs.
- **Pause scheduled reviews.** `#settings-pause-reviews` mirrors the Pause or Resume button beside Due now. While paused, Study serves new cards and same-session retries. Due now still shows the waiting reviews. The setting is remembered across reloads and tabs in this browser.
- **Scenario sample switches** `#sample-questions`, `#sample-exam-questions`: see [scenario-samples.md](scenario-samples.md). **Progress and devices** panel `#progress-tools`: see [sync.md](sync.md) and [data.md](data.md). **Question bank** card: see [data.md](data.md). `#open-tour`: see [quick-tour.md](quick-tour.md).

## How to get to it (user POV)

Sidebar → Settings (sliders icon); focus lands on `#settings-title`. The header "Devices" link opens Settings with the Progress and devices panel expanded.

## Driving it with Playwright

- `switchMode(page, "settings")`; `page.locator("#review-mode").selectOption("fixed")`, `#review-days` `.fill("5")`, `#same-session-retries` `.uncheck()`, `page.getByRole("button", { name: "Save review schedule" }).click()`.
- Preferences: `#settings-show-sources` `.check()`, `#settings-slide-preview` `.selectOption("true")`, `#settings-shortcuts` `.uncheck()`, `#question-order` `.selectOption("shuffle")`.
- Review pause: answer a question and advance the test clock to its due date. Use the Study button and Settings checkbox in separate tabs. Verify the count, the next card and the same due date after resuming. See `review-pause.spec.ts`.
- Side effects: `expect.poll(async () => (await savedProgress(page))?.reviewSettings).toMatchObject({ mode: "fixed", days: 5, retry: false })`; `page.evaluate(key => localStorage.getItem(key), KEYS.sources)` (also `KEYS.slidePreview`, `KEYS.shortcuts`, `KEYS.questionOrder`); `reloadApp(page)` to prove persistence.
- Spec reference: `settings-data.spec.ts` (review schedule, persistent question order, sources and slide preview); `study.spec.ts` and `tour.spec.ts` (shortcuts off); `slides-variants.spec.ts` and `navigation-parked.spec.ts` (preview preference per viewport).

## Gotchas

- The review form keeps unsaved edits while you stay in Settings and drops them when you leave the mode; existing due dates keep their schedule.
- The `auto` slide preview depends on the viewport (`min-width: 64rem`): on in the desktop project, off in the mobile project.
