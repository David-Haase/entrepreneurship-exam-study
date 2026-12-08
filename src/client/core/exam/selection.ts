import { maxExamOptions } from "../../../shared/exams.ts";
import { isProgressQuestion, type BankIndex } from "../bank.ts";
import {
  nextSampleForRecord,
  sampleCountFor,
  sampleQuestion,
  samplingEnabledFor,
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
  /** Includes the optional latest papers, which a paper filter can also select on its own. */
  readonly includeLatestExams: boolean;
  readonly includeParked: boolean;
  readonly variantMode: ExamVariantMode;
}

export const defaultExamConfig: ExamConfig = {
  minutes: 60,
  lectures: [],
  origins: [],
  papers: [],
  includeLatestExams: false,
  includeParked: false,
  variantMode: "original"
};

export interface ExamDraw {
  readonly id: string;
  readonly now: number;
  readonly records: ReadonlyRecords;
  readonly sampling: SamplingPreferences;
  readonly random: Random;
  readonly course: CourseLabels;
  readonly optionalPapers: readonly string[];
}

/** Keeps the pace of the real exam: 35 questions in 60 minutes. */
export function examQuestionCount(minutes: number): number {
  return Math.max(1, Math.round((minutes * 35) / 60));
}

export function isExamQuestion(question: Question): boolean {
  const { options, answer } = question;
  return options.length >= 2 && options.length <= maxExamOptions && answer !== null && isProgressQuestion(question);
}

const matches = (selected: readonly string[], value: string) => selected.length === 0 || selected.includes(value);

function inScope(question: Question, config: ExamConfig, optionalPapers: readonly string[]): boolean {
  const { paper = "" } = question;
  if (optionalPapers.includes(paper) && !config.includeLatestExams && !config.papers.includes(paper)) return false;
  return (
    matches(config.lectures, String(question.lecture)) &&
    matches(config.origins, question.kind) &&
    (config.papers.length === 0 || (question.kind === "original" && config.papers.includes(paper)))
  );
}

export function examPool(
  bank: BankIndex,
  records: ReadonlyRecords,
  config: ExamConfig,
  optionalPapers: readonly string[]
): Question[] {
  const optional = bank.custom ? [] : optionalPapers;
  return bank.questions.filter(
    question =>
      isExamQuestion(question) &&
      (config.includeParked || !records[question.id]?.parked) &&
      inScope(question, config, optional)
  );
}

/** A whole past paper keeps the bank's paper order; any other selection is a random sample. */
function pickQuestions(pool: readonly Question[], bank: BankIndex, config: ExamConfig, random: Random) {
  const count = examQuestionCount(config.minutes);
  const [paper] = config.papers;
  const paperSize = bank.questions.filter(q => q.kind === "original" && q.paper === paper && isExamQuestion(q)).length;
  return config.papers.length === 1 && count === paperSize ? pool : shuffle(pool, random).slice(0, count);
}

function examSample(question: Question, bank: BankIndex, mode: ExamVariantMode, draw: ExamDraw): number {
  const count = sampleCountFor(question.id, bank.variants);
  if (count < 2 || mode === "original") return 0;
  if (mode === "random") return Math.floor(draw.random() * count) + 1;
  return samplingEnabledFor(question, draw.sampling) ? nextSampleForRecord(draw.records[question.id], count) : 0;
}

function examItem(question: Question, bank: BankIndex, config: ExamConfig, draw: ExamDraw): ActiveExamItem {
  const sample = examSample(question, bank, config.variantMode, draw);
  const { options } = sampleQuestion(question, bank.variants, sample);
  return {
    id: question.id,
    signature: examItemSignature(question, bank, sample),
    sample,
    optionOrder: shuffleOptionOrder(options, draw.random),
    selected: null,
    flagged: false
  };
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
  const pool = examPool(bank, draw.records, config, draw.optionalPapers);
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
