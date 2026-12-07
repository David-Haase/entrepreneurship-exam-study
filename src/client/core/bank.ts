import type { CourseMeta } from "../../shared/course.ts";
import { safeRelativePath, type Variants } from "./bank-schema.ts";
import { calendarDate, localDay } from "./dates.ts";
import { bankIdentity, questionSignatures } from "./fingerprint.ts";
import type { Bank, Question, QuestionFormat } from "./types.ts";

export interface BankIndex {
  readonly bank: Bank;
  readonly custom: boolean;
  readonly isCourseBank: boolean;
  readonly questions: readonly Question[];
  readonly byId: ReadonlyMap<string, Question>;
  readonly lectureValues: readonly string[];
  readonly paperValues: readonly string[];
  readonly deadline: string | null;
  readonly consolidationDay: string | null;
  readonly variants: Variants;
  readonly signatures: Readonly<Record<string, string>>;
  readonly revision: string;
  readonly optionalPapersIncluded?: boolean;
}

export interface BankSource {
  readonly bank: Bank;
  readonly custom: boolean;
  readonly variants: Variants;
}

export interface CourseBank {
  readonly bankId: string;
  readonly examDate: string | null;
}

export const noVariants: Variants = new Map();

function indexQuestions(
  questions: readonly Question[]
): Pick<BankIndex, "questions" | "byId" | "lectureValues" | "paperValues"> {
  return {
    questions,
    byId: new Map(questions.map(question => [question.id, question])),
    lectureValues: [...new Set(questions.map(question => String(question.lecture)))].sort(
      (a, b) => Number(a) - Number(b)
    ),
    paperValues: [
      ...new Set(
        questions.flatMap(question => (question.kind === "original" && question.paper ? [question.paper] : []))
      )
    ].sort()
  };
}

export function createBankIndex({ bank, custom, variants }: BankSource, course: CourseBank): BankIndex {
  const deadline = course.examDate;
  return {
    bank,
    custom,
    isCourseBank: bank.id === course.bankId,
    ...indexQuestions(bank.questions),
    deadline,
    consolidationDay: deadline ? localDay(calendarDate(deadline, -1)) : null,
    variants,
    signatures: questionSignatures(bank.questions),
    revision: bankIdentity(bank)
  };
}

export function studyBankFor(bank: BankIndex, optionalPapers: readonly string[], include: boolean): BankIndex {
  if (bank.custom || optionalPapers.length === 0) return bank;
  const questions = bank.questions.filter(question => !question.paper || !optionalPapers.includes(question.paper));
  if (questions.length === bank.questions.length) return bank;
  return include
    ? { ...bank, optionalPapersIncluded: true }
    : { ...bank, ...indexQuestions(questions), optionalPapersIncluded: false };
}

export function questionFormat(question: Question): QuestionFormat {
  if (question.options.length === 0) {
    return { kind: "free-response", selfAssess: Boolean(question.selfAssess) };
  }
  return { kind: "choice", options: question.options, answer: question.answer };
}

export function isUnscored(question: Pick<Question, "ungraded">): boolean {
  return Boolean(question.ungraded);
}

export function isProgressQuestion(question: Pick<Question, "ungraded">): boolean {
  return !isUnscored(question);
}

export function sourcePath(
  course: Pick<CourseMeta, "sourceFiles">,
  group: "slides" | "papers",
  id: string | number,
  fallback: string
): string | null {
  const candidate = course.sourceFiles[group][String(id)] || fallback;
  return safeRelativePath(candidate) ? candidate : null;
}
