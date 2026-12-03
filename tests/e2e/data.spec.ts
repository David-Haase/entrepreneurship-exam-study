import {
  KEYS,
  answer,
  chooseFile,
  choice,
  encodeStorageId,
  expect,
  expectSnapshot,
  localStorageKeys,
  nextQuestion,
  openApp,
  openDevices,
  openInNewBrowser,
  reloadApp,
  reloadedBy,
  requireValue,
  setFilter,
  studyData,
  switchMode,
  test,
  downloadJSON
} from "./fixtures.ts";

const customBank = {
  schemaVersion: 1,
  id: "e2e-custom-bank",
  title: "E2E custom bank",
  lectureNames: { "1": "Introduction" },
  questions: [
    {
      id: "E2E-1",
      lecture: 1,
      kind: "generated",
      stem: "Which Business Model Canvas block describes how a business earns money?",
      options: ["Customer Segments", "Revenue Streams", "Channels", "Key Resources"],
      answer: 1,
      explanation: "Revenue Streams describe the money earned from each customer segment.",
      concept: "Revenue streams",
      page: null,
      slideTitle: "Business Model Canvas"
    },
    {
      id: "E2E-2",
      lecture: 1,
      kind: "generated",
      stem: "Which block lists the most important assets a business needs?",
      options: ["Key Resources", "Key Partners", "Cost Structure", "Value Propositions"],
      answer: 0,
      explanation: "Key Resources are the assets required to deliver the value proposition.",
      concept: "Key resources",
      page: null,
      slideTitle: "Business Model Canvas"
    }
  ]
};

test("progress and the question bank download as JSON, and progress imports into another browser", async ({
  page,
  browser
}) => {
  const { bank } = await studyData();
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const card = await answer(page, "correct");

  await openDevices(page);
  const progress = await downloadJSON(page, page.locator("#export-progress"));
  expect(progress.download.suggestedFilename()).toBe("study-progress.json");
  expect(progress.json).toMatchObject({ schemaVersion: 1, bank: bank.id });
  const records = progress.json.records as Record<string, { signature: string; record: Record<string, unknown> }>;
  expect(Object.keys(records)).toEqual([card.id]);
  expect(requireValue(records[card.id], `progress record for ${card.id}`).record).toMatchObject({
    lastResult: "correct",
    recallAttempts: 1,
    recallCorrect: 1
  });
  await expect(page.locator("#progress-status")).toHaveText("Progress file downloaded.");

  const questions = await downloadJSON(page, page.locator("#download-bank"));
  expect(questions.download.suggestedFilename()).toBe("questions.json");
  expect(questions.json).toMatchObject({ schemaVersion: 1, id: bank.id, title: bank.title, revision: bank.revision });
  expect(questions.json.questions).toHaveLength(bank.questions.length);

  const other = await openInNewBrowser(browser);
  try {
    const fresh = other.page;
    await expect(fresh.locator("#questions-done")).toHaveText(`0/${String(bank.questions.length)}`);
    await openDevices(fresh);
    await chooseFile(fresh, fresh.locator("#import-progress"), progress.download);
    await expect(fresh.locator("#progress-status")).toHaveText("Merged progress for 1 question.");
    await expect(fresh.locator("#questions-done")).toHaveText(`1/${String(bank.questions.length)}`);
    await chooseFile(fresh, fresh.locator("#import-progress"), {
      name: "other.json",
      json: { schemaVersion: 1, bank: "other", records: {} }
    });
    await expect(fresh.locator("#progress-status")).toHaveText("Choose a progress file for the current question bank.");
  } finally {
    await other.context.close();
  }
});

test("an imported custom bank replaces the default bank until it is restored", async ({ page }) => {
  const { bank } = await studyData();
  const customKey = `${KEYS.customBankPrefix}${encodeStorageId(bank.id)}`;
  await openApp(page);
  await switchMode(page, "settings");
  await chooseFile(page, page.locator("#import-bank"), { name: "custom-bank.json", json: customBank });

  await expect(page.locator("#bank-status")).toHaveText("E2E custom bank · 2 questions · imported bank.");
  await expect(page.locator("#bank-title")).toHaveText("E2E custom bank");
  await expect(page.locator("#exam-date-caption")).toHaveText("Lecture and exam practice");
  await expect(page.locator("#restore-bank")).toBeEnabled();
  await expect(page.locator("#sample-settings")).toBeHidden();
  expect(await localStorageKeys(page)).toContain(customKey);

  await switchMode(page, "practice");
  await expect(page.locator("#questions-done")).toHaveText("0/2");
  await expect(page.locator("#lecture-filter option")).toHaveText(["All lectures", "Lecture 1: Introduction"]);
  const firstQuestion = requireValue(customBank.questions[0], "first custom question");
  const secondQuestion = requireValue(customBank.questions[1], "second custom question");
  await expect(page.locator("#question-title")).toHaveText(firstQuestion.stem);
  await expect(page.locator("#lecture-label")).toHaveText("Lecture 1");
  await expect(page.locator("#origin")).toHaveText("Generated practice question");
  await expect(page.locator("#unknown-label")).toHaveText("I don’t know");
  await expectSnapshot(page, "custom-bank-question.png");

  // "I don't know" reveals the answer and schedules the card for tomorrow.
  await page.locator("#unknown-choice").click();
  await expect(page.locator("#feedback-title")).toHaveText("Answer revealed");
  await expect(page.locator("#feedback-answers .choice-status")).toHaveText(["Correct answer"]);
  await expect(page.locator("#slide-preview")).toBeHidden();
  await nextQuestion(page);
  await expect(page.locator("#question-title")).toHaveText(secondQuestion.stem);
  await choice(page, secondQuestion.answer).click();
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(page.locator("#questions-done")).toHaveText("1/2");

  // With every card seen, Study offers tomorrow's review early.
  await nextQuestion(page);
  await expect(page.locator("#empty-view")).toBeVisible();
  await expect(page.locator("#empty-title")).toHaveText("Caught up for now");
  await expect(page.locator("#empty-message")).toHaveText("Next review on 2 December 2026.");
  await expect(page.locator("#empty-action")).toHaveText("Review tomorrow’s card");
  await page.locator("#empty-action").click();
  await expect(page.locator("#announcement")).toHaveText("Tomorrow’s review is ready.");
  await expect(page.locator("#question-title")).toHaveText(firstQuestion.stem);
  await expect(page.locator("#question-status")).toHaveText("Review");

  await reloadApp(page);
  await expect(page.locator("#bank-title")).toHaveText("E2E custom bank");
  await expect(page.locator("#questions-done")).toHaveText("1/2");

  await switchMode(page, "settings");
  await reloadedBy(page, () => page.locator("#restore-bank").click());
  await expect(page.locator("#bank-title")).toHaveText(bank.title);
  await expect(page.locator("#bank-status")).toHaveText(
    `${bank.title} · ${String(bank.questions.length)} questions · default bank.`
  );
  await expect(page.locator("#restore-bank")).toBeDisabled();
  expect(await localStorageKeys(page)).not.toContain(customKey);
});
