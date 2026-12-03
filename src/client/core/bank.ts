// The active question bank, indexed once for the study rules, the filters and the storage keys.
import type { Variants } from "./bank-schema.ts";
import { calendarDate, localDay } from "./dates.ts";
import { bankIdentity, questionSignatures } from "./fingerprint.ts";
import type { Bank, Question } from "./types.ts";

export interface BankIndex {
  /** The bank as loaded; its revision is the fingerprint of exactly this object. */
  readonly bank: Bank;
  /** An imported bank rather than the course's own. */
  readonly custom: boolean;
  /** The course's bank id: only this bank keeps aliased signatures, sampling and filters across revisions. */
  readonly isCourseBank: boolean;
  readonly questions: readonly Question[];
  readonly byId: ReadonlyMap<string, Question>;
  /** Lecture numbers as strings, ascending. */
  readonly lectureValues: readonly string[];
  /** Exam paper codes of the originals, sorted. */
  readonly paperValues: readonly string[];
  /** The exam day, or null for a bank without one. */
  readonly deadline: string | null;
  /** The day before the exam: new cards are scheduled no later than this. */
  readonly consolidationDay: string | null;
  readonly variants: Variants;
  /** Question id → signature; progress is kept only while the signature stays the same. */
  readonly signatures: Readonly<Record<string, string>>;
  readonly revision: string;
  /** The id under which the review schedule syncs, chosen not to collide with any question id. */
  readonly reviewSettingsRecordId: string;
}

export interface BankSource {
  readonly bank: Bank;
  readonly custom: boolean;
  readonly variants: Variants;
}

export interface CourseBank {
  readonly id: string;
  /** Signature → the earlier signature whose progress it keeps. */
  readonly aliases: Readonly<Record<string, string>> | undefined;
}

export const noVariants: Variants = new Map();

function settingsRecordId(byId: ReadonlyMap<string, Question>): string {
  let id = "@study/review-settings";
  while (byId.has(id)) id += "~";
  return id;
}

export function createBankIndex({ bank, custom, variants }: BankSource, course: CourseBank): BankIndex {
  const { questions } = bank;
  const byId = new Map(questions.map(question => [question.id, question]));
  const isCourseBank = bank.id === course.id;
  const deadline = bank.examDate ?? null;
  return {
    bank,
    custom,
    isCourseBank,
    questions,
    byId,
    lectureValues: [...new Set(questions.map(question => String(question.lecture)))].sort(
      (a, b) => Number(a) - Number(b)
    ),
    paperValues: [
      ...new Set(
        questions.flatMap(question => (question.kind === "original" && question.paper ? [question.paper] : []))
      )
    ].sort(),
    deadline,
    consolidationDay: deadline ? localDay(calendarDate(deadline, -1)) : null,
    variants,
    signatures: questionSignatures(questions, isCourseBank ? course.aliases : undefined),
    revision: bankIdentity(bank),
    reviewSettingsRecordId: settingsRecordId(byId)
  };
}
