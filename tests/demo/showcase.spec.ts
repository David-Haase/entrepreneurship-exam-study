import { writeFileSync } from "node:fs";
import path from "node:path";
import { normalizeProgressRecord } from "../../src/client/core/records.ts";
import { scoreForAttempts } from "../../src/client/core/score-history.ts";
import { isObject } from "../../src/shared/decode.ts";
import {
  deviceKey,
  expect,
  openApp,
  progressSavesSettled,
  reloadApp,
  savedProgress,
  serverProgress,
  studyData,
  switchMode,
  test,
  type Page
} from "../e2e/fixtures.ts";
import { buildExam, pastExam } from "./exam.ts";
import { createLearner } from "./learner.ts";
import { chartViews, type PlanInput, type StudyDay } from "./plan.ts";
import { createPlan } from "./schedule.ts";
import { charts, startRun, study, useFeature, type Run } from "./study.ts";

const outDir = process.env["DEMO_OUT"] ?? "";
const seed = Number(process.env["DEMO_SEED"] ?? "1");
const days = Number(process.env["DEMO_DAYS"] ?? "12");
const now = Date.now();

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

async function runDay(run: Run, day: StudyDay, input: PlanInput) {
  const exams: string[] = [];
  for (const session of day.sessions) {
    run.learner.startSession(day);
    await run.page.clock.setSystemTime(session.at);
    if (run.page.url() === "about:blank") await openApp(run.page);
    else await reloadApp(run.page);
    for (const step of session.steps) {
      if (typeof step === "string") await useFeature(run, step, day.scope, input.lectures);
      else if ("count" in step) await study(run, step.count, step.scope);
      else if ("views" in step) await charts(run, step.views);
      else if ("paper" in step)
        exams.push(`${step.paper} past exam: ${await pastExam(run, step.paper, step.unanswered)}`);
      else
        exams.push(
          `${String(step.minutes)} min exam: ${await buildExam(run, step.minutes, day.scope, step.randomWording)}`
        );
    }
  }
  // Read each day before the app rolls older scores into the lifetime total.
  await progressSavesSettled(run.page);
  const records = Object.values((await savedProgress(run.page))?.records ?? {}).filter(isObject);
  const scores = records.flatMap(record => normalizeProgressRecord(record).scoreHistory?.days[day.day] ?? []);
  const { attempts: answered, correct } = scoreForAttempts(scores);
  expect(answered).toBeGreaterThan(0);
  run.tally.answers += answered;
  run.tally.correct += correct;
  const summary = { day: day.day, sessions: day.sessions.length, answered, correct, exams, form: day.form };
  console.log(JSON.stringify(summary));
  return summary;
}

async function screenshots(page: Page): Promise<void> {
  const shots = path.join(outDir, "screens");
  for (const mode of ["practice", "exam", "parked", "settings"] as const) {
    await switchMode(page, mode);
    await page.screenshot({ path: path.join(shots, `${mode}.png`) });
  }
  await switchMode(page, "history");
  for (const view of chartViews) {
    await page.locator(`[data-chart-view="${view}"]`).click();
    await page.screenshot({ path: path.join(shots, `progress-${view}.png`) });
  }
}

test("a demo learner studies the planned days", async ({ page, request }) => {
  test.setTimeout(60 * 60_000);
  if (!outDir) throw new Error("Run through scripts/demo-account.ts, which sets DEMO_OUT");
  const input = await planInput();
  const plan = createPlan(input);
  writeFileSync(path.join(outDir, "plan.json"), JSON.stringify({ input, plan }, null, 2));
  const run = startRun(page, createLearner(seed));
  const summary = [];
  for (const day of plan) summary.push(await runDay(run, day, input));

  expect(await page.evaluate(() => Date.now())).toBeLessThanOrEqual(now);
  await page.clock.setSystemTime(now);
  await reloadApp(page);
  const document = await serverProgress(request, await deviceKey(page));
  expect(document.exams).toHaveLength(summary.flatMap(day => day.exams).length);
  writeFileSync(path.join(outDir, "progress.json"), JSON.stringify(document));
  writeFileSync(path.join(outDir, "summary.json"), JSON.stringify({ seed, tally: run.tally, days: summary }, null, 2));
  await screenshots(page);
});
