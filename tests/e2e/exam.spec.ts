import {
  deviceKey,
  expect,
  modeButton,
  openApp,
  reloadApp,
  savedProgress,
  serverProgress,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

async function startExam(page: Page, minutes: number) {
  await switchMode(page, "exam");
  await page.locator(`#exam-presets [data-minutes="${String(minutes)}"]`).click();
  await page.getByRole("button", { name: "Start exam" }).click();
  await expect(page.locator("#exam-progress-counter")).toContainText("Question 1 of");
}

const counter = (page: Page) => page.locator("#exam-progress-counter");
const reviewItems = (page: Page) => page.locator("#exam-review-list > li");

async function answerByKeyboard(page: Page) {
  const first = page.locator("#exam-choices button[data-answer]").first();
  await expect(first).toHaveAttribute("aria-keyshortcuts", "1");
  await page.keyboard.press("1");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press(" ");
  await expect(counter(page)).toHaveText("Question 2 of 9 · 1/9 answered");
  await page.keyboard.press("ArrowLeft");
  await expect(counter(page)).toContainText("Question 1 of 9");
}

async function leaveAndResume(page: Page) {
  await switchMode(page, "practice");
  await expect(page.locator("#exam-timer-badge")).toHaveText("Paused");
  await page.clock.fastForward(10 * 60_000);
  await switchMode(page, "exam");
  await expect(page.locator("#exam-question")).toBeHidden();
  await page.getByRole("button", { name: "Resume exam" }).click();
  await expect(page.locator("#exam-question")).toBeVisible();
}

async function submitAndFilterReview(page: Page) {
  await page.getByRole("button", { name: "Submit exam" }).click();
  await expect(page.locator("#exam-submit-message")).toContainText("8 questions still unanswered");
  await page.locator("#exam-confirm-submit").click();
  await expect(page.locator("#exam-review-score")).toHaveText(/^[01] \/ 9$/);
  const correct = Number(await page.locator("#exam-review-correct").textContent());
  await expect(reviewItems(page)).toHaveCount(9);
  await page.getByRole("button", { name: /^Wrong & unanswered/ }).click();
  await expect(reviewItems(page)).toHaveCount(9 - correct);
  await page.getByRole("button", { name: /^Correct/ }).click();
  await expect(reviewItems(page)).toHaveCount(correct);
}

async function findResultInExamAndProgress(page: Page) {
  const score = /[01]\/9 \(\d+%\)/;
  await page.getByRole("button", { name: "Back to Exam" }).click();
  await expect(page.locator("#exam-last-result-text")).toHaveText(new RegExp(`^Last result: ${score.source} · `));
  await page.getByRole("button", { name: "View review" }).click();
  await expect(page.locator("#exam-review-title")).toBeFocused();

  await switchMode(page, "history");
  await page.locator('[data-chart-view="exams"]').click();
  await expect(page.locator("#recall-trend-title")).toHaveText("Exam scores");
  await expect(page.locator("#recall-chart button")).toHaveText(["1"]);
  await expect(page.locator("#recall-day-detail")).toHaveText(new RegExp(` · ${score.source}$`));
  await page.locator("#exam-log summary").click();
  await page.locator("#exam-log-rows button").press("Enter");
  await expect(modeButton(page, "exam")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#exam-review-title")).toBeFocused();
}

test("an exam runs on its own paused-aware clock, takes keyboard answers and reviews the graded result", async ({
  page,
  request
}) => {
  await openApp(page);
  await startExam(page, 15);
  await expect(counter(page)).toHaveText("Question 1 of 9 · 0/9 answered");
  await expect(page.locator("#exam-timer")).toHaveText("15:00");
  await answerByKeyboard(page);
  await leaveAndResume(page);
  await page.clock.fastForward(60_000);
  await reloadApp(page);
  await expect(counter(page)).toHaveText("Question 1 of 9 · 1/9 answered");
  await expect(page.locator("#exam-timer")).toHaveText(/^13:\d\d$/);
  await submitAndFilterReview(page);
  await findResultInExamAndProgress(page);

  expect((await savedProgress(page))?.records ?? {}).toEqual({});
  const key = await deviceKey(page);
  await expect.poll(async () => (await serverProgress(request, key)).exams?.length).toBe(1);
});

/** How many of the first questions show their answer options in another order than the paper's. */
async function reorderedAmongFirst(page: Page, questions: readonly { options: string[] }[], count: number) {
  let reordered = 0;
  for (let number = 1; number <= count; number += 1) {
    await expect(counter(page)).toContainText(`Question ${String(number)} of`);
    const options = questions[number - 1]?.options ?? [];
    const shown = await page.locator("#exam-choices button[data-answer]").allTextContents();
    if (shown.some((text, index) => !text.includes(options[index] ?? ""))) reordered += 1;
    await page.keyboard.press("ArrowRight");
  }
  return reordered;
}

test("a past exam takes one whole paper in its own order and scales the time when historical questions are left out", async ({
  page
}) => {
  const { bank, course } = await studyData();
  const paper = "S24";
  const historical = new Set(course.historicalLectures ?? []);
  const original = bank.questions.filter(question => question.kind === "original" && question.paper === paper);
  const kept = original.filter(question => !historical.has(question.lecture));
  const clock = (count: number) => `${String(Math.round((count * 60) / 35))}:00`;
  expect(kept.length).toBeLessThan(original.length);

  await openApp(page);
  await switchMode(page, "exam");
  await page.getByRole("button", { name: "Past exam" }).click();
  await page.locator("#exam-past-paper").selectOption(paper);
  await expect(page.locator("#exam-past-status")).toContainText(`${String(kept.length)} questions`);
  await expect(page.locator("#exam-past-exclude")).toBeChecked();

  await page.locator("#exam-past-exclude").uncheck();
  await expect(page.locator("#exam-past-status")).toContainText(`${String(original.length)} questions`);
  await page.locator("#exam-past-exclude").check();
  await page.locator("#exam-past-option-order").selectOption("shuffled");
  await page.locator("#exam-past-start").click();

  await expect(counter(page)).toHaveText(`Question 1 of ${String(kept.length)} · 0/${String(kept.length)} answered`);
  await expect(page.locator("#exam-timer")).toHaveText(clock(kept.length));
  await expect(page.locator("#exam-question-title")).toHaveText(kept[0]?.stem ?? "");
  expect(await reorderedAmongFirst(page, kept, 5)).toBeGreaterThan(0);
});

test("an open submit dialog follows the exam another tab changes and closes when it is replaced", async ({
  page,
  context
}) => {
  await openApp(page);
  await startExam(page, 15);
  const other = await context.newPage();
  await openApp(other);
  await switchMode(other, "exam");

  await page.getByRole("button", { name: "Submit exam" }).click();
  await expect(page.locator("#exam-submit-message")).toContainText("answered 0 of 9");
  await other.keyboard.press("1");
  await expect(page.locator("#exam-submit-message")).toContainText("answered 1 of 9");

  await other.getByRole("button", { name: "Pause" }).click();
  await other.getByRole("button", { name: "Discard exam" }).click();
  await other.getByRole("button", { name: "Confirm discard" }).click();
  await startExam(other, 30);
  await expect(page.locator("#exam-submit-dialog")).toBeHidden();
  await expect(counter(page)).toHaveText("Question 1 of 18 · 0/18 answered");
  await expect(modeButton(page, "exam")).toContainText("30:00");
});
