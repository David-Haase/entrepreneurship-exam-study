import { maxExamItems } from "../../../shared/exams.ts";
import type { BankIndex } from "../bank.ts";
import { paperDisplayName, plural } from "../labels.ts";
import {
  examItemFor,
  examMinutesFor,
  paperQuestions,
  type ExamDraw,
  type ExamScope,
  type OptionOrder
} from "./selection.ts";
import { createActiveExam, type ActiveExam } from "./session.ts";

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

/** Newest first. */
export function pastExamPapers(bank: BankIndex): string[] {
  return bank.paperValues
    .filter(paper => paperQuestions(bank, paper).length > 0)
    .sort((a, b) => paperAge(b) - paperAge(a) || a.localeCompare(b));
}

const questionNumberOrder = new Intl.Collator("en", { numeric: true });

export function planPastExam(bank: BankIndex, config: PastExamConfig, scope: ExamScope) {
  const paper = config.paper === null ? [] : paperQuestions(bank, config.paper);
  const historicalCount = paper.filter(scope.historical).length;
  const excludeHistorical = config.excludeHistorical ?? !scope.historicalIncluded;
  const questions = excludeHistorical ? paper.filter(question => !scope.historical(question)) : paper;
  const count = questions.length;
  const blocked = count === 0 ? "empty" : count > maxExamItems ? "too-long" : null;
  return { questions, historicalCount, excludeHistorical, minutes: examMinutesFor(count), blocked };
}

export function createPastExam(
  bank: BankIndex,
  config: PastExamConfig,
  draw: Pick<ExamDraw, "id" | "now" | "random" | "course" | "scope">
): ActiveExam | null {
  const { paper } = config;
  const { questions, minutes, blocked } = planPastExam(bank, config, draw.scope);
  if (paper === null || blocked) return null;
  const count = questions.length;
  questions.sort((a, b) => questionNumberOrder.compare(String(a.number ?? ""), String(b.number ?? "")));
  return createActiveExam(
    {
      id: draw.id,
      bankRevision: bank.revision,
      label: `${paperDisplayName(draw.course, paper)} past exam · ${String(count)} ${plural(count, "question")}`,
      durationSec: minutes * 60,
      items: questions.map(question => examItemFor(question, bank, 0, config.optionOrder, draw.random))
    },
    draw.now
  );
}
