import { questionFormat, type BankIndex } from "./bank.ts";
import { lectureDisplayName, originText, plural, type CourseLabels } from "./labels.ts";
import { compareLectures, lecturePage } from "./queue.ts";
import type { Bank, DeepReadonly, ParkedSort, ProgressRecord, Question, QuestionKind } from "./types.ts";

export interface ParkedFilter {
  readonly query: string;
  readonly origin: "all" | QuestionKind;
  readonly sort: ParkedSort;
}

export interface ParkedRowView {
  readonly id: string;
  readonly stem: string;
  readonly meta: string;
}

export interface ParkedSelection {
  readonly rows: readonly ParkedRowView[];
  readonly total: number;
  readonly summaryText: string;
}

type ReadonlyRecord = DeepReadonly<ProgressRecord>;
type ReadonlyRecords = Readonly<Record<string, ReadonlyRecord | undefined>>;

interface ParkedEntry {
  readonly question: Question;
  readonly source: string;
  readonly lecture: string;
  readonly format: string;
  readonly parkedAt: number;
  readonly attempts: number;
}

const mostRecentlyParked = (left: ParkedEntry, right: ParkedEntry) => right.parkedAt - left.parkedAt;

const parkedComparators: Readonly<Record<ParkedSort, (left: ParkedEntry, right: ParkedEntry) => number>> = {
  recent: mostRecentlyParked,
  oldest: (left, right) => left.parkedAt - right.parkedAt,
  lecture: (left, right) =>
    compareLectures(left.question, right.question) || lecturePage(left.question) - lecturePage(right.question),
  attempts: (left, right) => right.attempts - left.attempts
};

function parkedSummaryText(matched: number, total: number): string {
  if (!total) return "Park a question in Study to find it here.";
  if (!matched) return `No matches among ${String(total)} parked ${plural(total, "question")}.`;
  const prefix = matched < total ? `${String(matched)} of ` : "";
  return `${prefix}${String(total)} parked ${plural(total, "question")}`;
}

function buildParkedEntry(
  question: Question,
  record: ReadonlyRecord,
  context: {
    readonly bank: Pick<Bank, "lectureNames">;
    readonly course: CourseLabels;
    readonly terms: readonly string[];
  }
): ParkedEntry | null {
  const lecture = question.lecture > 0 ? `Lecture ${String(question.lecture)}` : "Historical material";
  const format = questionFormat(question).kind === "free-response" ? "Written response" : "Multiple choice";
  const source = originText(question, context.course);
  const lectureName = lectureDisplayName(context.bank, context.course, question.lecture);
  const text = `${question.stem} ${question.concept || ""} ${source} ${lecture} ${lectureName} ${format}`.toLowerCase();
  if (!context.terms.every(term => text.includes(term))) return null;
  const parkedAt = record.syncParkedAt || record.syncReviewedAt || Date.parse(record.firstSeen || "") || 0;
  return { question, source, lecture, format, parkedAt, attempts: record.recallAttempts || 0 };
}

export function selectParked(
  bank: Pick<BankIndex, "bank" | "questions">,
  records: ReadonlyRecords,
  options: { readonly course: CourseLabels; readonly filter: ParkedFilter }
): ParkedSelection {
  const { course, filter } = options;
  const terms = filter.query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const entryContext = { bank: bank.bank, course, terms };
  const entries: ParkedEntry[] = [];
  let total = 0;
  for (const question of bank.questions) {
    const record = records[question.id];
    if (!record?.parked) continue;
    total += 1;
    if (filter.origin !== "all" && filter.origin !== question.kind) continue;
    const entry = buildParkedEntry(question, record, entryContext);
    if (entry) entries.push(entry);
  }
  const compare = parkedComparators[filter.sort];
  entries.sort((left, right) => compare(left, right) || mostRecentlyParked(left, right));
  const rows: ParkedRowView[] = entries.map(({ question, source, lecture, format }) => ({
    id: question.id,
    stem: question.stem,
    meta: `${source} · ${lecture} · ${format}`
  }));
  return { rows, total, summaryText: parkedSummaryText(rows.length, total) };
}
