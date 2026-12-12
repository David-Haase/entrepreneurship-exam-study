import { shuffle } from "../../src/client/core/card.ts";
import {
  between,
  chartViews,
  seededRandom,
  studyDays,
  type PlanInput,
  type Random,
  type Step,
  type StudyDay
} from "./plan.ts";

function stepsOf(day: StudyDay | undefined, index = 0) {
  const session = day?.sessions.at(index);
  if (!session) throw new Error("Missing study session");
  return session.steps;
}

function addFeatures(days: StudyDay[]) {
  stepsOf(days[0]).splice(1, 0, "park", "open-sources");
  stepsOf(days[2]).push("recordings");
  stepsOf(days[Math.round((days.length - 1) * 0.35)]).splice(1, 0, "pause-reviews");
  const opened = days.find(day => !day.scope.lectures);
  stepsOf(opened).unshift("include-latest", "review-schedule");
  const later = days.find(day => day.progress >= 0.6 && day !== opened);
  stepsOf(later).unshift("progress-review", "unpark", "shuffle-order");
  stepsOf(days.at(-2), -1).push("queue-tomorrow");
}

function examPicker(input: PlanInput, random: Random) {
  const papers = shuffle(input.papers, random);
  const latest = shuffle(input.latestPapers, random);
  let firstPaper = true;
  function nextPaper(remaining: number) {
    const recent = remaining === 1 || (remaining === 2 && random() < 0.5);
    return (recent ? latest.pop() : undefined) ?? (random() < 0.65 ? papers.pop() : undefined);
  }
  return (day: StudyDay, taken: number, remaining: number): Step => {
    if (!taken || day.scope.lectures) return { minutes: taken ? 30 : 15, randomWording: false };
    const paper = nextPaper(remaining);
    if (!paper) return { minutes: random() < 0.5 ? 30 : 45, randomWording: random() < 0.6 };
    const unanswered = firstPaper ? between(random, 1, 3) : Number(random() < 0.15);
    firstPaper = false;
    return { paper, unanswered };
  };
}

function wantsExam(index: number, taken: number, remaining: number, progress: number, random: Random) {
  if (!index) return false;
  if (taken + remaining <= 5 || remaining <= 2 || (!taken && index >= 2)) return true;
  return random() < (taken ? 0.4 + 0.45 * progress : 0.6);
}

export function createPlan(input: PlanInput): StudyDay[] {
  const random = seededRandom(input.seed);
  const days = studyDays(input, random);
  addFeatures(days);
  const nextExam = examPicker(input, random);
  let taken = 0;
  for (const [index, day] of days.entries()) {
    const remaining = days.length - index;
    if (wantsExam(index, taken, remaining, day.progress, random)) {
      const steps = stepsOf(day, between(random, 0, day.sessions.length - 1));
      const exam = nextExam(day, taken, remaining);
      if (random() < 0.5) steps.unshift(exam);
      else steps.push(exam);
      taken += 1;
    }
    if (remaining === 1 || random() < 0.4) {
      const views = remaining === 1 ? [...chartViews] : shuffle(chartViews, random).slice(0, between(random, 1, 2));
      stepsOf(day, -1).push({ views });
    }
  }
  return days;
}
