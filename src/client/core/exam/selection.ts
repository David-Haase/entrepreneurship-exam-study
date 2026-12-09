import { maxExamOptions } from "../../../shared/exams.ts";
import { isProgressQuestion, type BankIndex, type QuestionTest } from "../bank.ts";
import {
  nextSampleForRecord,
  sampleCountFor,
  sampleQuestion,
  samplingEnabledFor,
  startingSampleFor,
  shuffle,
  shuffleOptionOrder
} from "../card.ts";
import { lectureFilterLabel, originFilterLabels, paperDisplayName, plural, type CourseLabels } from "../labels.ts";
import type { Question, QuestionKind, Random, ReadonlyRecords, SamplingPreferences } from "../types.ts";
import { examItemSignature, type ActiveExam, type ActiveExamItem } from "./session.ts";

export const examMinutes = [15, 30, 45, 60, 90] as const;
export const examVariantModes = ["original", "random", "study"] as const;
type ExamVariantMode = (typeof examVariantModes)[number];

export interface ExamConfig {
  readonly minutes: number;
  readonly lectures: readonly string[];
  readonly origins: readonly QuestionKind[];
  readonly papers: readonly string[];
  readonly includeParked: boolean;
  readonly variantMode: ExamVariantMode;
}

export const defaultExamConfig: ExamConfig = {
  minutes: 60,
  lectures: [],
  origins: [],
  papers: [],
  includeParked: false,
  variantMode: "original"
};

/** The Settings choices that shape exams. */
export interface ExamScope {
  /** Questions hidden in Settings: exams skip them and a whole past paper keeps them unscored. */
  readonly hidden: QuestionTest;
  /** The questions the historical-questions setting governs, whether it is on or off. */
  readonly historical: QuestionTest;
  readonly historicalIncluded: boolean;
}

export interface ExamDraw {
  readonly id: string;
  readonly now: number;
  readonly records: ReadonlyRecords;
  readonly sampling: SamplingPreferences;
  readonly random: Random;
  readonly course: CourseLabels;
  readonly scope: ExamScope;
}

const paceQuestions = 35;
const paceMinutes = 60;

/** Keeps the pace of the real exam: 35 questions in 60 minutes. */
export function examQuestionCount(minutes: number): number {
  return Math.max(1, Math.round((minutes * paceQuestions) / paceMinutes));
}

export function examMinutesFor(count: number): number {
  return Math.max(1, Math.round((count * paceMinutes) / paceQuestions));
}

export function isExamQuestion(question: Question): boolean {
  const { options, answer } = question;
  return options.length >= 2 && options.length <= maxExamOptions && answer !== null && isProgressQuestion(question);
}

const matches = (selected: readonly string[], value: string) => selected.length === 0 || selected.includes(value);

function inScope(question: Question, config: ExamConfig): boolean {
  const { paper = "" } = question;
  return (
    matches(config.lectures, String(question.lecture)) &&
    matches(config.origins, question.kind) &&
    (config.papers.length === 0 || (question.kind === "original" && config.papers.includes(paper)))
  );
}

export function paperQuestions(bank: BankIndex, paper: string): Question[] {
  return bank.questions
    .filter(question => question.kind === "original" && question.paper === paper && isExamQuestion(question))
    .sort((a, b) => String(a.number ?? "").localeCompare(String(b.number ?? ""), undefined, { numeric: true }));
}

/** One past paper at its full length: it keeps the bank's paper order and its hidden questions. */
function isWholePaper(bank: BankIndex, config: ExamConfig): boolean {
  const [paper, ...others] = config.papers;
  if (paper === undefined || others.length) return false;
  return examQuestionCount(config.minutes) === paperQuestions(bank, paper).length;
}

export function examPool(bank: BankIndex, records: ReadonlyRecords, config: ExamConfig, scope: ExamScope): Question[] {
  const keepHidden = isWholePaper(bank, config);
  return bank.questions.filter(
    question =>
      isExamQuestion(question) &&
      (keepHidden || !scope.hidden(question)) &&
      (config.includeParked || !records[question.id]?.parked) &&
      inScope(question, config)
  );
}

function pickQuestions(pool: readonly Question[], bank: BankIndex, config: ExamConfig, random: Random) {
  return isWholePaper(bank, config) ? pool : shuffle(pool, random).slice(0, examQuestionCount(config.minutes));
}

function examSample(question: Question, bank: BankIndex, mode: ExamVariantMode, draw: ExamDraw): number {
  const count = sampleCountFor(question.id, bank.variants);
  if (count < 2 || mode === "original") return 0;
  if (mode === "random") return Math.floor(draw.random() * count) + 1;
  return samplingEnabledFor(question, draw.sampling)
    ? nextSampleForRecord(draw.records[question.id], count, startingSampleFor(count, draw.sampling))
    : 0;
}

export const optionOrders = ["original", "shuffled"] as const;
export type OptionOrder = (typeof optionOrders)[number];

export function examItemFor(
  question: Question,
  bank: BankIndex,
  sample: number,
  order: OptionOrder,
  random: Random
): ActiveExamItem {
  const { options } = sampleQuestion(question, bank.variants, sample);
  return {
    id: question.id,
    signature: examItemSignature(question, bank, sample),
    sample,
    optionOrder: order === "original" ? options.map((_, index) => index) : shuffleOptionOrder(options, random),
    selected: null,
    flagged: false
  };
}

function examItem(question: Question, bank: BankIndex, config: ExamConfig, draw: ExamDraw): ActiveExamItem {
  return examItemFor(question, bank, examSample(question, bank, config.variantMode, draw), "shuffled", draw.random);
}

function scopeTitle(config: ExamConfig, course: CourseLabels): string {
  const [paper, ...otherPapers] = config.papers;
  if (paper !== undefined)
    return otherPapers.length ? `${String(config.papers.length)} exam papers` : paperDisplayName(course, paper);
  const [lecture, ...otherLectures] = config.lectures;
  if (lecture !== undefined)
    return otherLectures.length ? `${String(config.lectures.length)} lectures` : lectureFilterLabel(course, lecture);
  const [origin, ...otherOrigins] = config.origins;
  return origin !== undefined && otherOrigins.length === 0 ? originFilterLabels[origin] : "All questions";
}

/** A new running exam, or null when the filters leave fewer questions than the length needs. */
export function createExam(bank: BankIndex, config: ExamConfig, draw: ExamDraw): ActiveExam | null {
  const pool = examPool(bank, draw.records, config, draw.scope);
  const count = examQuestionCount(config.minutes);
  if (pool.length < count) return null;
  return {
    id: draw.id,
    bankRevision: bank.revision,
    label: `${scopeTitle(config, draw.course)} · ${String(count)} ${plural(count, "question")}`,
    durationSec: config.minutes * 60,
    elapsedMs: 0,
    runningSince: draw.now,
    index: 0,
    items: pickQuestions(pool, bank, config, draw.random).map(question => examItem(question, bank, config, draw))
  };
}
