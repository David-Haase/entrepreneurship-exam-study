import {
  answer,
  currentCard,
  expect,
  nextQuestion,
  openApp,
  reloadApp,
  requireValue,
  setFilter,
  studyData,
  switchMode,
  test,
  type Card,
  type Page,
  savedPreference
} from "./fixtures.ts";

async function studyThreeCards(page: Page) {
  await setFilter(page, "origin", "generated");
  const cards: Card[] = [];
  for (const outcome of ["correct", "incorrect", "correct"] as const) {
    cards.push(await answer(page, outcome));
    await nextQuestion(page);
  }
  await switchMode(page, "history");
  const generated = (await studyData()).bank.questions.filter(question => question.kind === "generated");
  return { cards, generated };
}

const chartButton = (page: Page, view: "today" | "week" | "activity") => page.locator(`[data-chart-view="${view}"]`);

async function expectChartViewsAndPersistence(page: Page, generatedCount: number) {
  await expect(page.locator("#history-seen")).toHaveText(`3 / ${String(generatedCount)}`);
  await expect(page.locator("#history-accuracy")).toHaveText("67%");
  await expect(page.locator("#history-accuracy")).toHaveAttribute("title", "2 of 3 scored attempts correct");

  await chartButton(page, "today").click();
  await expect(page.locator("#recall-trend-title")).toHaveText("Accuracy today");
  await expect(page.locator("#recall-chart button")).toHaveText(["1", "2", "3"]);
  await expect(page.locator("#recall-day-detail")).toHaveText("Attempt 3 at 10:00 · 67% · 2/3 correct");

  await chartButton(page, "week").click();
  await expect(page.locator("#recall-trend-title")).toHaveText("Accuracy over the last 7 days");
  await expect(page.locator("#recall-recent-accuracy")).toHaveText("67%");
  const days = page.locator("#recall-chart button");
  await expect(days.locator(".recall-date")).toHaveText([
    "25 Nov",
    "26 Nov",
    "27 Nov",
    "28 Nov",
    "29 Nov",
    "30 Nov",
    "1 Dec"
  ]);
  await days.first().click();
  await expect(page.locator("#recall-day-detail")).toHaveText("25 Nov · No recorded attempts");
  await expect.poll(() => savedPreference(page, "chartView")).toBe("week");

  await chartButton(page, "activity").click();
  await expect(page.locator("#recall-trend-title")).toHaveText("Study activity over the last 7 days");
  await expect(page.locator("#activity-legend span")).toHaveText(["New", "Recall", "Retry"]);
  await expect(page.locator("#recall-day-detail")).toHaveText(
    "1 Dec · 3 attempts across 3 cards · 3 new, 0 recall, 0 retry"
  );
}

async function expectSortWrongAndSearch(page: Page, firstStem: string, missedStem: string, thirdStem: string) {
  const stems = page.locator("#history-list .history-stem");
  await page.getByLabel("Sort questions").selectOption("accuracy");
  await expect(stems).toHaveText([missedStem, thirdStem, firstStem]);
  await page.getByLabel("Sort questions").selectOption("due");
  await expect(page.locator("#history-list .history-attempts")).toHaveText(["2 Dec", "3 Dec", "3 Dec"]);

  const wrongOnly = page.getByLabel("Wrong before");
  await wrongOnly.check();
  await expect(stems).toHaveText([missedStem]);
  await expect(page.locator("#history-wrong-note")).toHaveCount(0);
  await wrongOnly.uncheck();

  const search = page.getByLabel("Search questions");
  await search.fill(firstStem);
  await expect(stems).toHaveText([firstStem]);
  await search.fill("zzzz no such question");
  await expect(page.locator("#history-count")).toHaveText("No questions match these filters.");
}

async function expectLegendSortWrongAndSearch(page: Page, cards: Card[], generatedCount: number) {
  const first = requireValue(cards[0], "first card");
  const missed = requireValue(cards[1], "second card");
  const third = requireValue(cards[2], "third card");
  const legend = (status: string) => page.locator(`#status-legend [data-progress-status="${status}"]`);
  const stems = page.locator("#history-list .history-stem");

  await expect(page.locator("#status-legend button strong")).toHaveText(
    [generatedCount - 3, 3, 0, 0, 0, 0].map(String)
  );
  await expect(stems).toHaveText([third.stem, missed.stem, first.stem]);

  await legend("learning").click();
  await expect(legend("learning")).toHaveAttribute("aria-pressed", "true");
  await expect(stems).toHaveCount(3);
  await legend("due").click();
  await expect(page.locator("#history-count")).toHaveText("No questions match these filters.");
  await legend("due").click();
  await expect(page.getByRole("combobox", { name: "Card status" })).toHaveValue("seen");

  await expectSortWrongAndSearch(page, first.stem, missed.stem, third.stem);
}

test("empty activity copy is neutral, dashboard charts persist, and legend filters history", async ({ page }) => {
  await openApp(page);
  await switchMode(page, "history");
  await expect(page.locator("#recall-day-detail")).toHaveText(
    "The timeline starts with your first unassisted multiple-choice answer."
  );
  await chartButton(page, "activity").click();
  await expect(page.locator("#recall-day-detail")).toHaveText("No study activity recorded yet.");

  await switchMode(page, "practice");
  const { cards, generated } = await studyThreeCards(page);
  await expectChartViewsAndPersistence(page, generated.length);
  await expectLegendSortWrongAndSearch(page, cards, generated.length);

  await reloadApp(page);
  await expect(page.locator("#history-view")).toBeVisible();
  await expect(chartButton(page, "activity")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Sort questions")).toHaveValue("due");
});

async function expectOpenedHistoryCard(page: Page, missed: Card) {
  await page.locator(`[data-history-question="${missed.id}"]`).click();
  await expect(page.locator("#history-view")).toBeHidden();
  await expect(page.locator("#history-actions")).toBeVisible();
  await expect(page.locator("#question-title")).toHaveText(missed.stem);
  await expect(page.locator("#feedback-title")).toHaveText("Incorrect");
  await expect(page.locator("#schedule")).toHaveText("Next review on 2 December 2026.");
  await expect(page.locator("#explanation")).toHaveText(missed.explanation);
  await expect(page.locator("#feedback-answers .choice-letter")).toHaveText(
    missed.options.map((_, index) => requireValue("ABCD"[index], `answer letter ${String(index)}`))
  );
  await expect(page.locator("#feedback-answers .choice-status")).toHaveText(["Correct answer"]);
  await expect(page.getByRole("button", { name: "Next question" })).toBeHidden();
}

test("a card opened from Progress shows its answer and can be queued for review", async ({ page }) => {
  await openApp(page);
  const { cards } = await studyThreeCards(page);
  const missed = requireValue(cards[1], "second answered card");
  await expectOpenedHistoryCard(page, missed);

  await page.getByRole("button", { name: "Queue for review" }).click();
  await expect(page.getByRole("button", { name: "Queued for review" })).toBeDisabled();
  await expect(page.locator("#announcement")).toHaveText("Question added to Study.");
  await expect(page.locator("#schedule")).toHaveText("Due now.");

  await page.getByRole("button", { name: "Back to progress" }).click();
  await expect(page.locator("#history-title")).toBeFocused();
  await expect(page.locator(`[data-history-question="${missed.id}"] .history-status`)).toHaveText("Due now");

  await switchMode(page, "practice");
  await expect(page.locator("#daily-due")).toHaveText("1");
  await answer(page, "correct");
  await nextQuestion(page);
  expect((await currentCard(page)).id).toBe(missed.id);
  await expect(page.locator("#question-status")).toHaveText("Retry");
  await answer(page, "correct");
  await switchMode(page, "history");
  await chartButton(page, "week").click();
  await expect(page.locator("#history-accuracy")).toHaveText("80%");
  await expect(page.locator("#recall-recent-accuracy")).toHaveText("80%");
  await expect(page.locator("#recall-recent-attempts")).toHaveText("4/5 correct");
});
