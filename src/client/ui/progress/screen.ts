import { isOneOf } from "../../../shared/decode.ts";
import { progressStatusLabels, progressStatusOrder, type CourseLabels } from "../../core/labels.ts";
import {
  historyStatusFilters,
  selectHistory,
  selectLectureBreakdown,
  selectProgressSummary,
  type HistoryRowView,
  type HistoryStatusFilter,
  type StatusCounts,
  type StatusRingView
} from "../../core/progress-view.ts";
import { scopedQuestions } from "../../core/queue.ts";
import { isUnseen, reviewRequested, type ProgressStatus } from "../../core/scheduling.ts";
import { createHistoryCard } from "../../core/session.ts";
import type { DeepReadonly, FocusTarget, Question, StudyState } from "../../core/types.ts";
import type { ViewAction } from "../../core/view-actions.ts";
import { historySorts } from "../../core/view-state.ts";
import type { Preferences } from "../../state/preferences.ts";
import type { ProgressStore } from "../../state/progress-store.ts";
import { queryAll, type Dom } from "../dom.ts";
import type { RenderView, Screen } from "../screen.ts";
import type { StudyCardHost } from "../study/screen.ts";
import { createRecallChartUi, type RecallChartUi } from "./chart-canvas.ts";
import { bindExamLog, renderExamStats } from "./exam-stats.ts";
import type { ExamScoring } from "../../core/exam/stats.ts";

export interface ProgressScreenDeps {
  readonly dom: Dom;
  readonly course: CourseLabels;
  readonly store: Pick<ProgressStore, "bank" | "study" | "exams">;
  readonly preferences: Preferences;
  readonly cardHost: Pick<StudyCardHost, "showCard" | "hideCard">;
  readonly refreshStudy: (focus?: FocusTarget) => void;
  readonly dispatchView: (action: ViewAction) => void;
  readonly openExamReview: (examId: string) => void;
  readonly examScoring: ExamScoring;
}

export interface ProgressScreenUi {
  readonly screen: Screen;
  resetOnBankChange(): void;
  bindEvents(): void;
}

interface ProgressState {
  readonly deps: ProgressScreenDeps;
  readonly chart: RecallChartUi;
  openQuestionId: string | null;
  status: HistoryStatusFilter;
  query: string;
  wrongOnly: boolean;
}

function ensureStatusLegend(dom: Dom): void {
  const legend = dom["status-legend"];
  if (legend.children.length) return;
  const doc = legend.ownerDocument;
  for (const status of progressStatusOrder) {
    const button = doc.createElement("button");
    button.type = "button";
    button.dataset["progressStatus"] = status;
    button.style.setProperty("--status-color", `var(--status-${status})`);
    const title = doc.createElement("span");
    title.textContent = progressStatusLabels[status];
    button.append(title, doc.createElement("strong"));
    legend.append(button);
  }
}

function renderStatusChart(dom: Dom, counts: StatusCounts, ring: StatusRingView, selected: HistoryStatusFilter): void {
  ensureStatusLegend(dom);
  for (const button of queryAll(dom["status-legend"], "button", HTMLButtonElement)) {
    const status = button.dataset["progressStatus"];
    if (!isOneOf(progressStatusOrder, status)) continue;
    const value = button.lastElementChild;
    if (value) value.textContent = String(counts[status]);
    button.setAttribute("aria-pressed", String(selected === status));
  }
  const ringElement = dom["status-ring"];
  if (ring.segments.length) {
    const stops = ring.segments.map(
      segment => `var(--status-${segment.status}) ${String(segment.start)}% ${String(segment.end)}%`
    );
    ringElement.style.setProperty("--ring-stops", stops.join(", "));
  } else {
    ringElement.style.removeProperty("--ring-stops");
  }
  dom["status-seen-percent"].textContent = ring.seenPercent;
}

function buildHistoryRow(doc: Document, row: HistoryRowView): HTMLLIElement {
  const item = doc.createElement("li");
  const container = doc.createElement(row.seen ? "button" : "div");
  container.className = "history-row";
  if (container instanceof HTMLButtonElement) {
    container.type = "button";
    container.dataset["historyQuestion"] = row.id;
  }
  const stem = doc.createElement("span");
  stem.className = "history-stem";
  stem.textContent = row.stem;
  const badge = doc.createElement("span");
  badge.className = "history-status";
  badge.dataset["status"] = row.status;
  badge.textContent = row.statusLabel;
  const origin = doc.createElement("span");
  origin.className = "history-meta";
  origin.textContent = row.originLabel;
  const attempts = doc.createElement("span");
  attempts.className = "history-meta history-attempts";
  attempts.textContent = row.detailText;
  if (row.detailTitle !== null) attempts.title = row.detailTitle;
  container.append(stem, badge, origin, attempts);
  item.append(container);
  return item;
}

function renderProgressStats(state: ProgressState, cards: readonly Question[], view: RenderView): void {
  const { dom, course, store } = state.deps;
  const summary = selectProgressSummary(cards, view.study.records, view.study.day);
  dom["history-seen"].textContent = summary.seenText;
  dom["history-accuracy"].textContent = summary.accuracyText;
  dom["history-accuracy"].title = summary.accuracyTitle;
  dom["history-repeat"].textContent = summary.repeated;
  dom["history-recalled"].textContent = summary.recalled;
  renderExamStats(dom, store.exams(), state.deps.examScoring);
  state.chart.render(cards, view.study);
  const lectureRows = selectLectureBreakdown(cards, view.study.records, {
    day: view.study.day,
    course
  });
  dom["history-lectures"].hidden = lectureRows.length === 0;
  const doc = dom["history-lecture-rows"].ownerDocument;
  dom["history-lecture-rows"].replaceChildren(
    ...lectureRows.map(lecture => {
      const row = doc.createElement("tr");
      const title = doc.createElement("th");
      title.scope = "row";
      title.textContent = lecture.title;
      row.append(title);
      for (const value of [lecture.seen, String(lecture.due), lecture.accuracy]) row.insertCell().textContent = value;
      return row;
    })
  );
}

function renderHistoryList(state: ProgressState, cards: readonly Question[], study: DeepReadonly<StudyState>): void {
  const { dom, course } = state.deps;
  dom["history-sort"].value = study.historySort;
  const result = selectHistory(cards, study.records, {
    day: study.day,
    course,
    filter: { status: state.status, query: state.query, wrongOnly: state.wrongOnly, sort: study.historySort }
  });
  dom["history-status"].replaceChildren(
    ...result.statusOptions.map(option => new Option(option.label, option.value, false, option.selected))
  );
  renderStatusChart(dom, result.counts, result.ring, state.status);
  const doc = dom["history-list"].ownerDocument;
  dom["history-list"].replaceChildren(...result.rows.map(row => buildHistoryRow(doc, row)));
  dom["history-count"].textContent = result.countText;
}

function renderListFromStore(state: ProgressState): void {
  const bank = state.deps.store.bank();
  const study = state.deps.store.study();
  if (bank && study) renderHistoryList(state, scopedQuestions(bank.questions, study), study);
}

function findOpenCard(scoped: readonly Question[], view: RenderView, openId: string | null) {
  if (!openId || view.preview) return null;
  const question = scoped.find(item => item.id === openId && !isUnseen(view.study.records[item.id]));
  const record = question ? view.study.records[question.id] : undefined;
  return question && record ? { question, record } : null;
}

function renderScreen(state: ProgressState, view: RenderView, focus?: FocusTarget): void {
  const { dom, cardHost } = state.deps;
  const scoped = scopedQuestions(view.bank.questions, view.study);
  const open = findOpenCard(scoped, view, state.openQuestionId);
  dom["history-actions"].hidden = !open;
  dom["history-view"].hidden = Boolean(open);
  if (open) {
    const queued = reviewRequested(open.record) && !open.record.parked;
    dom["queue-history-question"].disabled = queued;
    dom["queue-history-question"].textContent = queued ? "Queued for review" : "Queue for review";
    cardHost.showCard(createHistoryCard(open.question, open.record, view.study.day, state.deps.course), view);
  } else {
    if (!view.preview) state.openQuestionId = null;
    cardHost.hideCard();
    renderProgressStats(state, scoped, view);
    renderHistoryList(state, scoped, view.study);
  }
  if (focus) dom[open ? "question-title" : "history-title"].focus();
}

function bindFilterEvents(state: ProgressState): void {
  const { dom, dispatchView } = state.deps;
  dom["history-search"].addEventListener("input", () => {
    state.query = dom["history-search"].value;
    renderListFromStore(state);
  });
  dom["history-status"].addEventListener("change", () => {
    const { value } = dom["history-status"];
    if (!isOneOf(historyStatusFilters, value)) return;
    state.status = value;
    renderListFromStore(state);
  });
  dom["history-wrong"].addEventListener("change", () => {
    state.wrongOnly = dom["history-wrong"].checked;
    renderListFromStore(state);
  });
  dom["history-sort"].addEventListener("change", () => {
    const { value } = dom["history-sort"];
    if (!isOneOf(historySorts, value)) return;
    dispatchView({ type: "set-history-sort", sort: value });
    renderListFromStore(state);
  });
  dom["status-legend"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-progress-status]") : null;
    if (!(button instanceof HTMLButtonElement)) return;
    const status = button.dataset["progressStatus"];
    if (!isOneOf(progressStatusOrder, status)) return;
    const next: ProgressStatus | "seen" = state.status === status ? "seen" : status;
    state.status = next;
    renderListFromStore(state);
  });
}

function bindDetailEvents(state: ProgressState): void {
  const { dom, refreshStudy, dispatchView } = state.deps;
  dom["history-list"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-history-question]") : null;
    const id = button instanceof HTMLButtonElement ? button.dataset["historyQuestion"] : undefined;
    if (!id) return;
    state.openQuestionId = id;
    refreshStudy("question-title");
  });
  dom["history-back"].addEventListener("click", () => {
    state.openQuestionId = null;
    refreshStudy("history-title");
  });
  dom["queue-history-question"].addEventListener("click", () => {
    if (state.openQuestionId) dispatchView({ type: "queue-history", questionId: state.openQuestionId });
  });
}

export function createProgressScreen(deps: ProgressScreenDeps): ProgressScreenUi {
  const state: ProgressState = {
    deps,
    chart: createRecallChartUi({
      dom: deps.dom,
      store: deps.store,
      preferences: deps.preferences,
      examScoring: deps.examScoring
    }),
    openQuestionId: null,
    status: "seen",
    query: "",
    wrongOnly: false
  };
  return {
    screen: {
      render: (view, focus) => {
        renderScreen(state, view, focus);
      },
      hide: () => {
        deps.dom["history-view"].hidden = true;
        deps.dom["history-actions"].hidden = true;
      },
      focusTarget: () => (state.openQuestionId ? deps.dom["question-title"] : deps.dom["history-title"]),
      leave: () => {
        state.openQuestionId = null;
      }
    },
    resetOnBankChange: () => {
      state.openQuestionId = null;
    },
    bindEvents: () => {
      bindFilterEvents(state);
      state.chart.bindEvents();
      bindDetailEvents(state);
      bindExamLog(deps.dom, deps.openExamReview);
    }
  };
}
