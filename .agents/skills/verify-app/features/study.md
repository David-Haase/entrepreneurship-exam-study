# Study

The Study mode queue: one card at a time, multiple choice or written response, with feedback, spaced review, "Review again", parking and keyboard shortcuts.

## Sub-features

- **Multiple choice.** Options are shuffled per card (an "All/None of the above" option stays last) and numbered by position. A click or the number key answers. End state: `#feedback-title` reads `Correct` or `Incorrect` (class `correct`/`incorrect`); `#feedback-answers .choice-status` shows `Your correct answer`, or `Your answer` plus `Correct answer`; `#card-stats span` reads `1 practice`, `1/1 correct (100%)`, `Review 3 Dec` (incorrect: `0/1 correct (0%)`, `Review 2 Dec`); the localStorage record has `lastResult`, `recallAttempts`, `recallCorrect`, `firstSeen: "2026-12-01"`, `due`; a PUT to `/api/progress` carries the record and `serverProgress` returns it.
- **I don't know.** Shown as `#unknown-choice` when the card has no referenced slide or transcript (with a slide it becomes "Practice with slide", and with a transcript "Practice with transcript", see [slides.md](slides.md)). End state: `Answer revealed`, only the correct option listed, card due tomorrow.
- **Self-assessed written response** (44 lecture questions, no options). Type in `#recall-response`, reveal, then rate. End state: `#feedback-title` `Compare your response`, `#written-answer-text` echoes the text, `#explanation-label` `Expected response`; `I knew it` records `self-assessed` and moves on, `Need more review` records `needs-review` and queues a retry. Unrated self-study items show `Self-study question` and record no score.
- **Counters.** `#questions-done` (`n/513`: correct, known or parked), `#daily-due`, `#daily-recalled`, `#daily-plan-detail` sentence. `#question-status` badge: `New`, `Review`, `Retry`, `Assisted`.
- **Review again** after a correct, unassisted answer (`#review-again`, key `r`). End state: `#announcement` reads `Review again later in this session.` when 10 or more cards follow, else `Review again tomorrow.`; the next card shows; the record becomes `needs-review`, due tomorrow.
- **Missed-card retry.** A wrong answer re-inserts the card 10–15 available cards later when the queue has room. Its badge reads `Retry`. Pausing reviews can bring an already queued retry forward. Settings can turn same-session retries off.
- **Park for later** (`#park-question`). End state: `#announcement` `Question parked.`, `#parked-count` increments, the next card shows, `#questions-done` increments, record `parked: true`. See [parked.md](parked.md) for the list.
- **Continue.** `#next-question` (`Next question`), Enter or Space, or a left swipe of at least 72 px on `#feedback` (touch).
- **Shortcuts.** Number keys answer by position (`data-position`, `aria-keyshortcuts`); `5` (or `6` on the one 5-option question) is the help key; Enter/Space continue; `r`/`R` review again; `f`/`F` expand slide. Settings can switch them off (see [settings.md](settings.md)). End state when off: no `aria-keyshortcuts` on choices, keys do nothing.
- **Caught up.** When nothing is due or new: `#empty-title` `Caught up for now`, `#empty-message` `Next review on …`, `#empty-action` (`Review tomorrow’s card`, or `Review tomorrow’s cards (n)`) pulls tomorrow's reviews forward (`#announcement` `Tomorrow’s review is ready.`).

## How to get to it (user POV)

Open the site; Study is the default mode (`[data-mode="practice"]`). The first card shows immediately. Narrow the queue with the filters (see [navigation.md](navigation.md)); `Generated questions` gives multiple-choice cards without exam wording, `Lecture questions` in lecture 3 contains self-assessed cards.

## Driving it with Playwright

- Open: `openApp(page)` (waits for the first sync and `Progress synced.`), then `setFilter(page, "origin", "generated")`.
- Identify and answer: `currentCard(page)` maps the screen to the bank card; `answer(page, "correct" | "incorrect")`; `choice(page, index)` is `#choices button[data-answer="<bank index>"]`; `nextQuestion(page)`; `advanceUntil(page, card => …)` walks the queue to a card with a property.
- Feedback: `#feedback`, `#feedback-title`, `#feedback-answers .choice-row`, `#explanation` (compare with `expectExplanation(page, card)`), `#schedule`, `#card-stats span`.
- Written response: `#recall-box`, `#recall-response`, `#reveal-response`, `[data-self-rating="easy"|"hard"]`, `#self-rating button`.
- Keys: focus `#question-title` first (`await page.locator("#question-title").focus()`), then `page.keyboard.press(position)`.
- Side effects: `savedProgress(page)` → `.records[card.id]`; `page.waitForRequest(call => isProgressCall(call.url()) && call.method() === "PUT")` → `expectProgressRequest(put, await deviceKey(page), "PUT")`; `serverProgress(request, key)`.
- Spec references: `study.spec.ts` (all sub-features above), `navigation-parked.spec.ts` (park, mobile swipe), `settings-data.spec.ts` (I don't know, caught up), `sync.spec.ts` (PUT and server record).

## Gotchas

- In the default bank, `I don't know` appears only on the 48 multiple-choice cards without a slide or transcript; 44 of them are lecture `0` (`#lecture-filter` value `0`, Historical exam material). Every other card offers "Practice with slide" or "Practice with transcript" in its place.
- Keys typed while a select, input or textarea has focus go to that control; focus `#question-title` before pressing keys.
- `R` and `F` both work in lower- and upper-case (including Shift and Caps Lock).
- The help key is `5`, or `6` when the card has 5 options; read `#unknown-key` instead of assuming.
- `#explanation` renumbers "Option B" references to the shuffled positions; compare with `expectExplanation` (pass `order` from `displayedOrder(page)` before answering).
- "Review again later in this session" needs 10 or more available cards after the current one; with a tight filter the app says `tomorrow` instead.
- A card answered today is not due again today (`lastReviewed`), so re-driving the same profile shows the next card, not the same one.
- One ungraded question records no score; all other scored questions (including S25-1, S25-16 and S25-19) score normally.
