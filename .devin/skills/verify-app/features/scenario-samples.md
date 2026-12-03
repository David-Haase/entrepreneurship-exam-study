# Scenario samples

127 cards of the default bank have two extra wordings (served as `/variants_patch.json`). In Study an eligible card starts as Sample 1/3 with its original wording and moves to the next sample after each correct answer; two Settings switches control the rotation and sync with the resume link.

## Sub-features

- **Sample badge and rotation.** `#sample-status` `Sample 1/3`; the sample shown is `recallCorrect % 3 + 1`, so a correct answer unlocks the next wording and missed or slide-assisted attempts keep the same one. End state on the return visit: `currentCard(page)` matches `{ id, sample: 2, stem: variants[id][0].stem }`, `#sample-status` `Sample 2/3`, `#question-status` `Review`; after answering, the record has `recallAttempts: 2, recallCorrect: 2`.
- **Exam questions.** For original exam cards `#exam-wording` reads `Original wording` on sample 1 and `Modified` (attribute `data-modified`) on samples 2–3, the badge reads `Practice sample n/3`, `#origin` reads `Adapted from <paper> · Q<n>`, and the exam source row is labelled `Original exam page`.
- **Rotate question samples** (`#sample-questions`) and **Include past-exam questions** (`#sample-exam-questions`, disabled while rotation is off). End state: localStorage `<progress key>/scenario-samples` `{ sampling: { enabled }, examSamples: { enabled } }`; a PUT to `/api/progress`; the server record `@study/scenario-samples` has signature `study-scenario-samples/v1`; with rotation off `#sample-status` is hidden and the stem is the canonical one.

## How to get to it (user POV)

Study a card that has samples (lecture 1 generated cards include several, e.g. G1-15). Answer it correctly; when it comes back it shows the next wording. Switches: Settings → Study preferences → "Rotate question samples" / "Include past-exam questions" (shown only when samples are loaded).

## Driving it with Playwright

- Find a sampled card: `const { variants } = await studyData()`, `setFilter(page, "lecture", "1")`, `setFilter(page, "origin", "generated")`, `advanceUntil(page, card => card.id in variants)`.
- Bring it back without waiting days: answer it, `switchMode(page, "history")`, click `[data-history-question="<id>"]`, `#queue-history-question`, back to practice, `nextQuestion(page)`.
- Switches: `switchMode(page, "settings")`, `#sample-questions` `.uncheck()`; wait for the PUT with `page.waitForRequest(call => isProgressCall(call.url()) && call.method() === "PUT")`.
- Side effects: `savedProgress(page, "/scenario-samples")`; `serverProgress(request, await deviceKey(page)).records["@study/scenario-samples"]`.
- Spec reference: `variants.spec.ts` (rotation after a correct answer; switching rotation off and on).

## Gotchas

- Samples exist only for the default bank, only when `/variants_patch.json` loads and the served bank revision equals the bootstrap revision; a custom bank hides `#sample-settings`.
- Only Study rotates: Parked, Progress and the views behind an open tour show the canonical wording.
- Turning rotation off and on again leaves the current card in its original wording without its badge until the next card (known bug, `docs/findings.md` item 5).
- A sample's answer index refers to the sample's own options; use `currentCard` and `answer`, which resolve the displayed sample.
