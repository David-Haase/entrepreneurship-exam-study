# Settings

The Settings mode: the review schedule (synced), study preferences (remembered per browser or per tab), and entry points for samples, devices, data and the quick tour.

## Sub-features

- **Review schedule.** `#review-settings` form: `#review-mode` (`growing` = "Increase the interval", `fixed`), `#review-days` (max 21 when growing, 365 when fixed), `#same-session-retries`, submit button `Save review schedule`. `#review-intervals` previews `2 → 4 → 7 → 14 → 21 days` or `Repeat every 5 days after a successful review.`; `#review-days-label` switches to `Repeat every (days)`. End state after saving: `#review-settings-status` `Review schedule saved.`, localStorage progress `reviewSettings` `{ mode, days, retry, updatedAt }`, a PUT carrying the `@study/review-settings` record; after a reload the form shows the saved values and the next correct answer is due per the new rule (`Review 6 Dec` for fixed 5 days).
- **Question sources.** `#settings-show-sources` (mirrors `#question-meta-toggle` on the card). End state: localStorage `tum-entrepreneurship-show-sources-v1` `"true"`/`"false"`, `#question-meta` visible on every card, `#question-meta-toggle` reads `Hide sources`, survives reload.
- **Slide preview after answering.** `#settings-slide-preview`: `auto` (Desktop only), `true` (all screen sizes), `false` (off). End state: localStorage `tum-entrepreneurship-slide-preview-v1` `"true"`/`"false"`, removed for `auto`; `body` has class `slide-preview-enabled` when the preview is on for this screen. Behaviour of the preview itself: [slides.md](slides.md).
- **Keyboard shortcuts.** `#settings-shortcuts`. End state: localStorage `tum-entrepreneurship-study-shortcuts-v1` `"false"`, no `aria-keyshortcuts` on study buttons, number keys do nothing, survives reload.
- **New question order.** `#question-order`: `slide` (Slide order, default) or `shuffle` (Shuffle within lectures). End state: unseen cards later in the queue are reordered randomly inside each lecture (lectures stay in order); the tab's sessionStorage view holds `questionOrder: "shuffle"`.
- **Scenario sample switches** `#sample-questions`, `#sample-exam-questions`: see [scenario-samples.md](scenario-samples.md). **Progress and devices** panel `#progress-tools`: see [sync.md](sync.md) and [data.md](data.md). **Question bank** card: see [data.md](data.md). `#open-tour`: see [quick-tour.md](quick-tour.md).

## How to get to it (user POV)

Sidebar → Settings (sliders icon); focus lands on `#settings-title`. The header "Devices" link opens Settings with the Progress and devices panel expanded.

## Driving it with Playwright

- `switchMode(page, "settings")`; `page.locator("#review-mode").selectOption("fixed")`, `#review-days` `.fill("5")`, `#same-session-retries` `.uncheck()`, `page.getByRole("button", { name: "Save review schedule" }).click()`.
- Preferences: `#settings-show-sources` `.check()`, `#settings-slide-preview` `.selectOption("true")`, `#settings-shortcuts` `.uncheck()`, `#question-order` `.selectOption("shuffle")`.
- Side effects: `expect.poll(async () => (await savedProgress(page))?.reviewSettings).toMatchObject({ mode: "fixed", days: 5, retry: false })`; `page.evaluate(key => localStorage.getItem(key), KEYS.sources)` (also `KEYS.slidePreview`, `KEYS.shortcuts`); `reloadApp(page)` to prove persistence.
- Spec reference: `settings.spec.ts` (review schedule; sources and slide preview); `study.spec.ts` (shortcuts off); `slides.spec.ts` (preview preference per viewport).

## Gotchas

- No spec drives `#question-order`; prove it by comparing the lecture/slide sequence of new cards (`#lecture-label`) before and after switching, with the seeded `Math.random`.
- The question order is remembered per tab only (sessionStorage): a new tab or another device starts at Slide order. Known; D13 changes it to be remembered like the other settings.
- The review form keeps unsaved edits while you stay in Settings and drops them when you leave the mode; existing due dates keep their schedule.
- The `auto` slide preview depends on the viewport (`min-width: 64rem`): on in the desktop project, off in the mobile project.
- With shortcuts off the quick tour still reacts to 1–5 and R (known bug, `docs/findings.md` item 4).
