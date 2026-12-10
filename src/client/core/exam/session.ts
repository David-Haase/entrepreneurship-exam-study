import { boolean, count, decodeJson, nullable, object, refine, text } from "../../../shared/decode.ts";
import { examItemFields, examItems, type ExamAttempt } from "../../../shared/exams.ts";
import type { BankIndex } from "../bank.ts";
import { sampleQuestion } from "../card.ts";
import { bankIdentity } from "../fingerprint.ts";
import type { Question } from "../types.ts";

export interface ActiveExamItem {
  readonly id: string;
  readonly signature: string;
  readonly sample: number;
  readonly optionOrder: readonly number[];
  readonly selected: number | null;
  readonly flagged: boolean;
}

export interface ActiveExam {
  readonly id: string;
  readonly bankRevision: string;
  readonly label: string;
  readonly durationSec: number;
  /** Time spent before `runningSince`; the clock is paused while `runningSince` is null. */
  readonly elapsedMs: number;
  readonly runningSince: number | null;
  readonly index: number;
  readonly items: readonly ActiveExamItem[];
}

export type ExamTransition = (exam: ActiveExam, now: number) => ActiveExam;

export function createActiveExam(
  exam: Pick<ActiveExam, "id" | "bankRevision" | "label" | "durationSec" | "items">,
  now: number
): ActiveExam | null {
  const saved = decodeStoredExam({ ...exam, elapsedMs: 0, runningSince: now, index: 0 });
  return saved.ok ? saved.value : null;
}

/** Identifies the wording and answer key an item was asked with, so later bank edits are detected. */
export function examItemSignature(question: Question, bank: BankIndex, sample: number): string {
  return bankIdentity({ id: question.id, question: sampleQuestion(question, bank.variants, sample) });
}

/** The question as it was asked, or null when the bank no longer has that wording. */
export function examQuestion(
  item: Pick<ActiveExamItem, "id" | "signature" | "sample" | "optionOrder">,
  bank: BankIndex
): Question | null {
  const canonical = bank.byId.get(item.id);
  if (!canonical || examItemSignature(canonical, bank, item.sample) !== item.signature) return null;
  const question = sampleQuestion(canonical, bank.variants, item.sample);
  return question.options.length === item.optionOrder.length ? question : null;
}

const decodeStoredExam = refine(
  object(
    {
      id: text,
      bankRevision: text,
      label: text,
      durationSec: count,
      elapsedMs: count,
      runningSince: nullable(count),
      index: count,
      items: examItems(object({ ...examItemFields, flagged: boolean }, { extra: "reject" }))
    },
    { extra: "reject" }
  ),
  exam => exam.index < exam.items.length,
  "must show one of its questions"
);

/**
 * The saved exam if it still matches this bank. "variants-missing" marks an exam that needs the scenario variants,
 * which failed to load, so the caller keeps it for a reload instead of replacing it.
 */
export function readActiveExam(saved: string, bank: BankIndex): ActiveExam | "variants-missing" | null {
  const decoded = decodeJson(saved, decodeStoredExam);
  if (!decoded.ok || decoded.value.bankRevision !== bank.revision) return null;
  const exam = decoded.value;
  if (exam.items.every(item => examQuestion(item, bank))) return exam;
  const variantsMissing = !bank.custom && bank.variants.size === 0 && exam.items.some(item => item.sample > 1);
  return variantsMissing ? "variants-missing" : null;
}

function examElapsedMs(exam: ActiveExam, now: number): number {
  return exam.elapsedMs + (exam.runningSince === null ? 0 : Math.max(0, now - exam.runningSince));
}

export function examRemainingSec(exam: ActiveExam, now: number): number {
  return exam.durationSec - Math.floor(examElapsedMs(exam, now) / 1000);
}

export function answeredCount(exam: ActiveExam): number {
  return exam.items.filter(item => item.selected !== null).length;
}

export const pauseExam: ExamTransition = (exam, now) =>
  exam.runningSince === null ? exam : { ...exam, elapsedMs: examElapsedMs(exam, now), runningSince: null };

export const resumeExam: ExamTransition = (exam, now) =>
  exam.runningSince === null ? { ...exam, runningSince: now } : exam;

export function goToQuestion(exam: ActiveExam, index: number): ActiveExam {
  return index !== exam.index && index >= 0 && index < exam.items.length ? { ...exam, index } : exam;
}

function updateCurrentItem(exam: ActiveExam, update: (item: ActiveExamItem) => ActiveExamItem): ActiveExam {
  if (exam.runningSince === null) return exam;
  return { ...exam, items: exam.items.map((item, index) => (index === exam.index ? update(item) : item)) };
}

/** Another tab may have moved to a question without this option, which then keeps its answer. */
export function selectAnswer(exam: ActiveExam, option: number): ActiveExam {
  return updateCurrentItem(exam, item => (item.optionOrder.includes(option) ? { ...item, selected: option } : item));
}

export function toggleFlag(exam: ActiveExam): ActiveExam {
  return updateCurrentItem(exam, item => ({ ...item, flagged: !item.flagged }));
}

export function gradeExam(exam: ActiveExam, bank: BankIndex, now: number): ExamAttempt {
  return {
    id: exam.id,
    label: exam.label,
    completedAt: now,
    durationSec: exam.durationSec,
    elapsedSec: Math.floor(examElapsedMs(exam, now) / 1000),
    items: exam.items.map(item => {
      const { id, signature, sample, optionOrder, selected } = item;
      const correct = selected !== null && examQuestion(item, bank)?.answer === selected;
      return { id, signature, sample, optionOrder, selected, correct };
    })
  };
}

export function formatClock(seconds: number): string {
  const total = Math.abs(seconds);
  const clock = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  return seconds < 0 ? `+${clock}` : clock;
}
