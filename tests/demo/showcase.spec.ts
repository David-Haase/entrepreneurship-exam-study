import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KEYS, deviceKey, openApp, reloadApp, studyData, switchMode } from "../e2e/fixtures.ts";
import { currentBank, currentProgressVersion } from "../../src/shared/progress.ts";
import { buildExam, pastExam } from "./exam.ts";
import { createLearner } from "./learner.ts";
import { studyScope, type PlanInput, type Step, type StudyDay } from "./plan.ts";
import { createPlan } from "./schedule.ts";
import { charts, park, study, useFeature, type Run, type Tally } from "./study.ts";

const outDir = process.env["DEMO_OUT"] ?? "";
const seed = Number(process.env["DEMO_SEED"] ?? "1");
const days = Number(process.env["DEMO_DAYS"] ?? "12");
const now = Number(process.env["DEMO_NOW"] ?? String(Date.now()));

async function planInput(): Promise<PlanInput> {
  const { bank, course } = await studyData();
  const hidden = new Set(course.historicalLectures ?? []);
  const latest = course.optionalPapers ?? [];
  const lectures = [...new Set(bank.questions.map(question => question.lecture))]
    .filter(lecture => !hidden.has(lecture))
    .sort((a, b) => a - b)
    .map(String);
  const papers = [...new Set(bank.questions.flatMap(question => (question.paper ? [question.paper] : [])))]
    .filter(paper => !latest.includes(paper))
    .sort();
  return { seed, days, now, lectures, papers, latestPapers: latest };
}

async function runStep(run: Run, step: Step, day: StudyDay, input: PlanInput): Promise<string | null> {
  switch (step.kind) {
    case "study":
      await study(run, step.count, step.scope);
      return null;
    case "park":
      await park(run);
      return null;
    case "feature":
      await useFeature(run, step.feature, studyScope(day, input), input.lectures);
      return null;
    case "charts":
      await charts(run, step.views);
      return null;
    case "build-exam":
      return `${String(step.minutes)} min exam: ${await buildExam(run, step.minutes, step.scope, step.random)}`;
    case "past-exam":
      return `${step.paper} past exam: ${await pastExam(run, step.paper, step.unanswered)}`;
  }
}

async function runDay(run: Run, day: StudyDay, input: PlanInput) {
  const before = { ...run.tally };
  const exams: string[] = [];
  run.learner.startSession(day);
  for (const session of day.sessions) {
    await run.page.clock.setSystemTime(session.at);
    await reloadApp(run.page);
    for (const step of session.steps) {
      const exam = await runStep(run, step, day, input);
      if (exam) exams.push(exam);
    }
  }
  const answered = run.tally.answers - before.answers;
  const correct = run.tally.correct - before.correct;
  const summary = { day: day.day, sessions: day.sessions.length, answered, correct, exams, form: day.form };
  console.log(JSON.stringify(summary));
  return summary;
}

async function savedDocument(request: APIRequestContext, key: string): Promise<unknown> {
  const query = new URLSearchParams({
    bank: currentBank.id,
    bankRevision: currentBank.revision,
    progressVersion: currentProgressVersion
  });
  const response = await request.get(`/api/progress?${query.toString()}`, {
    headers: { Authorization: `Bearer ${key}` }
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function screenshots(page: Page): Promise<void> {
  const shots = path.join(outDir, "screens");
  mkdirSync(shots, { recursive: true });
  for (const mode of ["practice", "exam", "parked", "settings"] as const) {
    await switchMode(page, mode);
    await page.screenshot({ path: path.join(shots, `${mode}.png`) });
  }
  await switchMode(page, "history");
  for (const view of ["today", "activity", "exams", "week"] as const) {
    await page.locator(`[data-chart-view="${view}"]`).click();
    await page.screenshot({ path: path.join(shots, `progress-${view}.png`) });
  }
}

test("a demo learner studies the planned days", async ({ page, context, request }) => {
  test.setTimeout(60 * 60_000);
  if (!outDir) throw new Error("Run through scripts/demo-account.ts, which sets DEMO_OUT");
  const input = await planInput();
  const plan = createPlan(input);
  writeFileSync(path.join(outDir, "plan.json"), JSON.stringify({ input, plan }, null, 2));
  const tally: Tally = { answers: 0, correct: 0, assisted: 0, revealed: 0, selfRated: 0, reviewAgain: 0, parked: 0 };
  const run: Run = { page, learner: createLearner(seed), tally };

  await context.clock.install({ time: plan[0]?.sessions[0]?.at ?? now });
  await context.addInitScript(key => {
    localStorage.setItem(key, "seen");
  }, KEYS.tour);
  await openApp(page);
  const summary = [];
  for (const day of plan) summary.push(await runDay(run, day, input));

  await page.clock.setSystemTime(now);
  await reloadApp(page);
  await switchMode(page, "practice");
  const document = await savedDocument(request, await deviceKey(page));
  writeFileSync(path.join(outDir, "progress.json"), JSON.stringify(document));
  writeFileSync(path.join(outDir, "summary.json"), JSON.stringify({ seed, tally, days: summary }, null, 2));
  await screenshots(page);
});
