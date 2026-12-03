import {
  KEYS,
  answer,
  currentCard,
  expect,
  expectSnapshot,
  nextQuestion,
  openApp,
  reloadApp,
  requireValue,
  setFilter,
  studyData,
  switchMode,
  test,
  type Page
} from "./fixtures.ts";

/** Answer three generated cards (correct, incorrect, correct) and open Progress. */
async function studyThreeCards(page: Page) {
  await openApp(page);
  await setFilter(page, "origin", "generated");
  const cards = [];
  for (const outcome of ["correct", "incorrect", "correct"] as const) {
    cards.push(await answer(page, outcome));
    await nextQuestion(page);
  }
  await switchMode(page, "history");
  const generated = (await studyData()).bank.questions.filter(question => question.kind === "generated");
  return { cards, generated };
}

const chartButton = (page: Page, view: string) => page.locator(`[data-chart-view="${view}"]`);

test("the dashboard summarises today's attempts and switches chart views", async ({ page }) => {
  const { generated } = await studyThreeCards(page);
  await expect(page.locator("#history-seen")).toHaveText(`3 / ${String(generated.length)}`);
  await expect(page.locator("#history-accuracy")).toHaveText("67%");
  await expect(page.locator("#history-accuracy")).toHaveAttribute("title", "2 of 3 scored attempts correct");
  await expect(page.locator("#history-repeat")).toHaveText("0");
  await expect(page.locator("#history-recalled")).toHaveText("0");

  // With attempts on a single day the chart opens on "Today".
  await expect(chartButton(page, "today")).toHaveAttribute("aria-pressed", "true");
  await expect(chartButton(page, "week")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#recall-trend-title")).toHaveText("Accuracy today");
  await expect(page.locator("#recall-chart button")).toHaveText(["1", "2", "3"]);
  await expect(page.locator("#recall-recent-accuracy")).toHaveText("67%");
  await expect(page.locator("#recall-recent-attempts")).toHaveText("2/3 correct");
  await expect(page.locator("#recall-day-detail")).toHaveText("Attempt 3 at 10:00 · 67% · 2/3 correct");
  await expect(page.locator("#recall-day-detail")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("#recall-trend-note")).toHaveText(
    "Running accuracy by attempt. First multiple-choice tries without slides."
  );
  await expectSnapshot(page, "progress-today.png");

  await chartButton(page, "week").click();
  await expect(chartButton(page, "week")).toHaveAttribute("aria-pressed", "true");
  await expect(chartButton(page, "today")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#recall-trend-title")).toHaveText("Recall over the last 7 days");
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
  await expect(days.locator(".recall-weekday")).toHaveText(["Wed", "Thu", "Fri", "Sat", "Sun", "Mon", "Tue"]);
  await expect(days.last()).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#recall-day-detail")).toHaveText("1 Dec · 67% · 2/3 correct");
  await days.first().click();
  await expect(days.first()).toHaveAttribute("aria-pressed", "true");
  await expect(days.last()).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#recall-day-detail")).toHaveText("25 Nov · No recorded attempts");
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.chartView)).toBe("week");

  await chartButton(page, "activity").click();
  await expect(chartButton(page, "activity")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#recall-trend-title")).toHaveText("Study activity over the last 7 days");
  await expect(page.locator("#activity-legend span")).toHaveText(["New", "Recall", "Retry"]);
  await expect(page.locator("#recall-trend-note")).toBeHidden();
  await expect(page.locator("#recall-recent-accuracy")).toHaveText("3");
  await expect(page.locator("#recall-recent-attempts")).toHaveText("attempts");
  await expect(page.locator(".recall-scale span")).toHaveText(["4", "2", "0"]);
  await expect(page.locator("#recall-day-detail")).toHaveText(
    "1 Dec · 3 attempts across 3 cards · 3 new, 0 recall, 0 retry"
  );
  await expectSnapshot(page, "progress-activity.png");

  await reloadApp(page);
  await expect(page.locator("#history-view")).toBeVisible();
  await expect(chartButton(page, "activity")).toHaveAttribute("aria-pressed", "true");
});

test("the status legend filters the history list, which can be sorted and searched", async ({ page }) => {
  const { cards, generated } = await studyThreeCards(page);
  const [first, missed, third] = cards as [(typeof cards)[0], (typeof cards)[0], (typeof cards)[0]];
  const legend = (status: string) => page.locator(`#status-legend [data-progress-status="${status}"]`);
  const stems = page.locator("#history-list .history-stem");
  const lectures = new Set(generated.map(question => question.lecture));

  await expect(page.locator("#status-legend button strong")).toHaveText(
    [generated.length - 3, 3, 0, 0, 0, 0].map(String)
  );
  await expect(page.locator("#status-seen-percent")).toHaveText(`${String(Math.round(300 / generated.length))}%`);
  await expect(page.locator("#history-status option")).toHaveText([
    "Seen (3)",
    `All cards (${String(generated.length)})`,
    `New (${String(generated.length - 3)})`,
    "Learning (3)",
    "Due now (0)",
    "Recalled (0)",
    "Parked (0)",
    "Ungraded (0)"
  ]);
  await expect(page.locator("#history-lecture-rows tr")).toHaveCount(lectures.size);
  await expect(page.locator("#history-count")).toHaveText("3 questions");
  await expect(stems).toHaveText([third.stem, missed.stem, first.stem]);
  await expect(page.locator("#history-list .history-attempts")).toHaveText(["1 attempt", "1 attempt", "1 attempt"]);
  await expect(page.locator(`[data-history-question="${missed.id}"] .history-meta`).first()).toHaveText(
    "Generated practice question · Incorrect"
  );

  await legend("learning").click();
  await expect(legend("learning")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#history-status")).toHaveValue("learning");
  await expect(stems).toHaveCount(3);
  await legend("due").click();
  await expect(page.locator("#history-status")).toHaveValue("due");
  await expect(page.locator("#history-count")).toHaveText("No questions match these filters.");
  await legend("due").click();
  await expect(page.locator("#history-status")).toHaveValue("seen");
  await expect(legend("due")).toHaveAttribute("aria-pressed", "false");

  await page.locator("#history-sort").selectOption("accuracy");
  await expect(stems).toHaveText([missed.stem, third.stem, first.stem]);
  await expect(page.locator("#history-list .history-attempts")).toHaveText([
    "0/1 correct",
    "1/1 correct",
    "1/1 correct"
  ]);
  await page.locator("#history-sort").selectOption("due");
  await expect(stems).toHaveText([missed.stem, third.stem, first.stem]);
  await expect(page.locator("#history-list .history-attempts")).toHaveText(["2 Dec", "3 Dec", "3 Dec"]);

  await page.locator("#history-wrong").check();
  await expect(stems).toHaveText([missed.stem]);
  await expect(page.locator("#history-wrong-note")).toBeVisible();
  await page.locator("#history-wrong").uncheck();

  await page.locator("#history-search").fill(first.stem);
  await expect(stems).toHaveText([first.stem]);
  await expect(page.locator("#history-count")).toHaveText("1 question");
  await page.locator("#history-search").fill("zzzz no such question");
  await expect(page.locator("#history-count")).toHaveText("No questions match these filters.");

  await reloadApp(page);
  await expect(page.locator("#history-sort")).toHaveValue("due");
});

test("a card opened from Progress shows its answer and can be queued for review", async ({ page }) => {
  const { cards } = await studyThreeCards(page);
  const missed = requireValue(cards[1], "second answered card");

  await page.locator(`[data-history-question="${missed.id}"]`).click();
  await expect(page.locator("#history-view")).toBeHidden();
  await expect(page.locator("#question-view")).toBeVisible();
  await expect(page.locator("#history-actions")).toBeVisible();
  await expect(page.locator("#question-title")).toHaveText(missed.stem);
  await expect(page.locator("#feedback-title")).toHaveText("Incorrect");
  await expect(page.locator("#schedule")).toHaveText("Next review on 2 December 2026.");
  await expect(page.locator("#explanation")).toHaveText(missed.explanation);
  await expect(page.locator("#feedback-answers .choice-letter")).toHaveText(
    missed.options.map((_, index) => requireValue("ABCD"[index], `answer letter ${String(index)}`))
  );
  await expect(page.locator("#feedback-answers .choice-status")).toHaveText(["Correct answer"]);
  await expect(page.locator("#card-stats span")).toHaveText(["1 practice", "0/1 correct (0%)"]);
  await expect(page.locator("#next-question")).toBeHidden();
  await expect(page.locator("#park-question")).toBeHidden();
  await expectSnapshot(page, "history-question.png");

  const queue = page.locator("#queue-history-question");
  await expect(queue).toHaveText("Queue for review");
  await queue.click();
  await expect(queue).toHaveText("Queued for review");
  await expect(queue).toBeDisabled();
  await expect(page.locator("#announcement")).toHaveText("Question added to Study.");
  await expect(page.locator("#schedule")).toHaveText("Due now.");

  await page.locator("#history-back").click();
  await expect(page.locator("#history-view")).toBeVisible();
  await expect(page.locator("#history-title")).toBeFocused();
  await expect(page.locator(`[data-history-question="${missed.id}"] .history-status`)).toHaveText("Due now");

  // The queued card follows the card that was already on screen.
  await switchMode(page, "practice");
  await expect(page.locator("#daily-due")).toHaveText("1");
  await answer(page, "correct");
  await nextQuestion(page);
  expect((await currentCard(page)).id).toBe(missed.id);
  await expect(page.locator("#question-status")).toHaveText("Review");
});
