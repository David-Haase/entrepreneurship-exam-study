import { calendarDate, localDay, shortDayFormatter, timeFormatter, weekdayFormatter } from "./dates.ts";
import { chartViewTitles, plural, recallAccuracy } from "./labels.ts";
import { activityTypes, recallTrendDays } from "./records.ts";
import type { ActivityType, ChartView, DeepReadonly, ProgressRecord, Question } from "./types.ts";

export interface DayActivityStats {
  readonly day: string;
  readonly attempts: number;
  readonly correct: number;
  readonly cards: number;
  readonly new: number;
  readonly recall: number;
  readonly retry: number;
  readonly time?: number;
}

export type ChartPointDisplay =
  | { readonly kind: "attempt"; readonly text: string }
  | { readonly kind: "day"; readonly iso: string; readonly date: string; readonly weekday: string };

export interface ChartPoint {
  readonly key: string;
  readonly stats: DayActivityStats;
  readonly label: string;
  readonly display: ChartPointDisplay;
}

export interface RecallTrend {
  readonly view: ChartView;
  readonly title: string;
  readonly isActivity: boolean;
  readonly series: readonly ChartPoint[];
  readonly recentAttempts: number;
  readonly recentCorrect: number;
  readonly scale: {
    readonly max: number;
    readonly top: string;
    readonly middle: string;
    readonly zero: string;
  };
  readonly totalLabel: {
    readonly value: string;
    readonly detail: string;
  };
  readonly note: string;
  readonly ariaLabel: string;
}

export interface RecallTrendOptions {
  readonly day: string;
  readonly preference: ChartView | null;
  readonly days?: number;
}

export interface ChartBox {
  readonly width: number;
  readonly height: number;
}

export interface ActivityBarSlice {
  readonly type: ActivityType;
  readonly y: number;
  readonly height: number;
}

export interface ActivityBar {
  readonly x: number;
  readonly width: number;
  readonly slices: readonly ActivityBarSlice[];
}

export interface PlotPoint {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly selected: boolean;
}

export type ChartLayout =
  | {
      readonly kind: "activity";
      readonly inset: number;
      readonly baseline: number;
      readonly guideX: number | null;
      readonly bars: readonly ActivityBar[];
    }
  | {
      readonly kind: "line";
      readonly inset: number;
      readonly baseline: number;
      readonly guideX: number | null;
      readonly segments: readonly (readonly PlotPoint[])[];
      readonly points: readonly PlotPoint[];
    };

type ReadonlyRecords = Readonly<Record<string, DeepReadonly<ProgressRecord> | undefined>>;

interface MutableDayStats {
  readonly day: string;
  attempts: number;
  correct: number;
  cards: number;
  new: number;
  recall: number;
  retry: number;
}

const chartInset = 7;

export function chartPointLabel(stats: DayActivityStats, view: ChartView): string {
  const date = shortDayFormatter.format(calendarDate(stats.day));
  if (view === "activity" && stats.attempts) {
    return `${date} · ${String(stats.attempts)} ${plural(stats.attempts, "attempt")} across ${String(stats.cards)} ${plural(stats.cards, "card")} · ${String(stats.new)} new, ${String(stats.recall)} recall, ${String(stats.retry)} retry`;
  }
  const label = stats.time ? `Attempt ${String(stats.attempts)} at ${timeFormatter.format(stats.time)}` : date;
  return stats.attempts
    ? `${label} · ${recallAccuracy(stats)} · ${String(stats.correct)}/${String(stats.attempts)} correct`
    : `${label} · No recorded attempts`;
}

function emptyWindow(day: string, days: number): Map<string, MutableDayStats> {
  const byDay = new Map<string, MutableDayStats>();
  for (let offset = 1 - days; offset <= 0; offset += 1) {
    const entryDay = localDay(calendarDate(day, offset));
    byDay.set(entryDay, { day: entryDay, attempts: 0, correct: 0, cards: 0, new: 0, recall: 0, retry: 0 });
  }
  return byDay;
}

function addCardActivity(
  record: DeepReadonly<ProgressRecord> | undefined,
  byDay: ReadonlyMap<string, MutableDayStats>
): number {
  let added = 0;
  for (const [day, events] of Object.entries(record?.activityByDay ?? {})) {
    const stats = byDay.get(day);
    if (!stats) continue;
    const attempts = Object.values(events);
    if (attempts.length) stats.cards += 1;
    stats.attempts += attempts.length;
    added += attempts.length;
    for (const type of attempts) stats[type] += 1;
  }
  return added;
}

function addCardRecalls(
  record: DeepReadonly<ProgressRecord> | undefined,
  byDay: ReadonlyMap<string, MutableDayStats>,
  todayDay: string,
  today: [number, boolean][]
): { attempts: number; correct: number } {
  let attempts = 0;
  let correct = 0;
  for (const [day, entry] of Object.entries(record?.firstRecallByDay ?? {})) {
    const stats = byDay.get(day);
    if (!stats) continue;
    stats.attempts += 1;
    attempts += 1;
    if (entry[1]) {
      stats.correct += 1;
      correct += 1;
    }
    if (day === todayDay) today.push([entry[0], entry[1]]);
  }
  return { attempts, correct };
}

function samplePositions(total: number, maxSamples: number): Set<number> {
  const count = Math.min(total, maxSamples);
  return new Set(
    Array.from({ length: count }, (_, index) => (count === 1 ? 0 : Math.round((index * (total - 1)) / (count - 1))))
  );
}

function buildTodayPoints(
  day: string,
  today: readonly [number, boolean][],
  maxSamples: number
): { points: ChartPoint[]; attempts: number; correct: number } {
  const ordered = [...today].sort(([left], [right]) => left - right);
  const picked = samplePositions(ordered.length, maxSamples);
  let correct = 0;
  const points: ChartPoint[] = [];
  ordered.forEach(([time, hit], index) => {
    if (hit) correct += 1;
    if (!picked.has(index)) return;
    const attempts = index + 1;
    const key = String(attempts);
    const stats: DayActivityStats = { day, time, attempts, correct, cards: 0, new: 0, recall: 0, retry: 0 };
    points.push({ key, stats, label: chartPointLabel(stats, "today"), display: { kind: "attempt", text: key } });
  });
  return { points, attempts: ordered.length, correct };
}

function buildDayPoints(byDay: ReadonlyMap<string, DayActivityStats>, view: ChartView): ChartPoint[] {
  return [...byDay].map(([key, stats]) => {
    const date = calendarDate(stats.day);
    return {
      key,
      stats,
      label: chartPointLabel(stats, view),
      display: {
        kind: "day",
        iso: stats.day,
        date: shortDayFormatter.format(date),
        weekday: weekdayFormatter.format(date)
      }
    };
  });
}

function aggregateWindow(cards: readonly Question[], records: ReadonlyRecords, options: RecallTrendOptions) {
  const days = options.days ?? recallTrendDays;
  const byDay = emptyWindow(options.day, days);
  const activity = options.preference === "activity";
  const today: [number, boolean][] = [];
  let recentAttempts = 0;
  let recentCorrect = 0;
  for (const question of cards) {
    const record = records[question.id];
    if (activity) {
      recentAttempts += addCardActivity(record, byDay);
    } else {
      const added = addCardRecalls(record, byDay, options.day, today);
      recentAttempts += added.attempts;
      recentCorrect += added.correct;
    }
  }
  return { byDay, today, recentAttempts, recentCorrect, days, activity };
}

function resolveView(
  preference: ChartView | null,
  byDay: ReadonlyMap<string, MutableDayStats>,
  todayCount: number
): ChartView {
  if (preference !== null) return preference;
  const measuredDays = [...byDay.values()].filter(stats => stats.attempts > 0).length;
  return measuredDays === 1 && todayCount > 0 ? "today" : "week";
}

function buildTrendMeta(view: ChartView, recentAttempts: number, recentCorrect: number, activityMax: number) {
  const isActivity = view === "activity";
  return {
    title: chartViewTitles[view],
    isActivity,
    scale: {
      max: activityMax,
      top: isActivity ? String(activityMax) : "100%",
      middle: isActivity ? String(activityMax / 2) : "50%",
      zero: isActivity ? "0" : "0%"
    },
    totalLabel: {
      value: isActivity ? String(recentAttempts) : recallAccuracy({ correct: recentCorrect, attempts: recentAttempts }),
      detail: isActivity
        ? plural(recentAttempts, "attempt")
        : `${String(recentCorrect)}/${String(recentAttempts)} correct`
    },
    note:
      view === "today"
        ? "Running accuracy by attempt. First multiple-choice tries without slides."
        : "First multiple-choice try per card each day, without slides.",
    ariaLabel: isActivity ? "Daily study activity" : "Recall accuracy"
  };
}

export function buildRecallTrend(
  cards: readonly Question[],
  records: ReadonlyRecords,
  options: RecallTrendOptions
): RecallTrend {
  const window = aggregateWindow(cards, records, options);
  const view = resolveView(options.preference, window.byDay, window.today.length);
  const todaySeries = view === "today" ? buildTodayPoints(options.day, window.today, window.days) : null;
  const series = todaySeries ? todaySeries.points : buildDayPoints(window.byDay, view);
  const recentAttempts = todaySeries ? todaySeries.attempts : window.recentAttempts;
  const recentCorrect = todaySeries ? todaySeries.correct : window.recentCorrect;
  const maxAttempts = Math.max(...series.map(point => point.stats.attempts), 0);
  const activityMax = Math.max(4, Math.ceil(maxAttempts / 4) * 4);
  return {
    view,
    series,
    recentAttempts,
    recentCorrect,
    ...buildTrendMeta(view, recentAttempts, recentCorrect, activityMax)
  };
}

export function resolveSelectedKey(
  trend: RecallTrend,
  previousSelected: string,
  previousView: ChartView | null
): string {
  const candidate = previousView === trend.view ? previousSelected : "";
  const kept = candidate ? trend.series.find(point => point.key === candidate && point.stats.attempts > 0) : undefined;
  if (kept) return kept.key;
  const latest = trend.series.findLast(point => point.stats.attempts > 0);
  return latest?.key ?? "";
}

export function selectedDetailText(trend: RecallTrend, selectedKey: string): string {
  const matched = trend.series.find(point => point.key === selectedKey);
  if (matched) return matched.label;
  return trend.isActivity
    ? "Activity starts with attempts recorded after this update."
    : "The timeline starts with your first multiple-choice answer without slides.";
}

function layoutActivityBars(
  series: readonly ChartPoint[],
  scaleMax: number,
  geometry: { readonly dayWidth: number; readonly inset: number; readonly baseline: number }
): ActivityBar[] {
  const { dayWidth, inset, baseline } = geometry;
  const barWidth = Math.min(dayWidth * 0.62, 33);
  return series.map((point, index) => {
    const x = (index + 0.5) * dayWidth - barWidth / 2;
    let y = baseline;
    const slices: ActivityBarSlice[] = [];
    for (const type of activityTypes) {
      const height = (baseline - inset) * (point.stats[type] / scaleMax);
      slices.push({ type, y: y - height, height });
      y -= height;
    }
    return { x, width: barWidth, slices };
  });
}

function layoutLineSeries(
  series: readonly ChartPoint[],
  selectedKey: string,
  geometry: { readonly dayWidth: number; readonly inset: number; readonly baseline: number }
): { segments: PlotPoint[][]; points: PlotPoint[] } {
  const { dayWidth, inset, baseline } = geometry;
  const mapped: (PlotPoint | null)[] = series.map((point, index) => {
    if (!point.stats.attempts) return null;
    return {
      key: point.key,
      x: (index + 0.5) * dayWidth,
      y: baseline - (baseline - inset) * (point.stats.correct / point.stats.attempts),
      selected: point.key === selectedKey
    };
  });
  const segments: PlotPoint[][] = [];
  let current: PlotPoint[] = [];
  for (const point of [...mapped, null]) {
    if (point) {
      current.push(point);
    } else {
      if (current.length > 1) segments.push(current);
      current = [];
    }
  }
  const points = mapped.filter((point): point is PlotPoint => point !== null);
  return { segments, points };
}

export function layoutChart(trend: RecallTrend, selectedKey: string, box: ChartBox): ChartLayout {
  const inset = chartInset;
  const baseline = box.height - inset;
  const dayWidth = box.width / Math.max(1, trend.series.length);
  const selectedIndex = trend.series.findIndex(point => point.key === selectedKey);
  const guideX = selectedIndex >= 0 ? (selectedIndex + 0.5) * dayWidth : null;
  const geometry = { dayWidth, inset, baseline };
  if (trend.isActivity) {
    return {
      kind: "activity",
      inset,
      baseline,
      guideX,
      bars: layoutActivityBars(trend.series, trend.scale.max, geometry)
    };
  }
  const line = layoutLineSeries(trend.series, selectedKey, geometry);
  return { kind: "line", inset, baseline, guideX, segments: line.segments, points: line.points };
}
