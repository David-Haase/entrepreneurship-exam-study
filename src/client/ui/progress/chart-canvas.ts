import { isOneOf } from "../../../shared/decode.ts";
import {
  buildRecallTrend,
  layoutChart,
  resolveSelectedKey,
  selectedDetailText,
  type ChartLayout,
  type ChartPoint,
  type PlotPoint,
  type RecallTrend
} from "../../core/chart.ts";
import type { ExamScoring } from "../../core/exam/stats.ts";
import { buildExamTrend } from "../../core/exam/trend.ts";
import { activityTypeLabels } from "../../core/labels.ts";
import { scopedQuestions } from "../../core/queue.ts";
import { activityTypes } from "../../core/records.ts";
import { chartViews, type ActivityType, type DeepReadonly, type Question, type StudyState } from "../../core/types.ts";
import type { Preferences } from "../../state/preferences.ts";
import type { ProgressStore } from "../../state/progress-store.ts";
import { queryAll, type Dom } from "../dom.ts";

export interface RecallChartDeps {
  readonly dom: Dom;
  readonly store: Pick<ProgressStore, "bank" | "study" | "exams">;
  readonly preferences: Preferences;
  readonly examScoring: ExamScoring;
}

export interface RecallChartUi {
  render(cards: readonly Question[], study: DeepReadonly<StudyState>): void;
  bindEvents(): void;
}

interface ChartTheme {
  readonly guide: string;
  readonly fillTop: string;
  readonly fillBottom: string;
  readonly line: string;
  readonly point: string;
  readonly pointSelected: string;
  readonly pointStroke: string;
  readonly activity: Readonly<Record<ActivityType, string>>;
}

interface RecallChartState {
  readonly deps: RecallChartDeps;
  trend: RecallTrend | null;
  selectedKey: string;
  transition: Animation | undefined;
}

function readChartTheme(canvas: HTMLCanvasElement): ChartTheme {
  const style = window.getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    guide: token("--chart-guide"),
    fillTop: token("--chart-fill-top"),
    fillBottom: token("--chart-fill-bottom"),
    line: token("--chart-line"),
    point: token("--chart-point"),
    pointSelected: token("--chart-point-selected"),
    pointStroke: token("--chart-point-stroke"),
    activity: { new: token("--activity-new"), recall: token("--activity-recall"), retry: token("--activity-retry") }
  };
}

function drawGuide(
  context: CanvasRenderingContext2D,
  x: number,
  bounds: { readonly inset: number; readonly baseline: number },
  color: string
): void {
  context.strokeStyle = color;
  context.setLineDash([3, 4]);
  context.beginPath();
  context.moveTo(x, bounds.inset);
  context.lineTo(x, bounds.baseline);
  context.stroke();
  context.setLineDash([]);
}

function drawActivityBars(
  context: CanvasRenderingContext2D,
  layout: Extract<ChartLayout, { readonly kind: "activity" }>,
  theme: ChartTheme
): void {
  for (const bar of layout.bars) {
    for (const slice of bar.slices) {
      context.fillStyle = theme.activity[slice.type];
      context.fillRect(bar.x, slice.y, bar.width, slice.height);
    }
  }
}

function traceSegment(context: CanvasRenderingContext2D, segment: readonly PlotPoint[], baseline: number): void {
  const first = segment[0];
  const last = segment.at(-1);
  if (!first || !last) return;
  context.beginPath();
  context.moveTo(first.x, first.y);
  for (let index = 1; index < segment.length; index += 1) {
    const previous = segment[index - 1];
    const point = segment[index];
    if (!previous || !point) continue;
    const middle = (previous.x + point.x) / 2;
    context.bezierCurveTo(middle, previous.y, middle, point.y, point.x, point.y);
  }
  context.stroke();
  context.lineTo(last.x, baseline);
  context.lineTo(first.x, baseline);
  context.closePath();
  context.fill();
}

function drawLineSeries(
  context: CanvasRenderingContext2D,
  layout: Extract<ChartLayout, { readonly kind: "line" }>,
  theme: ChartTheme
): void {
  const fill = context.createLinearGradient(0, layout.inset, 0, layout.baseline);
  fill.addColorStop(0, theme.fillTop);
  fill.addColorStop(1, theme.fillBottom);
  context.strokeStyle = theme.line;
  context.lineWidth = 2.4;
  context.fillStyle = fill;
  for (const segment of layout.segments) traceSegment(context, segment, layout.baseline);
  for (const point of layout.points) {
    context.fillStyle = point.selected ? theme.pointSelected : theme.point;
    context.strokeStyle = theme.pointStroke;
    context.lineWidth = 1.5;
    context.beginPath();
    context.arc(point.x, point.y, point.selected ? 5 : 3.8, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
  }
}

function drawChart(canvas: HTMLCanvasElement, trend: RecallTrend, selectedKey: string): void {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const density = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * density);
  canvas.height = Math.round(height * density);
  const context = canvas.getContext("2d");
  if (!context) return;
  context.scale(density, density);
  const layout = layoutChart(trend, selectedKey, { width, height });
  const theme = readChartTheme(canvas);
  if (layout.guideX !== null) drawGuide(context, layout.guideX, layout, theme.guide);
  if (layout.kind === "activity") drawActivityBars(context, layout, theme);
  else drawLineSeries(context, layout, theme);
}

function buildChartPointItem(doc: Document, point: ChartPoint): HTMLLIElement {
  const item = doc.createElement("li");
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "recall-day";
  button.dataset["recallDay"] = point.key;
  button.setAttribute("aria-label", point.label);
  if (point.display.kind === "attempt") {
    button.textContent = point.display.text;
  } else {
    const date = doc.createElement("time");
    date.dateTime = point.display.iso;
    const label = doc.createElement("span");
    label.className = "recall-date";
    label.textContent = point.display.date;
    const weekday = doc.createElement("span");
    weekday.className = "recall-weekday";
    weekday.textContent = point.display.weekday;
    date.append(label, weekday);
    button.append(date);
  }
  item.append(button);
  return item;
}

function ensureActivityLegend(dom: Dom): void {
  const legend = dom["activity-legend"];
  if (legend.children.length) return;
  const doc = legend.ownerDocument;
  for (const type of activityTypes) {
    const key = doc.createElement("span");
    key.style.setProperty("--activity-color", `var(--activity-${type})`);
    key.textContent = activityTypeLabels[type];
    legend.append(key);
  }
}

function selectRecallDay(state: RecallChartState, key: string): void {
  const { dom } = state.deps;
  state.selectedKey = key;
  if (!state.trend) return;
  dom["recall-day-detail"].textContent = selectedDetailText(state.trend, key);
  for (const button of queryAll(dom["recall-chart"], "button", HTMLButtonElement)) {
    button.setAttribute("aria-pressed", String(button.dataset["recallDay"] === key));
  }
  drawChart(dom["recall-canvas"], state.trend, key);
}

function renderTrend(state: RecallChartState, cards: readonly Question[], study: DeepReadonly<StudyState>): void {
  const { dom, preferences, store } = state.deps;
  const previousView = state.trend?.view ?? null;
  const preference = preferences.get("chartView");
  const trend =
    preference === "exams"
      ? buildExamTrend(store.exams(), state.deps.examScoring)
      : buildRecallTrend(cards, study.records, { day: study.day, preference });
  state.trend = trend;
  dom["recall-scale-top"].textContent = trend.scale.top;
  dom["recall-scale-middle"].textContent = trend.scale.middle;
  dom["recall-scale-zero"].textContent = trend.scale.zero;
  dom["recall-trend-title"].textContent = trend.title;
  for (const button of queryAll(dom["recall-view-controls"], "button", HTMLButtonElement)) {
    button.setAttribute("aria-pressed", String(button.dataset["chartView"] === trend.view));
  }
  dom["recall-trend"].toggleAttribute("data-empty", !trend.recentAttempts);
  dom["recall-trend-total"].hidden = !trend.recentAttempts;
  dom["recall-trend-note"].hidden = trend.isActivity;
  dom["recall-trend-note"].textContent = trend.note;
  dom["activity-legend"].hidden = !trend.isActivity;
  if (trend.isActivity) ensureActivityLegend(dom);
  dom["recall-recent-accuracy"].textContent = trend.totalLabel.value;
  dom["recall-recent-attempts"].textContent = trend.totalLabel.detail;
  const chart = dom["recall-chart"];
  chart.style.setProperty("--chart-points", String(Math.max(1, trend.series.length)));
  chart.setAttribute("aria-label", trend.ariaLabel);
  const doc = chart.ownerDocument;
  chart.replaceChildren(...trend.series.map(point => buildChartPointItem(doc, point)));
  selectRecallDay(state, resolveSelectedKey(trend, state.selectedKey, previousView));
}

function animateChartReveal(canvas: HTMLCanvasElement, previous: Animation | undefined): Animation | undefined {
  if (typeof canvas.animate !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return previous;
  }
  previous?.cancel();
  return canvas.animate([{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0)" }], {
    duration: 540,
    easing: "cubic-bezier(0.25, 0.6, 0.3, 1)"
  });
}

function bindEvents(state: RecallChartState): void {
  const { dom, store, preferences } = state.deps;
  dom["recall-view-controls"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-chart-view]") : null;
    if (!(button instanceof HTMLButtonElement)) return;
    const view = button.dataset["chartView"];
    if (!isOneOf(chartViews, view) || preferences.get("chartView") === view) return;
    const bank = store.bank();
    const study = store.study();
    if (!bank || !study) return;
    preferences.set("chartView", view);
    renderTrend(state, scopedQuestions(bank.questions, study), study);
    state.transition = animateChartReveal(dom["recall-canvas"], state.transition);
  });
  for (const type of ["click", "focusin", "pointerover"] as const) {
    dom["recall-chart"].addEventListener(type, event => {
      if (type === "pointerover" && event instanceof PointerEvent && event.pointerType !== "mouse") return;
      const button = event.target instanceof Element ? event.target.closest("button[data-recall-day]") : null;
      const key = button instanceof HTMLButtonElement ? button.dataset["recallDay"] : undefined;
      if (key !== undefined && state.selectedKey !== key) selectRecallDay(state, key);
    });
  }
  new ResizeObserver(() => {
    if (state.trend) drawChart(dom["recall-canvas"], state.trend, state.selectedKey);
  }).observe(dom["recall-canvas"]);
}

export function createRecallChartUi(deps: RecallChartDeps): RecallChartUi {
  const state: RecallChartState = { deps, trend: null, selectedKey: "", transition: undefined };
  return {
    render: (cards, study) => {
      renderTrend(state, cards, study);
    },
    bindEvents: () => {
      bindEvents(state);
    }
  };
}
