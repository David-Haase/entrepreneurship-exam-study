import {
  advanceUntil,
  answer,
  currentCard,
  deviceKey,
  displayedOrder,
  expect,
  expectExplanation,
  expectSnapshot,
  isProgressCall,
  nextQuestion,
  openApp,
  reloadApp,
  requireValue,
  savedProgress,
  serverProgress,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

async function firstSampledCard(page: Page) {
  const { variants } = await studyData();
  await setFilter(page, "lecture", "1");
  await setFilter(page, "origin", "generated");
  return advanceUntil(page, card => card.id in variants);
}

test("eligible practice cards rotate to the next scenario sample after a correct answer", async ({ page }) => {
  const { variants } = await studyData();
  await openApp(page);
  const card = await firstSampledCard(page);
  const badge = page.locator("#sample-status");
  await expect(badge).toHaveText("Sample 1/3");
  await expect(page.locator("#question-title")).toHaveText(card.question.stem);
  await expect(page.locator("#exam-wording")).toBeHidden();
  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(badge).toHaveText("Sample 1/3");

  // Queue the card again from Progress so it returns right after the current feedback.
  await switchMode(page, "history");
  await page.locator(`[data-history-question="${card.id}"]`).click();
  await page.locator("#queue-history-question").click();
  await expect(page.locator("#queue-history-question")).toHaveText("Queued for review");
  await switchMode(page, "practice");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await nextQuestion(page);

  const sample = await currentCard(page);
  const nextSample = requireValue(
    requireValue(variants[card.id], `scenario samples for ${card.id}`)[0],
    "next scenario sample"
  );
  expect(sample).toMatchObject({ id: card.id, sample: 2, stem: nextSample.stem });
  await expect(badge).toHaveText("Sample 2/3");
  await expect(page.locator("#question-status")).toHaveText("Review");
  await expect(page.locator("#origin")).toHaveText("Generated practice question");
  await expectSnapshot(page, "scenario-sample-2.png");

  const order = await displayedOrder(page);
  await answer(page, "correct");
  await expect(page.locator("#feedback-title")).toHaveText("Correct");
  await expect(badge).toHaveText("Sample 2/3");
  await expectExplanation(page, sample, order);
  await expect(page.locator("#review-again")).toBeVisible();
  await expect
    .poll(async () => (await savedProgress(page))?.records?.[card.id])
    .toMatchObject({ recallAttempts: 2, recallCorrect: 2, lastResult: "correct" });
});

test("turning off sample rotation keeps the original wording and syncs the preference", async ({ page, request }) => {
  await openApp(page);
  await switchMode(page, "settings");
  const rotate = page.locator("#sample-questions");
  const exam = page.locator("#sample-exam-questions");
  await expect(page.locator("#sample-settings")).toBeVisible();
  await expect(rotate).toBeChecked();
  await expect(exam).toBeChecked();
  await expect(exam).toBeEnabled();

  const upload = page.waitForRequest(call => isProgressCall(call.url()) && call.method() === "PUT");
  await rotate.uncheck();
  await expect(exam).toBeDisabled();
  await upload;
  await expect
    .poll(() => savedProgress(page, "/scenario-samples"))
    .toMatchObject({ sampling: { enabled: false }, examSamples: { enabled: true } });
  await expect
    .poll(async () => (await serverProgress(request, await deviceKey(page))).records["@study/scenario-samples"])
    .toMatchObject({ signature: "study-scenario-samples/v1", record: { sampling: { enabled: false } } });

  await switchMode(page, "practice");
  const card = await firstSampledCard(page);
  await expect(page.locator("#sample-status")).toBeHidden();
  await expect(page.locator("#question-title")).toHaveText(card.question.stem);

  await reloadApp(page);
  await switchMode(page, "settings");
  await expect(rotate).not.toBeChecked();
  await rotate.check();
  await expect(exam).toBeEnabled();
  await expect
    .poll(() => savedProgress(page, "/scenario-samples"))
    .toMatchObject({ sampling: { enabled: true }, examSamples: { enabled: true } });
});
