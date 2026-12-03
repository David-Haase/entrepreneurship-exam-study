import {
  KEYS,
  advanceUntil,
  answer,
  choice,
  currentCard,
  expect,
  expectExplanation,
  expectSnapshot,
  nextQuestion,
  openApp,
  reloadApp,
  requireValue,
  setFilter,
  studyData,
  switchMode,
  test
} from "./fixtures.ts";

test("a fresh study session starts with a new card and empty counters", async ({ page }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);

  await expect(page.locator('[data-mode="practice"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#question-status")).toHaveText("New");
  await expect(page.locator("#card-stats")).toBeHidden();
  await expect(page.locator("#questions-done")).toHaveText(`0/${String(total)}`);
  await expect(page.locator("#daily-due")).toHaveText("0");
  await expect(page.locator("#daily-recalled")).toHaveText("0");
  await expect(page.locator("#daily-plan-detail")).toHaveText(
    `0 of ${String(total)} questions done (correct, known, or parked). No scored recall attempts yet.`
  );
  await expect(page.locator("#question-meta-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#question-meta")).toBeHidden();
  await currentCard(page);
  await expectSnapshot(page, "study-first-card.png");
});

test("multiple-choice answers show feedback, sources and update the counters", async ({ page }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  await setFilter(page, "origin", "generated");

  const first = await currentCard(page);
  const choices = page.locator("#choices button[data-answer]");
  await expect(choices).toHaveCount(first.options.length);
  await expect(choices.locator(".choice-letter")).toHaveText(first.options.map((_, index) => String(index + 1)));
  const order = await choices.evaluateAll(buttons =>
    buttons.map(button => Number((button as HTMLElement).dataset.answer))
  );
  expect([...order].sort()).toEqual(first.options.map((_, index) => index));
  await expect(page.locator("#question-status")).toHaveText("New");

  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(page.locator("#feedback-title")).toHaveClass(/(^|\s)correct(\s|$)/);
  await expect(page.locator("#feedback-answers .choice-status")).toHaveText(["Your correct answer"]);
  await expectExplanation(page, first, order);
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "1/1 correct (100%)", "Review 3 Dec"]);
  await expect(page.locator("#question-status")).toBeHidden();
  await expect(page.locator("#review-again")).toBeVisible();
  await expect(page.locator("#next-question")).toHaveText("Next question");
  await expect(page.locator("#questions-done")).toHaveText(`1/${String(total)}`);
  await expect(page.locator("#daily-plan-detail")).toHaveText(
    `1 of ${String(total)} questions done (correct, known, or parked). 1 of 1 recall attempts correct (100%).`
  );

  const toggle = page.locator("#question-meta-toggle");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveText("Hide sources");
  await expect(page.locator("#question-meta")).toBeVisible();
  await expect(page.locator("#lecture-source a")).toHaveAttribute("href", /^slides\/L\d+\.pdf#page=\d+$/);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), KEYS.sources)).toBe("true");
  await expectSnapshot(page, "study-correct-feedback.png");

  await nextQuestion(page);
  await expect(page.locator("#question-status")).toHaveText("New");
  const second = await answer(page, "incorrect");
  expect(second.id).not.toBe(first.id);
  await expect(page.locator("#feedback-title")).toHaveText("Incorrect");
  await expect(page.locator("#feedback-title")).toHaveClass(/(^|\s)incorrect(\s|$)/);
  await expect(page.locator("#feedback-answers .choice-row")).toHaveCount(2);
  await expect(page.locator("#feedback-answers .choice-incorrect .choice-status")).toHaveText("Your answer");
  await expect(page.locator("#feedback-answers .choice-correct .choice-status")).toHaveText("Correct answer");
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "0/1 correct (0%)", "Review 2 Dec"]);
  await expect(page.locator("#review-again")).toBeHidden();
  await expect(page.locator("#questions-done")).toHaveText(`1/${String(total)}`);
  await expect(page.locator("#daily-due")).toHaveText("0");
  await expect(page.locator("#daily-plan-detail")).toHaveText(
    `1 of ${String(total)} questions done (correct, known, or parked). 1 of 2 recall attempts correct (50%).`
  );
  await expectSnapshot(page, "study-incorrect-feedback.png");
});

test("reviewing a correct answer again announces that it returns later in this session", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const first = await answer(page, "correct");
  const announcement = page.locator("#announcement");
  await expect(announcement).toHaveAttribute("role", "status");

  await page.locator("#review-again").click();
  await expect(announcement).toHaveText("Review again later in this session.");
  expect((await currentCard(page)).id).not.toBe(first.id);
});

test("self-assessed lecture questions reveal the expected response and record the rating", async ({ page }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  await setFilter(page, "lecture", "3");
  await setFilter(page, "origin", "lecture");

  const card = await advanceUntil(
    page,
    ({ options, question }) =>
      !options.length && question.selfAssess === true && !question.ungraded && !question.disputed
  );
  await expect(page.locator("#recall-box")).toBeVisible();
  await expect(page.locator("#choices")).toBeHidden();
  await expect(page.locator("#reveal-response")).toHaveText("Reveal expected response");
  const done = Number(
    requireValue(await page.locator("#questions-done").textContent(), "completed-question counter").split("/")[0]
  );

  await page.locator("#recall-response").fill("Use prior knowledge and my network");
  await page.locator("#reveal-response").click();
  await expect(page.locator("#feedback-title")).toHaveText("Compare your response");
  await expect(page.locator("#written-answer-text")).toHaveText("Use prior knowledge and my network");
  await expect(page.locator("#explanation-label")).toHaveText("Expected response");
  await expect(page.locator("#explanation")).toHaveText(card.explanation);
  await expect(page.locator("#schedule")).toHaveText(
    "Compare your response with the expected response, then choose how soon to review it."
  );
  await expect(page.locator("#self-rating button")).toHaveText(["Need more review", "I knew it"]);
  await expect(page.locator("#next-question")).toBeHidden();
  await expect(page.locator("#park-question")).toBeHidden();
  await expectSnapshot(page, "study-self-assessment.png");

  await page.locator('[data-self-rating="easy"]').click();
  await expect(page.locator("#feedback")).toBeHidden();
  await expect(page.locator("#question-title")).not.toHaveText(card.stem);
  await expect(page.locator("#questions-done")).toHaveText(`${String(done + 1)}/${String(total)}`);

  await switchMode(page, "history");
  await expect(page.locator(`[data-history-question="${card.id}"] .history-meta`).first()).toHaveText(
    "Lecture question · Self-assessed"
  );
});

test("number keys answer, Enter and Space continue, and shortcuts can be switched off", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const title = page.locator("#question-title");
  await title.focus(); // Keys typed into the filter select would change the filter instead.

  const first = await currentCard(page);
  const answerIndex = requireValue(first.answer, "first card answer");
  const position = requireValue(await choice(page, answerIndex).getAttribute("data-position"), "first answer position");
  await expect(choice(page, answerIndex)).toHaveAttribute("aria-keyshortcuts", position);
  await expect(page.locator("#unknown-choice")).toHaveAttribute("aria-keyshortcuts", "5");
  await page.keyboard.press(position);
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(page.locator("#next-question")).toHaveAttribute("aria-keyshortcuts", "Enter Space");
  await page.keyboard.press("Enter");
  await expect(page.locator("#feedback")).toBeHidden();

  const second = await currentCard(page);
  expect(second.id).not.toBe(first.id);
  const wrong = second.options.findIndex((_, index) => index !== second.answer);
  await page.keyboard.press(
    requireValue(await choice(page, wrong).getAttribute("data-position"), "incorrect answer position")
  );
  await expect(page.locator("#feedback-title")).toHaveText("Incorrect");
  await page.keyboard.press("Space");
  await expect(page.locator("#feedback")).toBeHidden();
  const third = await currentCard(page);

  await switchMode(page, "settings");
  await expect(page.locator("#settings-shortcuts")).toBeChecked();
  await page.locator("#settings-shortcuts").uncheck();
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.shortcuts)).toBe("false");
  await switchMode(page, "practice");
  const shortcutAttributes = () =>
    page
      .locator("#choices button[data-answer], #unknown-choice, #next-question")
      .evaluateAll(buttons => buttons.filter(button => button.hasAttribute("aria-keyshortcuts")).length);
  expect(await shortcutAttributes()).toBe(0);
  await title.focus();
  await page.keyboard.press("1");
  await expect(page.locator("#feedback")).toBeHidden();
  expect((await currentCard(page)).id).toBe(third.id);

  await reloadApp(page);
  expect(await shortcutAttributes()).toBe(0);
  await switchMode(page, "settings");
  await expect(page.locator("#settings-shortcuts")).not.toBeChecked();
});
