import { expect, type Page } from "@playwright/test";
import { currentCard, requireValue, switchMode } from "../e2e/fixtures.ts";
import type { Scope } from "./plan.ts";
import { think, type Run } from "./study.ts";

async function answerItem({ page, learner }: Run): Promise<void> {
  const card = await currentCard(page, "exam");
  const right = learner.random() < learner.chance(card, "exam");
  const option = learner.option(card, right);
  const choice = page.locator(`#exam-choices button[data-answer="${String(option)}"]`);
  await page.keyboard.press(requireValue(await choice.getAttribute("aria-keyshortcuts"), "exam option shortcut"));
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  if (!right && learner.random() < 0.25) await page.locator("#exam-flag").click();
}

async function review(run: Run): Promise<string> {
  const { page } = run;
  await expect(page.locator("#exam-review-score")).toBeVisible();
  const score = (await page.locator("#exam-review-score").textContent()) ?? "";
  await think(run, 30, 90);
  const missed = page.getByRole("button", { name: /^Wrong & unanswered/ });
  if (await missed.isVisible()) {
    await missed.click();
    await think(run, 60, 240);
  }
  await page.getByRole("button", { name: "Back to Exam" }).click();
  return score;
}

/** Works through the open exam at a realistic pace, leaving the last `unanswered` questions blank. */
async function sitExam(run: Run, unanswered: number): Promise<string> {
  const { page, learner } = run;
  const counter = page.locator("#exam-progress-counter");
  await expect(counter).toContainText("Question 1 of");
  const total = Number(/of (\d+)/.exec((await counter.textContent()) ?? "")?.[1]);
  const minutes = Number(/^(\d+):/.exec((await page.locator("#exam-timer").textContent()) ?? "")?.[1]);
  const pace = (minutes * 60_000 * (0.6 + learner.random() * 0.2)) / total;
  for (let index = 0; index < total; index += 1) {
    await expect(counter).toContainText(`Question ${String(index + 1)} of`);
    await page.clock.fastForward(Math.round(pace * (0.5 + learner.random())));
    if (index < total - unanswered) await answerItem(run);
    if (index < total - 1) await page.keyboard.press("ArrowRight");
  }
  await page.locator("#exam-submit").click();
  await page.locator("#exam-confirm-submit").click();
  return review(run);
}

async function chooseExamLectures(page: Page, lectures: readonly string[]): Promise<void> {
  const group = page.locator("#exam-lecture-filter");
  await group.locator("summary").click();
  for (const lecture of lectures) await group.locator(`input[value="${lecture}"]`).check();
  await group.locator("summary").click();
}

export async function buildExam(run: Run, minutes: number, scope: Scope, randomWording: boolean) {
  const { page } = run;
  await switchMode(page, "exam");
  await page.locator('[data-exam-mode="build"]').click();
  await page.locator(`#exam-presets [data-minutes="${String(minutes)}"]`).click();
  if (scope.lectures) await chooseExamLectures(page, scope.lectures);
  if (randomWording) await page.locator("#exam-variant-mode").selectOption("random");
  await think(run, 5, 20);
  await page.getByRole("button", { name: "Start exam" }).click();
  return sitExam(run, 0);
}

export async function pastExam(run: Run, paper: string, unanswered: number) {
  const { page } = run;
  await switchMode(page, "exam");
  await page.locator('[data-exam-mode="past"]').click();
  await page.locator("#exam-past-paper").selectOption(paper);
  await think(run, 5, 20);
  await page.locator("#exam-past-start").click();
  return sitExam(run, unanswered);
}
