import { seededRandom, type Random, type StudyDay } from "./plan.ts";

export type AttemptKind = "new" | "review" | "retry";

interface Memory {
  right: number;
  wrong: number;
  lastRight: boolean;
}

export interface Learner {
  readonly random: Random;
  startSession(day: StudyDay): void;
  /** The chance this learner answers the card correctly now. */
  chance(id: string, lecture: number, kind: AttemptKind): number;
  /** Exam scores follow the overall skill more than single cards, so they rise over the plan with daily dips. */
  examChance(id: string, lecture: number): number;
  remember(id: string, correct: boolean): void;
  seen(id: string): boolean;
}

function hash(text: string): number {
  let value = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) value = Math.imul(value ^ text.charCodeAt(index), 16_777_619);
  return (value >>> 0) / 4_294_967_296;
}

/**
 * Skill grows over the plan. Each day has its own form, lectures and cards differ in difficulty, cards answered
 * correctly before are easier, a recent miss makes a card harder, and long sessions get tiring.
 */
export function createLearner(seed: number): Learner {
  const random = seededRandom(seed ^ 0x5bd1e995);
  const lectureDifficulty = new Map<number, number>();
  const memory = new Map<string, Memory>();
  let day: StudyDay | undefined;
  let answered = 0;

  const difficulty = (lecture: number) => {
    if (!lectureDifficulty.has(lecture)) lectureDifficulty.set(lecture, (random() - 0.5) * 0.16);
    return lectureDifficulty.get(lecture) ?? 0;
  };
  const recall = (card: Memory | undefined) =>
    card ? 0.1 + 0.04 * Math.min(card.right, 4) - (card.lastRight ? 0 : 0.08) : 0;

  return {
    random,
    startSession(next) {
      day = next;
      answered = 0;
    },
    chance(id, lecture, kind) {
      const skill = 0.48 + 0.32 * (day?.progress ?? 0) + (day?.form ?? 0);
      const card = (hash(id) - 0.5) * 0.24 - difficulty(lecture) + recall(memory.get(id));
      const situation = kind === "retry" ? 0.1 : 0;
      const fatigue = Math.max(0, answered - 35) * 0.002;
      answered += 1;
      return Math.min(0.96, Math.max(0.12, skill + card + situation - fatigue));
    },
    examChance(id, lecture) {
      const skill = 0.52 + 0.36 * (day?.progress ?? 0) + 0.6 * (day?.form ?? 0);
      const card = memory.get(id);
      const known = card ? 0.04 + 0.02 * Math.min(card.right, 3) : 0;
      const difficultyShare = 0.5 * ((hash(id) - 0.5) * 0.24 - difficulty(lecture));
      return Math.min(0.95, Math.max(0.2, skill + known + difficultyShare));
    },
    remember(id, correct) {
      const card = memory.get(id) ?? { right: 0, wrong: 0, lastRight: false };
      if (correct) card.right += 1;
      else card.wrong += 1;
      card.lastRight = correct;
      memory.set(id, card);
    },
    seen: id => memory.has(id)
  };
}
