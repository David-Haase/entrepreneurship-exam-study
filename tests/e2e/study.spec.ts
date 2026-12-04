import {
  KEYS,
  advanceUntil,
  answer,
  choice,
  currentCard,
  displayedOrder,
  expect,
  expectChoiceRowGeometry,
  expectExplanation,
  expectNoHorizontalOverflow,
  localStorageKeys,
  modeButton,
  nextQuestion,
  openApp,
  progressKey,
  reloadApp,
  requireValue,
  savedProgress,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

async function expectFreshSession(page: Page, total: number) {
  await expect(modeButton(page, "practice")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#question-status")).toHaveText("New");
  await expect(page.locator("#card-stats")).toBeHidden();
  await expect(page.locator("#questions-done")).toHaveText(`0/${String(total)}`);
  await expect(page.locator("#daily-due")).toHaveText("0");
  await expect(page.locator("#daily-recalled")).toHaveText("0");
  await expect(page.locator("#daily-plan-detail")).toHaveText(
    `0 of ${String(total)} questions done (correct, known, or parked). No scored recall attempts yet.`
  );
  await expect(page.getByRole("button", { name: "Show sources" })).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#question-meta")).toBeHidden();
  await expectNoHorizontalOverflow(page);
  await expectChoiceRowGeometry(page, { vertical: 9.92, horizontal: 12.8 });
}

async function expectIncorrectFeedback(page: Page, firstId: string) {
  await nextQuestion(page);
  const secondOrder = await displayedOrder(page);
  const second = await answer(page, "incorrect");
  expect(second.id).not.toBe(firstId);
  await expect(page.locator("#feedback-title")).toHaveText("Incorrect");
  await expect(page.locator("#feedback-answers .choice-row")).toHaveCount(2);
  await expect(page.locator("#feedback-answers .choice-incorrect .choice-status")).toHaveText("Your answer");
  await expect(page.locator("#feedback-answers .choice-correct .choice-status")).toHaveText("Correct answer");
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "0/1 correct (0%)", "Review 2 Dec"]);
  await expect(page.getByRole("button", { name: "Review again" })).toBeHidden();
  return secondOrder[0];
}

async function studyCorrectAndIncorrect(page: Page, total: number) {
  await setFilter(page, "origin", "generated");
  const first = await currentCard(page);
  const choices = page.locator("#choices button[data-answer]");
  await expect(choices).toHaveCount(first.options.length);
  await expect(choices.locator(".choice-letter")).toHaveText(first.options.map((_, index) => String(index + 1)));
  const firstOrder = await displayedOrder(page);
  expect([...firstOrder].sort()).toEqual(first.options.map((_, index) => index));

  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(page.locator("#feedback-answers .choice-status")).toHaveText(["Your correct answer"]);
  await expectExplanation(page, first, firstOrder);
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "1/1 correct (100%)", "Review 3 Dec"]);
  await expect(page.getByRole("button", { name: "Review again" })).toBeVisible();
  await expect(page.locator("#questions-done")).toHaveText(`1/${String(total)}`);

  await page.getByRole("button", { name: "Show sources" }).click();
  await expect(page.getByRole("button", { name: "Hide sources" })).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#lecture-source a")).toHaveAttribute("href", /^slides\/L\d+\.pdf#page=\d+$/);
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), KEYS.sources)).toBe("true");

  const secondFirstPos = await expectIncorrectFeedback(page, first.id);
  return { first, firstPositions: [firstOrder[0], secondFirstPos] };
}

async function expectReloadPreservesQueueAndStorage(page: Page, firstId: string) {
  const parked = await currentCard(page);
  await page.getByRole("button", { name: "Park for later" }).click();
  await expect(page.locator("#parked-count")).toHaveText("1");
  const upcoming = await currentCard(page);
  const order = await displayedOrder(page);
  await expect
    .poll(async () => (await savedProgress(page))?.records)
    .toMatchObject({
      [firstId]: { lastResult: "correct", firstSeen: "2026-12-01", due: "2026-12-03" },
      [parked.id]: { parked: true }
    });

  await reloadApp(page);
  expect((await currentCard(page)).id).toBe(upcoming.id);
  expect(await displayedOrder(page)).toEqual(order);
  await expect(page.getByLabel("Question origin", { exact: true })).toHaveValue("generated");
  await expect(page.locator("#parked-count")).toHaveText("1");
  const keys = await localStorageKeys(page);
  expect(keys.every(key => key.startsWith("tum-entrepreneurship-"))).toBe(true);
  expect(keys).toEqual(expect.arrayContaining([KEYS.device, KEYS.tour, await progressKey(page)]));
}

async function expectOptionShufflePlacesSecondOptionFirst(page: Page, seenFirstPositions: (number | undefined)[]) {
  if (seenFirstPositions.includes(1)) return;
  for (let step = 0; step < 16; step += 1) {
    const order = await displayedOrder(page);
    if (order[0] === 1) return;
    await answer(page, "correct");
    await nextQuestion(page);
  }
  throw new Error("Expected option shuffling to place bank option index 1 in the first position");
}

test("fresh session, multiple-choice feedback, geometry, shuffle, review-again, and reload persistence", async ({
  page
}) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  await expectFreshSession(page, total);

  const { first, firstPositions } = await studyCorrectAndIncorrect(page, total);
  await nextQuestion(page);
  firstPositions.push((await displayedOrder(page))[0]);
  const third = await answer(page, "correct");
  await expect(page.locator("#announcement")).toHaveAttribute("role", "status");
  await page.getByRole("button", { name: "Review again" }).click();
  await expect(page.locator("#announcement")).toHaveText("Review again later in this session.");
  expect((await currentCard(page)).id).not.toBe(third.id);

  await expectOptionShufflePlacesSecondOptionFirst(page, firstPositions);
  await expectReloadPreservesQueueAndStorage(page, first.id);
});

test("self-assessed lecture questions reveal the expected response and record the rating", async ({ page }) => {
  const total = (await studyData()).bank.questions.length;
  await openApp(page);
  await setFilter(page, "lecture", "3");
  await setFilter(page, "origin", "lecture");

  const card = await advanceUntil(
    page,
    ({ options, question }) => !options.length && question.selfAssess === true && !question.ungraded
  );
  await expect(page.locator("#recall-box")).toBeVisible();
  await expect(page.locator("#choices")).toBeHidden();
  const done = Number(
    requireValue(await page.locator("#questions-done").textContent(), "completed counter").split("/")[0]
  );

  await page
    .getByLabel("Think of your response, then reveal the expected response.")
    .fill("Use prior knowledge and my network");
  await page.getByRole("button", { name: "Reveal expected response" }).click();
  await expect(page.locator("#feedback-title")).toHaveText("Compare your response");
  await expect(page.locator("#written-answer-text")).toHaveText("Use prior knowledge and my network");
  await expect(page.locator("#explanation-label")).toHaveText("Expected response");
  await expect(page.locator("#explanation")).toHaveText(card.explanation);
  await expect(page.locator("#self-rating button")).toHaveText(["Need more review", "I knew it"]);
  await expect(page.getByRole("button", { name: "Next question" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Park for later" })).toBeHidden();

  await page.getByRole("button", { name: "I knew it" }).click();
  await expect(page.locator("#feedback")).toBeHidden();
  await expect(page.locator("#question-title")).not.toHaveText(card.stem);
  await expect(page.locator("#questions-done")).toHaveText(`${String(done + 1)}/${String(total)}`);

  await switchMode(page, "history");
  await expect(page.locator(`[data-history-question="${card.id}"] .history-meta`).first()).toHaveText(
    "Lecture question · Self-assessed"
  );
});

const countShortcutAttributes = (page: Page) =>
  page
    .locator("#choices button[data-answer], #unknown-choice, #next-question")
    .evaluateAll(buttons => buttons.filter(button => button.hasAttribute("aria-keyshortcuts")).length);

async function pressChoiceByOutcome(page: Page, outcome: "correct" | "incorrect") {
  const card = await currentCard(page);
  const index =
    outcome === "correct"
      ? requireValue(card.answer, "card answer")
      : card.options.findIndex((_, option) => option !== card.answer);
  const position = requireValue(await choice(page, index).getAttribute("data-position"), "option position");
  await expect(choice(page, index)).toHaveAttribute("aria-keyshortcuts", position);
  await page.keyboard.press(position);
  return card;
}

async function expectShortcutsDisabledPersists(page: Page, blockedId: string) {
  await switchMode(page, "settings");
  const toggle = page.getByLabel("Enable study keyboard shortcuts");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.shortcuts)).toBe("false");

  await switchMode(page, "practice");
  expect(await countShortcutAttributes(page)).toBe(0);
  await page.locator("#question-title").focus();
  await page.keyboard.press("1");
  await expect(page.locator("#feedback")).toBeHidden();
  expect((await currentCard(page)).id).toBe(blockedId);

  await reloadApp(page);
  expect(await countShortcutAttributes(page)).toBe(0);
  await switchMode(page, "settings");
  await expect(toggle).not.toBeChecked();
}

test("unified keyboard shortcuts answer, handle uppercase R, advance, and respect shortcuts off", async ({ page }) => {
  await openApp(page);
  await setFilter(page, "origin", "generated");
  await page.locator("#question-title").focus();

  await expect(page.locator("#unknown-choice")).toHaveAttribute("aria-keyshortcuts", "5");
  const first = await pressChoiceByOutcome(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await page.keyboard.press("Shift+R");
  await expect(page.locator("#announcement")).toHaveText("Review again later in this session.");

  const second = await pressChoiceByOutcome(page, "correct");
  expect(second.id).not.toBe(first.id);
  await expect(page.getByRole("button", { name: "Next question" })).toHaveAttribute("aria-keyshortcuts", "Enter Space");
  await page.keyboard.press("Enter");
  await expect(page.locator("#feedback")).toBeHidden();

  await pressChoiceByOutcome(page, "incorrect");
  await expect(page.locator("#feedback-title")).toHaveText("Incorrect");
  await page.keyboard.press("Space");
  await expect(page.locator("#feedback")).toBeHidden();
  await expectShortcutsDisabledPersists(page, (await currentCard(page)).id);
});
