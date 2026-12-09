import type { CourseMeta } from "../../shared/course.ts";
import { safeRelativePath, type Variants } from "./bank-schema.ts";
import { calendarDate, localDay } from "./dates.ts";
import { bankIdentity, questionSignatures } from "./fingerprint.ts";
import { questionKinds, type Bank, type Question, type QuestionFormat, type QuestionKind } from "./types.ts";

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
  readonly originValues: readonly QuestionKind[];
  readonly studyScope?: StudyScope;
}

export const studyScopeGroups = ["optionalPapers", "historical", "lectureQuestions"] as const;
export type StudyScopeGroup = (typeof studyScopeGroups)[number];
export type StudyScopeChoices = Readonly<Record<StudyScopeGroup, boolean>>;
/** Whether each group the study bank contains is included. Groups without questions are absent. */
export type StudyScope = Readonly<Partial<Record<StudyScopeGroup, boolean>>>;

export interface StudyScopeSource {
  readonly optionalPapers: readonly string[];
  readonly historicalLectures: readonly number[];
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
): Pick<BankIndex, "questions" | "byId" | "lectureValues" | "paperValues" | "originValues"> {
  return {
    questions,
    originValues: questionKinds.filter(kind => questions.some(question => question.kind === kind)),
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

export type QuestionTest = (question: Question) => boolean;

function studyScopeTests(bank: BankIndex, source: StudyScopeSource): Partial<Record<StudyScopeGroup, QuestionTest>> {
  const lectureQuestions: QuestionTest = question => question.kind === "lecture";
  if (bank.custom) return { lectureQuestions };
  return {
    optionalPapers: question => question.paper !== undefined && source.optionalPapers.includes(question.paper),
    historical: question => source.historicalLectures.includes(question.lecture),
    lectureQuestions
  };
}

export function studyBankFor(bank: BankIndex, source: StudyScopeSource, choices: StudyScopeChoices): BankIndex {
  const tests = studyScopeTests(bank, source);
  const scope: Partial<Record<StudyScopeGroup, boolean>> = {};
  const excluded: QuestionTest[] = [];
  for (const group of studyScopeGroups) {
    const test = tests[group];
    if (!test || !bank.questions.some(test)) continue;
    scope[group] = choices[group];
    if (!choices[group]) excluded.push(test);
  }
  if (Object.keys(scope).length === 0) return bank;
  if (excluded.length === 0) return { ...bank, studyScope: scope };
  const questions = bank.questions.filter(question => !excluded.some(test => test(question)));
  return { ...bank, ...indexQuestions(questions), studyScope: scope };
}

/** Matches the questions of one study-scope group, whether or not the choices include it. */
export function studyScopeGroupTest(bank: BankIndex, source: StudyScopeSource, group: StudyScopeGroup): QuestionTest {
  return studyScopeTests(bank, source)[group] ?? (() => false);
}

/** Matches questions in the given groups that the choices leave out. */
export function excludedByStudyScope(
  bank: BankIndex,
  source: StudyScopeSource,
  choices: StudyScopeChoices,
  groups: readonly StudyScopeGroup[]
): QuestionTest {
  const tests = studyScopeTests(bank, source);
  const excluded = groups.flatMap(group => {
    const test = tests[group];
    return test && !choices[group] ? [test] : [];
  });
  return question => excluded.some(test => test(question));
}

export function excludesStudyGroups(bank: Pick<BankIndex, "studyScope">): boolean {
  return Object.values(bank.studyScope ?? {}).includes(false);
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
