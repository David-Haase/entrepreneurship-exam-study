import { expect, type Page } from "@playwright/test";
import { choice, currentCard, nextQuestion, setFilter, switchMode, toggleFilter, type Card } from "../e2e/fixtures.ts";
import type { AttemptKind, Learner } from "./learner.ts";
import { between, type ChartView, type Feature, type Scope } from "./plan.ts";

export interface Tally {
  answers: number;
  correct: number;
  assisted: number;
  revealed: number;
  selfRated: number;
  reviewAgain: number;
  parked: number;
}

export interface Run {
  readonly page: Page;
  readonly learner: Learner;
  readonly tally: Tally;
}

export async function think(run: Run, low = 12, high = 45): Promise<void> {
  await run.page.clock.fastForward(between(run.learner.random, low, high) * 1000);
}

async function identify(page: Page): Promise<Card | null> {
  try {
    return await currentCard(page);
  } catch {
    return null;
  }
}

async function selectFilter(page: Page, name: "lecture" | "origin" | "paper", values: readonly string[] = []) {
  const [first, ...rest] = values;
  await setFilter(page, name, first ?? "all");
  for (const value of rest) await toggleFilter(page, name, value);
}

export async function applyScope(page: Page, scope: Scope): Promise<void> {
  await switchMode(page, "practice");
  await selectFilter(page, "paper", scope.papers);
  await selectFilter(page, "origin", scope.origins);
  await selectFilter(page, "lecture", scope.lectures);
  for (const open of await page.locator(".filter-group[open]").all()) await open.locator("summary").click();
}

function attemptKind(status: string, card: Card, learner: Learner): AttemptKind {
  if (/Retry/i.test(status)) return "retry";
  return /Review|Due/i.test(status) || learner.seen(card.id) ? "review" : "new";
}

async function selfAssess(run: Run, card: Card, chance: number): Promise<void> {
  const { page, learner } = run;
  await page.locator("#recall-response").fill(
    card.explanation
      .split(/\s+/)
      .slice(0, between(learner.random, 5, 14))
      .join(" ")
  );
  await think(run, 20, 70);
  await page.getByRole("button", { name: "Reveal expected response" }).click();
  await expect(page.locator("#feedback")).toBeVisible();
  const knewIt = page.getByRole("button", { name: "I knew it" });
  if (!(await knewIt.isVisible())) {
    await nextQuestion(page);
    return;
  }
  const easy = learner.random() < chance + 0.05;
  learner.remember(card.id, easy);
  await (easy ? knewIt : page.getByRole("button", { name: "Need more review" })).click();
  await expect(page.locator("#feedback")).toBeHidden();
  run.tally.selfRated += 1;
}

/** Sometimes practises with the slide or transcript open, or asks for the answer, instead of answering. */
async function usedHelp(run: Run, answer: number, assistRate: number): Promise<boolean> {
  const { page, learner, tally } = run;
  const label = (await page.locator("#unknown-label").textContent())?.trim() ?? "";
  if (/^Practice with/.test(label) && learner.random() < assistRate) {
    await page.locator("#unknown-choice").click();
    await think(run, 20, 60);
    await choice(page, answer).click();
    tally.assisted += 1;
    return true;
  }
  if (!/don.t know/i.test(label) || learner.random() >= 0.08) return false;
  await page.locator("#unknown-choice").click();
  tally.revealed += 1;
  return true;
}

/** Answers the displayed choice card and reports whether a scored answer was correct. */
async function answerChoice(run: Run, card: Card, chance: number, assistRate: number): Promise<boolean> {
  const { page, learner, tally } = run;
  if (card.answer === null) {
    await page.locator("#choices button[data-answer]").first().click();
    return false;
  }
  if (await usedHelp(run, card.answer, assistRate)) return false;
  const correct = learner.random() < chance;
  const wrong = card.options.map((_, index) => index).filter(index => index !== card.answer);
  await choice(page, correct ? card.answer : (wrong[between(learner.random, 0, wrong.length - 1)] ?? 0)).click();
  learner.remember(card.id, correct);
  tally.answers += 1;
  if (correct) tally.correct += 1;
  return correct;
}

async function finishCard(run: Run, correct: boolean): Promise<void> {
  const { page } = run;
  await expect(page.locator("#feedback")).toBeVisible();
  await think(run, 4, 25);
  const again = page.getByRole("button", { name: "Review again" });
  if (correct && run.learner.random() < 0.04 && (await again.isVisible())) {
    await again.click();
    run.tally.reviewAgain += 1;
    return;
  }
  await nextQuestion(page);
}

async function studyOne(run: Run, assistRate: number): Promise<boolean> {
  const { page, learner } = run;
  if (!(await page.locator("#question-view").isVisible())) return false;
  const status = (await page.locator("#question-status").textContent())?.trim() ?? "";
  const card = await identify(page);
  await think(run);
  if (!card) {
    await page.locator("#choices button[data-answer]").first().click();
    await finishCard(run, false);
    return true;
  }
  const chance = learner.chance(card.id, card.question.lecture, attemptKind(status, card, learner));
  if (!card.options.length) await selfAssess(run, card, chance);
  else await finishCard(run, await answerChoice(run, card, chance, assistRate));
  return true;
}

/** Studies up to `count` cards in the scope and returns how many it saw before the queue ran out. */
export async function study(run: Run, count: number, scope: Scope, assistRate = 0.06): Promise<number> {
  await applyScope(run.page, scope);
  let done = 0;
  while (done < count && (await studyOne(run, assistRate))) done += 1;
  return done;
}

export async function park(run: Run): Promise<void> {
  const { page } = run;
  if (!(await page.locator("#question-view").isVisible()) || (await page.locator("#feedback").isVisible())) return;
  await think(run, 5, 20);
  await page.locator("#park-question").click();
  await expect(page.locator("#announcement")).toHaveText("Question parked.");
  run.tally.parked += 1;
}

export async function charts(run: Run, views: readonly ChartView[]): Promise<void> {
  await switchMode(run.page, "history");
  for (const view of views) {
    await run.page.locator(`[data-chart-view="${view}"]`).click();
    await think(run, 4, 15);
  }
}

async function inSettings(run: Run, change: (page: Page) => Promise<unknown>): Promise<void> {
  await switchMode(run.page, "settings");
  await think(run, 5, 15);
  await change(run.page);
  await think(run, 3, 8);
}

async function pauseReviews(run: Run, scope: Scope): Promise<void> {
  await inSettings(run, page => page.getByLabel("Pause scheduled reviews").check());
  await study(run, between(run.learner.random, 6, 10), scope);
  await switchMode(run.page, "practice");
  const resume = run.page.getByRole("button", { name: "Resume reviews" });
  if (await resume.isVisible()) await resume.click();
  else await inSettings(run, page => page.getByLabel("Pause scheduled reviews").uncheck());
}

async function reviewFromProgress(run: Run): Promise<void> {
  const { page } = run;
  await switchMode(page, "history");
  await page.getByLabel("Wrong before").check();
  const missed = page.locator("[data-history-question]").first();
  if (await missed.isVisible()) {
    await missed.click();
    await think(run, 20, 50);
    await page.getByRole("button", { name: "Queue for review" }).click();
    await page.getByRole("button", { name: "Back to progress" }).click();
  }
  await page.getByLabel("Wrong before").uncheck();
}

async function unpark(run: Run): Promise<void> {
  const { page } = run;
  await switchMode(page, "parked");
  const parked = page.locator("[data-parked-question]").first();
  if (!(await parked.isVisible())) return;
  await parked.click();
  await think(run, 10, 30);
  await page.locator("#park-question").click();
  await expect(page.locator("#announcement")).toHaveText("Question unparked.");
}

async function saveReviewSchedule(page: Page): Promise<void> {
  await page.getByLabel("After a correct answer").selectOption("growing");
  await page.getByRole("spinbutton", { name: /^Maximum interval \(days\)$/ }).fill("14");
  await page.getByRole("button", { name: "Save review schedule" }).click();
  await expect(page.locator("#review-settings-status")).toHaveText("Review schedule saved.");
}

async function queueTomorrow(run: Run, lectures: readonly string[]): Promise<void> {
  const last = lectures.slice(-1);
  if ((await study(run, 30, { lectures: last })) >= 30) return;
  const action = run.page.locator("#empty-action");
  if (!(await action.isVisible())) return;
  await action.click();
  await study(run, 5, { lectures: last });
}

export async function useFeature(run: Run, feature: Feature, scope: Scope, lectures: readonly string[]) {
  const sources = run.page.getByRole("button", { name: "Show sources" });
  const actions: Record<Feature, () => Promise<unknown>> = {
    "open-sources": async () => (await sources.isVisible()) && sources.click(),
    recordings: () => study(run, between(run.learner.random, 4, 8), { origins: ["recording"] }, 0.35),
    "pause-reviews": () => pauseReviews(run, scope),
    "include-latest": () =>
      inSettings(run, page => page.getByRole("checkbox", { name: "Include the two latest exams" }).check()),
    "review-schedule": () => inSettings(run, saveReviewSchedule),
    "progress-review": () => reviewFromProgress(run),
    unpark: () => unpark(run),
    "shuffle-order": () => inSettings(run, page => page.getByLabel("New question order").selectOption("shuffle")),
    "queue-tomorrow": () => queueTomorrow(run, lectures)
  };
  await actions[feature]();
}
