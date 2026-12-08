import type { APIRequestContext } from "@playwright/test";
import {
  KEYS,
  answer,
  chooseFile,
  choice,
  deviceKey,
  downloadJSON,
  encodeStorageId,
  expect,
  isProgressCall,
  localStorageKeys,
  modeButton,
  nextQuestion,
  openApp,
  openDevices,
  openInNewBrowser,
  reloadApp,
  reloadedBy,
  requireValue,
  savedProgress,
  serverProgress,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

const customBank = {
  schemaVersion: 1,
  id: "e2e-custom-bank",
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

async function saveFixedReviewSchedule(page: Page) {
  await switchMode(page, "settings");
  const mode = page.getByLabel("After a correct answer");
  const days = page.getByRole("spinbutton", { name: /^(Maximum interval|Repeat every) \(days\)$/ });
  const retries = page.getByLabel("Retry missed questions in the same session");
  await expect(mode).toHaveValue("growing");
  await expect(days).toHaveValue("21");
  await expect(page.locator("#review-intervals")).toHaveText("2 → 4 → 7 → 14 → 21 days");

  await mode.selectOption("fixed");
  await expect(page.locator("#review-days-label")).toHaveText("Repeat every (days)");
  await days.fill("5");
  await retries.uncheck();
  const upload = page.waitForRequest(call => isProgressCall(call.url()) && call.method() === "PUT");
  await page.getByRole("button", { name: "Save review schedule" }).click();
  await expect(page.locator("#review-settings-status")).toHaveText("Review schedule saved.");
  await upload;
}

async function expectQuestionOrderSyncsAcrossTabs(page: Page) {
  const order = page.getByLabel("New question order");
  const second = await page.context().newPage();
  try {
    await openApp(second);
    await switchMode(second, "settings");
    await expect(second.getByLabel("New question order")).toHaveValue("shuffle");
    await second.getByLabel("New question order").selectOption("slide");
    await expect(order).toHaveValue("slide");
    await order.selectOption("shuffle");
    await expect(second.getByLabel("New question order")).toHaveValue("shuffle");
  } finally {
    await second.close();
  }
}

async function expectPreferencesSyncAndPersist(page: Page) {
  const order = page.getByLabel("New question order");
  const sources = page.getByLabel("Expand question sources");
  const preview = page.getByLabel("Source preview after answering");
  await order.selectOption("shuffle");
  await sources.check();
  await preview.selectOption("false");
  await expect(page.locator("body")).not.toHaveClass(/slide-preview-enabled/);
  await preview.selectOption("true");
  await expect(page.locator("body")).toHaveClass(/slide-preview-enabled/);
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.questionOrder)).toBe("shuffle");

  await expectQuestionOrderSyncsAcrossTabs(page);

  await reloadApp(page);
  await expect(order).toHaveValue("shuffle");
  await expect(sources).toBeChecked();
  await expect(preview).toHaveValue("true");
  await preview.selectOption("auto");
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.slidePreview)).toBeNull();
}

test("review schedule, persistent question order, sources and slide preview preferences survive reload and tabs", async ({
  page,
  request
}) => {
  await openApp(page);
  await saveFixedReviewSchedule(page);
  await expect
    .poll(async () => (await savedProgress(page))?.reviewSettings)
    .toMatchObject({ mode: "fixed", days: 5, retry: false });
  const remote = await serverProgress(request, await deviceKey(page));
  expect(remote.reviewSettings).toMatchObject({ mode: "fixed", days: 5, retry: false });
  expect(Object.keys(remote.records)).not.toContain("@study/review-settings");

  await expectPreferencesSyncAndPersist(page);
  await expect(modeButton(page, "settings")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("After a correct answer")).toHaveValue("fixed");
  await expect(page.locator("#review-days")).toHaveValue("5");
  await expect(page.getByLabel("Retry missed questions in the same session")).not.toBeChecked();

  await switchMode(page, "practice");
  await expect(page.locator("#question-meta")).toBeVisible();
  await setFilter(page, "origin", "generated");
  await answer(page, "correct");
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "1/1 correct (100%)", "Review 6 Dec"]);
});

async function expectImportedInOtherBrowser(
  browser: Parameters<typeof openInNewBrowser>[0],
  file: Parameters<typeof chooseFile>[2],
  total: number
) {
  const other = await openInNewBrowser(browser);
  try {
    await openDevices(other.page);
    await chooseFile(other.page, other.page.getByRole("button", { name: "Import progress" }), file);
    await expect(other.page.locator("#progress-status")).toHaveText("Merged progress for 1 question.");
    await expect(other.page.locator("#questions-done")).toHaveText(`1/${String(total)}`);
    await expect(other.page.getByLabel("After a correct answer")).toHaveValue("fixed");
    await chooseFile(other.page, other.page.getByRole("button", { name: "Import progress" }), {
      name: "other.json",
      json: { schemaVersion: 1, bank: "other", records: {} }
    });
    await expect(other.page.locator("#progress-status")).toHaveText(
      "Choose a progress file for the current question bank."
    );
  } finally {
    await other.context.close();
  }
}

test("v7 progress JSON and strict questions.json export and import into another browser", async ({ page, browser }) => {
  const { bank, defaultQuestionCount } = await studyData();
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const card = await answer(page, "correct");
  await saveFixedReviewSchedule(page);

  await openDevices(page);
  const progress = await downloadJSON(page, page.getByRole("button", { name: "Download progress" }));
  expect(progress.download.suggestedFilename()).toBe("study-progress.json");
  expect(progress.json).toMatchObject({
    schemaVersion: 1,
    bank: bank.id,
    reviewSettings: { mode: "fixed", days: 5, retry: false }
  });
  const records = progress.json.records as Record<string, { signature: string; record: Record<string, unknown> }>;
  expect(Object.keys(records)).toEqual([card.id]);
  await expect(page.locator("#progress-status")).toHaveText("Progress file downloaded.");

  const questions = await downloadJSON(page, page.getByRole("button", { name: "Download questions.json" }));
  expect(questions.download.suggestedFilename()).toBe("questions.json");
  expect(Object.keys(questions.json).sort()).toEqual(["id", "questions", "revision", "schemaVersion"]);
  expect(questions.json.questions).toHaveLength(bank.questions.length);

  await expectImportedInOtherBrowser(browser, progress.download, defaultQuestionCount);
});

const latestExamsToggle = (page: Page) => page.getByRole("checkbox", { name: "Include the two latest exams" });
const latestPapers = (page: Page) => page.locator('#paper-filter input[value="W25"], #paper-filter input[value="S26"]');

async function setLatestExams(page: Page, include: boolean) {
  await switchMode(page, "settings");
  await expect(latestExamsToggle(page)).toBeChecked({ checked: !include });
  await latestExamsToggle(page).setChecked(include);
}

async function saveLatestExamAnswer(page: Page, request: APIRequestContext): Promise<string> {
  await setFilter(page, "paper", "W25");
  const card = await answer(page);
  expect(card.question.paper).toBe("W25");
  const key = await deviceKey(page);
  await expect
    .poll(async () => (await serverProgress(request, key)).records[card.id]?.record)
    .toMatchObject({
      lastResult: "correct"
    });
  return card.id;
}

test("latest exams are opt-in and hiding them preserves answers across reloads", async ({ page, request }) => {
  const { bank, course, defaultQuestionCount } = await studyData();
  const withLatest = bank.questions.filter(question => !course.historicalLectures?.includes(question.lecture)).length;
  const total = page.locator("#questions-done");
  await openApp(page);
  await expect(total).toHaveText(`0/${String(defaultQuestionCount)}`);
  await expect(latestPapers(page)).toHaveCount(0);

  await setLatestExams(page, true);
  await switchMode(page, "practice");
  await expect(total).toHaveText(`0/${String(withLatest)}`);
  await expect(latestPapers(page)).toHaveCount(2);
  const questionId = await saveLatestExamAnswer(page, request);

  await setLatestExams(page, false);
  await reloadApp(page);
  await expect(latestExamsToggle(page)).not.toBeChecked();
  await switchMode(page, "practice");
  await expect(total).toHaveText(`0/${String(defaultQuestionCount)}`);
  await expect(latestPapers(page)).toHaveCount(0);
  expect((await savedProgress(page))?.records?.[questionId]).toMatchObject({ lastResult: "correct" });

  await setLatestExams(page, true);
  await reloadApp(page);
  await expect(latestExamsToggle(page)).toBeChecked();
  await switchMode(page, "history");
  await expect(page.locator(`[data-history-question="${questionId}"]`)).toBeVisible();
});

async function studyCustomBankAndCatchUp(page: Page) {
  await switchMode(page, "practice");
  const firstQuestion = requireValue(customBank.questions[0], "first custom question");
  const secondQuestion = requireValue(customBank.questions[1], "second custom question");
  await expect(page.locator("#question-title")).toHaveText(firstQuestion.stem);
  await expect(page.locator("#unknown-label")).toHaveText("I don’t know");
  await page.getByRole("button", { name: "I don’t know", exact: true }).click();
  await expect(page.locator("#feedback-title")).toHaveText("Answer revealed");
  await nextQuestion(page);
  await choice(page, secondQuestion.answer).click();
  await expect(page.locator("#questions-done")).toHaveText("1/2");

  await nextQuestion(page);
  await expect(page.locator("#empty-title")).toHaveText("Caught up for now");
  await page.getByRole("button", { name: "Review tomorrow’s card" }).click();
  await expect(page.locator("#announcement")).toHaveText("Tomorrow’s review is ready.");
  await expect(page.locator("#question-title")).toHaveText(firstQuestion.stem);
}

test("strict custom bank rejects legacy fields, imports valid banks, and restores the default", async ({ page }) => {
  const { bank, course } = await studyData();
  const customKey = `${KEYS.customBankPrefix}${encodeStorageId(bank.id)}`;
  await openApp(page);
  await switchMode(page, "settings");
  const importButton = page.getByRole("button", { name: "Import JSON bank" });

  await chooseFile(page, importButton, { name: "legacy.json", json: { ...customBank, title: "Legacy title" } });
  await expect(page.locator("#bank-status")).toContainText('Bank not loaded: Unexpected bank field "title".');
  await expect(page.getByRole("button", { name: "Restore default bank" })).toBeDisabled();

  await chooseFile(page, importButton, { name: "custom-bank.json", json: customBank });
  await expect(page.locator("#bank-status")).toHaveText(`${course.title} · 2 questions · imported bank.`);
  await expect(page.locator("#restore-bank")).toBeEnabled();
  await expect(page.locator("#sample-settings")).toBeHidden();
  expect(await localStorageKeys(page)).toContain(customKey);

  await studyCustomBankAndCatchUp(page);

  await reloadApp(page);
  await expect(page.locator("#questions-done")).toHaveText("1/2");
  await switchMode(page, "settings");
  await reloadedBy(page, () => page.getByRole("button", { name: "Restore default bank" }).click());
  await expect(page.locator("#bank-status")).toHaveText(
    `${course.title} · ${String(bank.questions.length)} questions · default bank.`
  );
  await expect(page.getByRole("button", { name: "Restore default bank" })).toBeDisabled();
  expect(await localStorageKeys(page)).not.toContain(customKey);
});
