/**
 * A seeded study plan for a believable learner whose last session ends before `now`. The same seed, day count and
 * date give the same plan. Times are Berlin local time, like the browser context.
 */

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

const zone = "Europe/Berlin";
const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: zone,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit"
});

const partsAt = (time: number) =>
  Object.fromEntries(clockFormat.formatToParts(new Date(time)).map(part => [part.type, part.value]));

/** The Berlin calendar date as YYYY-MM-DD, independent of the runtime's locale data. */
export function berlinDay(time: number): string {
  const parts = partsAt(time);
  return `${String(parts["year"])}-${String(parts["month"])}-${String(parts["day"])}`;
}

function offsetAt(time: number): number {
  const parts = partsAt(time);
  const local = Date.UTC(
    Number(parts["year"]),
    Number(parts["month"]) - 1,
    Number(parts["day"]),
    Number(parts["hour"]),
    Number(parts["minute"]),
    Number(parts["second"])
  );
  return local - (time - (time % 1000));
}

/** The instant `minutes` after local midnight on `day`. */
export function berlinTime(day: string, minutes: number): number {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const naive = Date.UTC(year, month - 1, date, 0, minutes);
  return naive - offsetAt(naive - offsetAt(naive));
}

const addDays = (day: string, days: number) => berlinDay(berlinTime(day, 12 * 60) + days * 86_400_000);
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

export interface Scope {
  readonly lectures?: readonly string[];
  readonly origins?: readonly string[];
  readonly papers?: readonly string[];
}

export type Feature =
  | "open-sources"
  | "recordings"
  | "pause-reviews"
  | "include-latest"
  | "review-schedule"
  | "progress-review"
  | "unpark"
  | "shuffle-order"
  | "queue-tomorrow";

export type ChartView = "today" | "week" | "activity" | "exams";

export type Step =
  | { readonly kind: "study"; readonly count: number; readonly scope: Scope }
  | { readonly kind: "park" }
  | { readonly kind: "feature"; readonly feature: Feature }
  | { readonly kind: "charts"; readonly views: readonly ChartView[] }
  | { readonly kind: "build-exam"; readonly minutes: number; readonly scope: Scope; readonly random: boolean }
  | { readonly kind: "past-exam"; readonly paper: string; readonly unanswered: number };

export interface Session {
  readonly at: number;
  readonly steps: Step[];
}

export interface StudyDay {
  readonly day: string;
  /** Calendar index; days off leave gaps. */
  readonly position: number;
  /** Calendar position from 0 (first day) to 1 (last day). */
  readonly progress: number;
  /** How well this day goes, added to every answer's chance of being right. */
  readonly form: number;
  /** Planned Study answers for the day. */
  readonly answers: number;
  readonly lectures: readonly string[];
  readonly sessions: Session[];
}

export interface PlanInput {
  readonly seed: number;
  readonly days: number;
  readonly now: number;
  /** Lecture filter values in course order. */
  readonly lectures: readonly string[];
  readonly papers: readonly string[];
  readonly latestPapers: readonly string[];
}

export const studyOrigins = ["generated", "lecture", "recording"];

/** Ends today when this morning's session is safely over, otherwise yesterday. */
function calendar(input: PlanInput): string[] {
  const today = berlinDay(input.now);
  const sinceMidnight = (input.now - berlinTime(today, 0)) / 60_000;
  const last = sinceMidnight >= 11 * 60 ? today : addDays(today, -1);
  return Array.from({ length: input.days }, (_, index) => addDays(last, index - input.days + 1));
}

function offDays(random: Random, count: number): Set<number> {
  const off = new Set<number>();
  const wanted = count >= 10 ? 2 : count >= 7 ? 1 : 0;
  for (let attempt = 0; off.size < wanted && attempt < 50; attempt += 1) {
    const index = between(random, 2, count - 3);
    if (!off.has(index - 1) && !off.has(index + 1)) off.add(index);
  }
  return off;
}

function answersFor(random: Random, position: number, total: number, today: boolean): number {
  if (position === 0) return between(random, 18, 30);
  if (today) return between(random, 14, 28);
  if (position === total - 2) return between(random, 55, 80);
  const roll = random();
  const base = roll < 0.2 ? between(random, 12, 24) : roll < 0.75 ? between(random, 28, 48) : between(random, 50, 75);
  return Math.round(base * (0.85 + (0.4 * position) / total));
}

function sessionTimes(random: Random, day: string, today: boolean, split: boolean): number[] {
  if (today) return [berlinTime(day, between(random, 7 * 60 + 10, 7 * 60 + 50))];
  if (split) {
    return [between(random, 9 * 60 + 30, 11 * 60), between(random, 16 * 60, 19 * 60)].map(at => berlinTime(day, at));
  }
  const weekend = [0, 6].includes(weekday(day));
  return [berlinTime(day, weekend ? between(random, 10 * 60, 14 * 60 + 30) : between(random, 17 * 60, 20 * 60 + 30))];
}

const dayForm = (random: Random) => Math.max(-0.1, Math.min(0.1, (random() + random() + random() - 1.5) * 0.1));

/** The learner works through the lectures in the first half of the plan. */
function unlockedLectures(lectures: readonly string[], position: number, total: number): string[] {
  const span = Math.max(1, Math.round(total * 0.5));
  return lectures.slice(0, Math.max(1, Math.ceil(lectures.length * Math.min(1, (position + 1) / span))));
}

export function studyDays(input: PlanInput, random: Random): StudyDay[] {
  const days = calendar(input);
  const off = offDays(random, days.length);
  const today = berlinDay(input.now);
  return days.flatMap((day, position): StudyDay[] => {
    if (off.has(position)) return [];
    const answers = answersFor(random, position, days.length, day === today);
    const times = sessionTimes(random, day, day === today, answers > 50 && random() < 0.6);
    return [
      {
        day,
        position,
        progress: position / Math.max(1, days.length - 1),
        form: dayForm(random),
        answers,
        lectures: unlockedLectures(input.lectures, position, days.length),
        sessions: times.map(at => ({ at, steps: [] }))
      }
    ];
  });
}

export const allLecturesOpen = (day: StudyDay, input: PlanInput) => day.lectures.length === input.lectures.length;

export function studyScope(day: StudyDay, input: PlanInput): Scope {
  return allLecturesOpen(day, input) ? {} : { lectures: day.lectures, origins: studyOrigins };
}

/** Splits the day's answers over its sessions, with an occasional park and past-paper drill. */
export function addStudy(day: StudyDay, input: PlanInput, random: Random): void {
  const scope = studyScope(day, input);
  day.sessions.forEach((session, index) => {
    let left = Math.round(day.answers / day.sessions.length);
    if (index === 0 && left >= 25 && allLecturesOpen(day, input) && random() < 0.4) {
      const drill = between(random, 10, 18);
      session.steps.push({ kind: "study", count: drill, scope: { papers: [pick(random, input.papers) ?? ""] } });
      left -= drill;
    }
    const first = between(random, Math.floor(left / 3), Math.ceil((2 * left) / 3));
    session.steps.push({ kind: "study", count: first, scope });
    if (random() < 0.3) session.steps.push({ kind: "park" });
    session.steps.push({ kind: "study", count: Math.max(0, left - first), scope });
  });
}
