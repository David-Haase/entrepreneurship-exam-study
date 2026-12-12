import { calendarDate, localDay } from "../../src/client/core/dates.ts";
import type { ChartView } from "../../src/shared/preferences.ts";

export type Random = () => number;

export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export const between = (random: Random, low: number, high: number) => Math.round(low + random() * (high - low));
export const pick = <T>(random: Random, values: readonly T[]): T | undefined =>
  values[Math.floor(random() * values.length)];

export interface Scope {
  readonly lectures?: readonly string[];
  readonly origins?: readonly string[];
  readonly papers?: readonly string[];
}

export type Feature =
  | "park"
  | "open-sources"
  | "recordings"
  | "pause-reviews"
  | "include-latest"
  | "review-schedule"
  | "progress-review"
  | "unpark"
  | "shuffle-order"
  | "queue-tomorrow";

export const chartViews: readonly ChartView[] = ["today", "activity", "exams", "week"];

export type Step =
  | Feature
  | { count: number; scope: Scope }
  | { views: ChartView[] }
  | { minutes: number; randomWording: boolean }
  | { paper: string; unanswered: number };

export interface StudyDay {
  readonly day: string;
  readonly progress: number;
  readonly form: number;
  readonly scope: Scope;
  readonly sessions: { at: number; steps: Step[] }[];
}

export interface PlanInput {
  readonly seed: number;
  readonly days: number;
  readonly now: number;
  readonly lectures: readonly string[];
  readonly papers: readonly string[];
  readonly latestPapers: readonly string[];
}

function answersFor(random: Random, position: number, total: number, today: boolean): number {
  if (position === 0) return between(random, 18, 30);
  if (today) return between(random, 14, 28);
  if (position === total - 2) return between(random, 55, 80);
  const roll = random();
  const base = roll < 0.2 ? between(random, 12, 24) : roll < 0.75 ? between(random, 28, 48) : between(random, 50, 75);
  return Math.round(base * (0.85 + (0.4 * position) / total));
}

function sessionTimes(random: Random, date: Date, answers: number, now: number): number[] {
  const at = (from: number, to: number) => date.setHours(0, between(random, from, to));
  if (localDay(date) === localDay(new Date(now))) {
    // Leave room for the final study block, timed paper and review even on a morning run.
    return [Math.min(at(430, 470), now - 2 * 60 * 60_000)];
  }
  if (answers > 50 && random() < 0.6) return [at(570, 660), at(960, 1140)];
  return [[0, 6].includes(date.getDay()) ? at(600, 870) : at(1020, 1230)];
}

export function studyDays(input: PlanInput, random: Random): StudyDay[] {
  const { days, lectures, now } = input;
  const today = localDay(new Date(now));
  const last = new Date(now).getHours() < 8 ? -1 : 0;
  const middle = Math.floor(days / 2);
  const off = [between(random, 2, days < 10 ? days - 3 : middle - 1)];
  if (days >= 10) off.push(between(random, middle + 1, days - 3));
  const plan: StudyDay[] = [];
  for (let position = 0; position < days; position += 1) {
    if (off.includes(position)) continue;
    const date = calendarDate(today, last + position - days + 1);
    const day = localDay(date);
    const answers = answersFor(random, position, days, day === today);
    const times = sessionTimes(random, date, answers, now);
    const unlocked = Math.ceil((lectures.length * (position + 1)) / Math.ceil(days / 2));
    const scope =
      unlocked >= lectures.length
        ? {}
        : { lectures: lectures.slice(0, unlocked), origins: ["generated", "lecture", "recording"] };
    const form = Math.max(-0.1, Math.min(0.1, (random() + random() + random() - 1.5) * 0.1));
    const sessions = times.map((at, index) => {
      const count = Math.floor(answers / times.length) + Number(index < answers % times.length);
      return { at, steps: studySteps(random, count, scope, index === 0 ? input.papers : []) };
    });
    plan.push({ day, progress: position / (days - 1), form, scope, sessions });
  }
  return plan;
}

function studySteps(random: Random, count: number, scope: Scope, papers: readonly string[]): Step[] {
  const steps: Step[] = [];
  const paper = !scope.lectures && count >= 25 && random() < 0.4 && pick(random, papers);
  if (paper) {
    const drill = between(random, 10, 18);
    steps.push({ count: drill, scope: { papers: [paper] } });
    count -= drill;
  }
  const first = between(random, count / 3, (2 * count) / 3);
  steps.push({ count: first, scope });
  if (random() < 0.3) steps.push("park");
  steps.push({ count: count - first, scope });
  return steps;
}
