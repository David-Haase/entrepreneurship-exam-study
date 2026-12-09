import type { BankIndex } from "../bank.ts";
import { paperDisplayName, plural } from "../labels.ts";
import type { Question } from "../types.ts";
import {
  examItemFor,
  examMinutesFor,
  isExamQuestion,
  type ExamDraw,
  type ExamScope,
  type OptionOrder
} from "./selection.ts";
import type { ActiveExam } from "./session.ts";

export interface PastExamConfig {
  readonly paper: string | null;
  /** Null follows the Settings switch for historical questions until the learner chooses. */
  readonly excludeHistorical: boolean | null;
  readonly optionOrder: OptionOrder;
}

export const defaultPastExamConfig: PastExamConfig = { paper: null, excludeHistorical: null, optionOrder: "original" };

/** Winter 2022/23 (W22) falls between Summer 2022 and Summer 2023. */
function paperAge(paper: string): number {
  const match = /^([SW])(\d{2})$/.exec(paper);
  return match ? Number(match[2]) * 2 + (match[1] === "W" ? 1 : 0) : -1;
}

/** The papers that can be taken as an exam, newest first. */
export function pastExamPapers(bank: BankIndex): string[] {
  const papers = bank.paperValues.filter(paper =>
    bank.questions.some(
      question => question.paper === paper && question.kind === "original" && isExamQuestion(question)
    )
  );
  return papers.sort((a, b) => paperAge(b) - paperAge(a) || a.localeCompare(b));
}

export function excludesHistorical(config: PastExamConfig, scope: ExamScope): boolean {
  return config.excludeHistorical ?? !scope.historicalIncluded;
}

/** The questions of one paper in the paper's own order. */
export function paperQuestions(bank: BankIndex, paper: string): Question[] {
  return bank.questions
    .filter(question => question.kind === "original" && question.paper === paper && isExamQuestion(question))
    .sort((a, b) => String(a.number ?? "").localeCompare(String(b.number ?? ""), undefined, { numeric: true }));
}

export function pastExamQuestions(bank: BankIndex, config: PastExamConfig, scope: ExamScope): Question[] {
  if (config.paper === null) return [];
  const exclude = excludesHistorical(config, scope);
  return paperQuestions(bank, config.paper).filter(question => !(exclude && scope.historical(question)));
}

/** One past paper in its own order, with the time the real exam's pace gives its questions. */
export function createPastExam(bank: BankIndex, config: PastExamConfig, draw: ExamDraw): ActiveExam | null {
  const { paper } = config;
  const questions = pastExamQuestions(bank, config, draw.scope);
  if (paper === null || questions.length === 0) return null;
  const count = questions.length;
  return {
    id: draw.id,
    bankRevision: bank.revision,
    label: `${paperDisplayName(draw.course, paper)} past exam · ${String(count)} ${plural(count, "question")}`,
    durationSec: examMinutesFor(count) * 60,
    elapsedMs: 0,
    runningSince: draw.now,
    index: 0,
    items: questions.map(question => examItemFor(question, bank, 0, config.optionOrder, draw.random))
  };
}
