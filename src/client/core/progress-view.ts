import { calendarDate, shortDayFormatter } from "./dates.ts";
import {
  historyResultLabel,
  lectureDisplayName,
  originText,
  plural,
  progressStatusLabels,
  progressStatusOrder,
  recallAccuracy,
  type CourseLabels
} from "./labels.ts";
import { compareLectures, lecturePage } from "./queue.ts";
import { hadIncorrectAnswer } from "./records.ts";
import { progressStatus, studyTotals, type ProgressStatus } from "./scheduling.ts";
import type { Bank, DeepReadonly, HistorySort, ProgressRecord, Question } from "./types.ts";

export const historyStatusFilters = [
  "seen",
  "all",
  "new",
  "learning",
  "due",
  "recalled",
  "parked",
  "ungraded"
] as const;
export type HistoryStatusFilter = (typeof historyStatusFilters)[number];

export interface HistoryFilter {
  readonly status: HistoryStatusFilter;
  readonly query: string;
  readonly wrongOnly: boolean;
  readonly sort: HistorySort;
}

export interface StatusCounts {
  readonly seen: number;
  readonly all: number;
  readonly new: number;
  readonly learning: number;
  readonly due: number;
  readonly recalled: number;
  readonly parked: number;
  readonly ungraded: number;
}

export interface StatusRingSegment {
  readonly status: ProgressStatus;
  readonly start: number;
  readonly end: number;
}

export interface StatusRingView {
  readonly segments: readonly StatusRingSegment[];
  readonly seenPercent: string;
}

export interface HistoryStatusOption {
  readonly value: HistoryStatusFilter;
  readonly label: string;
  readonly selected: boolean;
}

export interface HistoryRowView {
  readonly id: string;
  readonly stem: string;
  readonly seen: boolean;
  readonly status: ProgressStatus;
  readonly statusLabel: string;
  readonly originLabel: string;
  readonly detailText: string;
  readonly detailTitle: string | null;
}

export interface HistorySelection {
  readonly counts: StatusCounts;
  readonly ring: StatusRingView;
  readonly statusOptions: readonly HistoryStatusOption[];
  readonly rows: readonly HistoryRowView[];
  readonly countText: string;
}

export interface ProgressSummaryView {
  readonly seenText: string;
  readonly accuracyText: string;
  readonly accuracyTitle: string;
  readonly repeated: string;
  readonly recalled: string;
}

export interface LectureProgressRow {
  readonly title: string;
  readonly seen: string;
  readonly due: number;
  readonly accuracy: string;
}

type ReadonlyRecord = DeepReadonly<ProgressRecord>;
type ReadonlyRecords = Readonly<Record<string, ReadonlyRecord | undefined>>;

interface HistoryEntry {
  readonly question: Question;
  readonly record: ReadonlyRecord | undefined;
  readonly seen: boolean;
  readonly status: ProgressStatus;
  readonly reviewedAt: number;
  readonly attempts: number;
  readonly accuracy: number;
  readonly nextReview: string;
}

const reviewedMostRecently = (left: HistoryEntry, right: HistoryEntry) => right.reviewedAt - left.reviewedAt;

const historyComparators: Readonly<Record<HistorySort, (left: HistoryEntry, right: HistoryEntry) => number>> = {
  recent: reviewedMostRecently,
  "most-attempts": (left, right) => right.attempts - left.attempts,
  "fewest-attempts": (left, right) => left.attempts - right.attempts,
  accuracy: (left, right) => left.accuracy - right.accuracy,
  due: (left, right) => left.nextReview.localeCompare(right.nextReview),
  lecture: (left, right) =>
    compareLectures(left.question, right.question) || lecturePage(left.question) - lecturePage(right.question)
};

const statusOptionLabels: Readonly<Record<HistoryStatusFilter, string>> = {
  seen: "Seen",
  all: "All cards",
  ...progressStatusLabels
};

export function selectProgressSummary(
  cards: readonly Question[],
  records: ReadonlyRecords,
  day: string
): ProgressSummaryView {
  const stats = studyTotals(cards, records, day);
  return {
    seenText: `${String(stats.seen)} / ${String(cards.length)}`,
    accuracyText: recallAccuracy(stats),
    accuracyTitle: stats.attempts
      ? `${String(stats.correct)} of ${String(stats.attempts)} scored attempts correct`
      : "No scored attempts yet",
    repeated: String(stats.repeated),
    recalled: String(stats.recalled)
  };
}

export function selectLectureBreakdown(
  cards: readonly Question[],
  bank: Pick<Bank, "lectureNames">,
  records: ReadonlyRecords,
  options: { readonly day: string; readonly course: CourseLabels }
): readonly LectureProgressRow[] {
  const lectures = new Map<number, Question[]>();
  for (const question of cards) {
    const group = lectures.get(question.lecture) ?? [];
    group.push(question);
    lectures.set(question.lecture, group);
  }
  if (lectures.size < 2) return [];
  const ordered = [...lectures].sort(([left], [right]) => (left || Infinity) - (right || Infinity));
  return ordered.map(([lecture, group]) => {
    const stats = studyTotals(group, records, options.day);
    return {
      title: lectureDisplayName(bank, options.course, lecture),
      seen: `${String(stats.seen)}/${String(group.length)}`,
      due: stats.due,
      accuracy: recallAccuracy(stats)
    };
  });
}

export function computeStatusRing(counts: StatusCounts): StatusRingView {
  let cumulative = 0;
  const segments: StatusRingSegment[] = [];
  for (const status of progressStatusOrder) {
    const count = counts[status];
    if (!count || !counts.all) continue;
    const start = (cumulative / counts.all) * 100;
    cumulative += count;
    const end = (cumulative / counts.all) * 100;
    segments.push({ status, start, end });
  }
  const seenPercent = counts.all ? `${String(Math.round((counts.seen / counts.all) * 100))}%` : "—";
  return { segments, seenPercent };
}

function historyMatches(
  question: Question,
  state: { readonly seen: boolean; readonly status: ProgressStatus; readonly record: ReadonlyRecord | undefined },
  filter: { readonly status: HistoryStatusFilter; readonly query: string; readonly wrongOnly: boolean },
  course: CourseLabels
): boolean {
  if (filter.status === "seen" ? !state.seen : filter.status !== "all" && filter.status !== state.status) return false;
  if (filter.wrongOnly && !hadIncorrectAnswer(state.record)) return false;
  if (!filter.query) return true;
  const searchable = `${question.stem} ${question.concept || ""} ${originText(question, course)}`.toLowerCase();
  return searchable.includes(filter.query);
}

function reviewedTimestamp(record: ReadonlyRecord | undefined): number {
  if (!record) return 0;
  if (record.syncReviewedAt) return record.syncReviewedAt;
  return Date.parse(record.lastReviewed || record.firstSeen || "") || 0;
}

function nextReviewDate(record: ReadonlyRecord | undefined, status: ProgressStatus, day: string): string {
  if (status === "due") return day;
  if (record?.parked) return "9999-12-31";
  return record?.due || "9999-12-31";
}

function buildHistoryEntry(
  question: Question,
  state: { readonly record: ReadonlyRecord | undefined; readonly seen: boolean; readonly status: ProgressStatus },
  day: string
): HistoryEntry {
  const { record, seen, status } = state;
  const attempts = record?.recallAttempts || 0;
  const accuracy = attempts ? (record?.recallCorrect || 0) / attempts : Infinity;
  return {
    question,
    record,
    seen,
    status,
    reviewedAt: reviewedTimestamp(record),
    attempts,
    accuracy,
    nextReview: nextReviewDate(record, status, day)
  };
}

function historyRowDetail(entry: HistoryEntry, sort: HistorySort): { text: string; title: string | null } {
  const { question, record, attempts, nextReview } = entry;
  if (sort === "accuracy" && attempts) {
    return { text: `${String(record?.recallCorrect || 0)}/${String(attempts)} correct`, title: null };
  }
  if (sort === "due" && nextReview !== "9999-12-31") {
    return { text: shortDayFormatter.format(calendarDate(nextReview)), title: "Next review" };
  }
  if (sort === "lecture" && question.lecture > 0) {
    return { text: `Lecture ${String(question.lecture)}`, title: null };
  }
  return { text: `${String(attempts)} ${plural(attempts, "attempt")}`, title: null };
}

function toHistoryRow(entry: HistoryEntry, sort: HistorySort, course: CourseLabels): HistoryRowView {
  const { question, record, seen, status } = entry;
  const origin = originText(question, course);
  const detail = historyRowDetail(entry, sort);
  return {
    id: question.id,
    stem: question.stem,
    seen,
    status,
    statusLabel: progressStatusLabels[status],
    originLabel: record?.lastResult ? `${origin} · ${historyResultLabel(record)}` : origin,
    detailText: detail.text,
    detailTitle: detail.title
  };
}

function historyCountText(
  count: number,
  counts: StatusCounts,
  filter: { readonly status: HistoryStatusFilter; readonly query: string; readonly wrongOnly: boolean }
): string {
  if (count) return `${String(count)} ${plural(count, "question")}`;
  if (filter.status === "seen" && !filter.query && !filter.wrongOnly && !counts.seen) {
    return "Questions you work through will appear here.";
  }
  return "No questions match these filters.";
}

export function selectHistory(
  cards: readonly Question[],
  records: ReadonlyRecords,
  options: { readonly day: string; readonly course: CourseLabels; readonly filter: HistoryFilter }
): HistorySelection {
  const { day, course, filter } = options;
  const query = filter.query.trim().toLowerCase();
  const normalizedFilter = { status: filter.status, query, wrongOnly: filter.wrongOnly };
  const counts = { seen: 0, all: cards.length, new: 0, learning: 0, due: 0, recalled: 0, parked: 0, ungraded: 0 };
  const matching: HistoryEntry[] = [];
  for (const question of cards) {
    const record = records[question.id];
    const seen = Boolean(record?.firstSeen);
    const status = progressStatus(question, record, day);
    counts[status] += 1;
    if (seen) counts.seen += 1;
    if (!historyMatches(question, { seen, status, record }, normalizedFilter, course)) continue;
    matching.push(buildHistoryEntry(question, { record, seen, status }, day));
  }
  const compare = historyComparators[filter.sort];
  matching.sort((left, right) => compare(left, right) || reviewedMostRecently(left, right));
  const statusOptions = historyStatusFilters.map(value => ({
    value,
    label: `${statusOptionLabels[value]} (${String(counts[value])})`,
    selected: value === filter.status
  }));
  const rows = matching.map(entry => toHistoryRow(entry, filter.sort, course));
  return {
    counts,
    ring: computeStatusRing(counts),
    statusOptions,
    rows,
    countText: historyCountText(rows.length, counts, normalizedFilter)
  };
}
