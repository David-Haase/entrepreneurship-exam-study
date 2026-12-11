import {
  addStudy,
  allLecturesOpen,
  between,
  pick,
  seededRandom,
  studyDays,
  type ChartView,
  type Feature,
  type PlanInput,
  type Random,
  type Step,
  type StudyDay
} from "./plan.ts";

type Place = "start" | "middle" | "end";

function insert(day: StudyDay, step: Step, place: Place, session = 0): void {
  const steps = (day.sessions[session] ?? day.sessions[0])?.steps;
  if (!steps) return;
  if (place === "start") steps.unshift(step);
  else if (place === "end") steps.push(step);
  else steps.splice(Math.max(1, steps.findIndex(item => item.kind === "study") + 1), 0, step);
}

const feature = (name: Feature): Step => ({ kind: "feature", feature: name });

function shuffled<T>(random: Random, values: readonly T[]): T[] {
  return values
    .map(value => ({ value, order: random() }))
    .sort((a, b) => a.order - b.order)
    .map(({ value }) => value);
}

/** Each feature a viewer may ask about is used at least once, on a day where a learner would use it. */
function addFeatures(days: StudyDay[], input: PlanInput): void {
  const [first, , third] = days;
  const nth = (share: number) => days[Math.min(days.length - 1, Math.round((days.length - 1) * share))];
  if (first) {
    insert(first, feature("open-sources"), "middle");
    insert(first, { kind: "park" }, "middle");
  }
  if (third) insert(third, feature("recordings"), "end");
  const pause = nth(0.35);
  if (pause) insert(pause, feature("pause-reviews"), "middle");
  const opened = days.find(day => allLecturesOpen(day, input));
  if (opened) {
    insert(opened, feature("review-schedule"), "start");
    insert(opened, feature("include-latest"), "start");
  }
  const later = days.find(day => day.progress >= 0.6 && day !== opened);
  if (later) {
    for (const name of ["shuffle-order", "unpark", "progress-review"] as const) insert(later, feature(name), "start");
  }
  const beforeLast = days[days.length - 2];
  if (beforeLast) insert(beforeLast, feature("queue-tomorrow"), "end", beforeLast.sessions.length - 1);
}

interface ExamDeck {
  readonly random: Random;
  readonly input: PlanInput;
  readonly papers: string[];
  readonly latest: string[];
  taken: number;
  pastTaken: number;
  latestOpen: boolean;
}

function pastExam(deck: ExamDeck, paper: string): Step {
  const unanswered = deck.pastTaken === 0 ? between(deck.random, 1, 3) : deck.random() < 0.15 ? 1 : 0;
  deck.pastTaken += 1;
  return { kind: "past-exam", paper, unanswered };
}

/** The latest papers wait for the last two days; earlier past papers come up about two times in three. */
function nextPaper(deck: ExamDeck, final: boolean, last: boolean): string | undefined {
  const latest = deck.latestOpen && final && (last || deck.random() < 0.5) ? deck.latest.pop() : undefined;
  return latest ?? (deck.random() < 0.65 ? deck.papers.pop() : undefined);
}

function examFor(deck: ExamDeck, day: StudyDay, final: boolean, last: boolean): Step {
  const { random } = deck;
  if (deck.taken === 0) return { kind: "build-exam", minutes: 15, scope: { lectures: day.lectures }, random: false };
  if (!allLecturesOpen(day, deck.input)) {
    return { kind: "build-exam", minutes: 30, scope: { lectures: day.lectures }, random: false };
  }
  const paper = nextPaper(deck, final, last);
  if (paper) return pastExam(deck, paper);
  return { kind: "build-exam", minutes: pick(random, [30, 45]) ?? 30, scope: {}, random: random() < 0.6 };
}

function wantsExam(deck: ExamDeck, index: number, days: readonly StudyDay[]): boolean {
  const day = days[index];
  if (!day || index === 0) return false;
  const catchUp = deck.taken + days.length - index <= 5;
  if (catchUp || index >= days.length - 2 || (deck.taken === 0 && index >= 2)) return true;
  return deck.random() < (deck.taken === 0 ? 0.6 : 0.4 + 0.45 * day.progress);
}

function addExams(days: StudyDay[], input: PlanInput, random: Random): void {
  const deck: ExamDeck = {
    random,
    input,
    papers: shuffled(random, input.papers),
    latest: shuffled(random, input.latestPapers),
    taken: 0,
    pastTaken: 0,
    latestOpen: false
  };
  days.forEach((day, index) => {
    deck.latestOpen ||= allLecturesOpen(day, input);
    if (!wantsExam(deck, index, days)) return;
    const session = between(random, 0, day.sessions.length - 1);
    insert(
      day,
      examFor(deck, day, index >= days.length - 2, index === days.length - 1),
      random() < 0.5 ? "start" : "end",
      session
    );
    deck.taken += 1;
  });
}

const chartViews: readonly ChartView[] = ["today", "week", "activity", "exams"];

function addCharts(days: StudyDay[], random: Random): void {
  days.forEach((day, index) => {
    if (index === days.length - 1) {
      insert(day, { kind: "charts", views: ["today", "activity", "exams", "week"] }, "end", day.sessions.length - 1);
    } else if (random() < 0.4) {
      const views = shuffled(random, chartViews).slice(0, between(random, 1, 2));
      insert(day, { kind: "charts", views }, "end", day.sessions.length - 1);
    }
  });
}

export function createPlan(input: PlanInput): StudyDay[] {
  const random = seededRandom(input.seed);
  const days = studyDays(input, random);
  for (const day of days) addStudy(day, input, random);
  addFeatures(days, input);
  addExams(days, input, random);
  addCharts(days, random);
  return days;
}
