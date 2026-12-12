import type { Card } from "../e2e/fixtures.ts";
import { pick, seededRandom, type StudyDay } from "./plan.ts";

export type Learner = ReturnType<typeof createLearner>;

export function createLearner(seed: number) {
  const random = seededRandom(seed ^ 0x5bd1e995);
  const lectures = new Map<number, number>();
  const cards = new Map<string, number>();
  const memory = new Map<string, { right: number; lastRight: boolean }>();
  let progress = 0;
  let form = 0;
  let answered = 0;

  function chance({ id, question }: Card, kind: "study" | "retry" | "exam") {
    const { lecture } = question;
    if (!lectures.has(lecture)) lectures.set(lecture, (random() - 0.5) * 0.16);
    if (!cards.has(id)) cards.set(id, (random() - 0.5) * 0.24);
    const difficulty = (lectures.get(lecture) ?? 0) + (cards.get(id) ?? 0);
    const card = memory.get(id);
    if (kind === "exam") {
      const known = card ? 0.04 + 0.02 * Math.min(card.right, 3) : 0;
      const skill = 0.52 + 0.36 * progress + 0.6 * form;
      return Math.min(0.95, Math.max(0.2, skill + known - difficulty / 2));
    }
    const recall = card ? 0.1 + 0.04 * Math.min(card.right, 4) - (card.lastRight ? 0 : 0.08) : 0;
    const skill = 0.48 + 0.32 * progress + form + (kind === "retry" ? 0.1 : 0);
    const fatigue = Math.max(0, answered - 35) * 0.002;
    answered += 1;
    return Math.min(0.96, Math.max(0.12, skill + recall - difficulty - fatigue));
  }

  return {
    random,
    chance,
    startSession(day: StudyDay) {
      progress = day.progress;
      form = day.form;
      answered = 0;
    },
    remember(id: string, correct: boolean) {
      memory.set(id, { right: (memory.get(id)?.right ?? 0) + Number(correct), lastRight: correct });
    },
    option({ answer, options }: Card, correct: boolean) {
      if (answer !== null && correct) return answer;
      return (
        pick(
          random,
          options.map((_, i) => i).filter(i => i !== answer)
        ) ?? 0
      );
    }
  };
}
