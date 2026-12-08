import { isOneOf } from "../../shared/decode.ts";
import type { BankIndex } from "../core/bank.ts";
import type { CourseLabels } from "../core/labels.ts";
import { selectParked, type ParkedRowView } from "../core/parked-view.ts";
import type { DeepReadonly, FocusTarget, QuestionKind, StudyState } from "../core/types.ts";
import type { ViewAction } from "../core/view-actions.ts";
import { parkedOriginChoices, parkedSorts } from "../core/view-state.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import type { Dom } from "./dom.ts";
import type { RenderView, Screen } from "./screen.ts";
import type { StudyCardHost } from "./study/screen.ts";

export interface ParkedScreenDeps {
  readonly dom: Dom;
  readonly course: CourseLabels;
  readonly store: Pick<ProgressStore, "bank" | "study">;
  readonly cardHost: Pick<StudyCardHost, "showCard" | "hideCard" | "updateStats" | "currentCard">;
  readonly dispatchView: (action: ViewAction) => void;
}

export interface ParkedScreenUi {
  readonly screen: Screen;
  focusRow(questionId: string): void;
  bindEvents(): void;
}

interface ParkedState {
  readonly deps: ParkedScreenDeps;
  query: string;
  origin: "all" | QuestionKind;
}

function parkedRowFor(dom: Dom, id: string): HTMLElement | null {
  const row = dom["parked-list"].querySelector(`[data-parked-question="${CSS.escape(id)}"]`);
  return row instanceof HTMLElement ? row : null;
}

function buildParkedRow(doc: Document, row: ParkedRowView): HTMLLIElement {
  const item = doc.createElement("li");
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "history-row parked-row";
  button.dataset["parkedQuestion"] = row.id;
  const stem = doc.createElement("span");
  stem.className = "history-stem";
  stem.textContent = row.stem;
  const meta = doc.createElement("span");
  meta.className = "history-meta";
  meta.textContent = row.meta;
  button.append(stem, meta);
  item.append(button);
  return item;
}

function showAvailableOrigins(state: ParkedState, bank: BankIndex): void {
  const select = state.deps.dom["parked-origin"];
  for (const option of select.options) {
    const unavailable = option.value !== "all" && !bank.originValues.some(origin => origin === option.value);
    option.hidden = unavailable;
    option.disabled = unavailable;
  }
  if (state.origin !== "all" && !bank.originValues.includes(state.origin)) state.origin = "all";
  select.value = state.origin;
}

function renderParkedList(state: ParkedState, bank: BankIndex, study: DeepReadonly<StudyState>): void {
  const { dom, course } = state.deps;
  showAvailableOrigins(state, bank);
  const result = selectParked(bank, study.records, {
    course,
    filter: { query: state.query, origin: state.origin, sort: study.parkedSort }
  });
  const active = dom.quiz.ownerDocument.activeElement;
  const focusedQuestion = active instanceof HTMLElement ? active.dataset["parkedQuestion"] : undefined;
  dom["parked-sort"].value = study.parkedSort;
  dom["parked-filters"].hidden = !result.total;
  const doc = dom["parked-list"].ownerDocument;
  dom["parked-list"].replaceChildren(...result.rows.map(row => buildParkedRow(doc, row)));
  dom["parked-summary"].textContent = result.summaryText;
  if (focusedQuestion) {
    const target = parkedRowFor(dom, focusedQuestion) ?? (result.total ? dom["parked-search"] : dom["parked-title"]);
    target.focus({ preventScroll: true });
  }
}

function renderListFromStore(state: ParkedState): void {
  const bank = state.deps.store.bank();
  const study = state.deps.store.study();
  if (bank && study) renderParkedList(state, bank, study);
}

function renderScreen(state: ParkedState, view: RenderView, focus?: FocusTarget): void {
  const { dom, cardHost } = state.deps;
  if (view.card) {
    dom["parked-view"].hidden = true;
    dom["parked-actions"].hidden = false;
    cardHost.showCard(view.card, view);
    if (focus) dom[focus].focus();
    return;
  }
  cardHost.hideCard();
  dom["parked-actions"].hidden = true;
  dom["parked-view"].hidden = false;
  renderParkedList(state, view.bank, view.study);
  if (focus) dom["parked-title"].focus();
}

function bindEvents(state: ParkedState): void {
  const { dom, store, dispatchView } = state.deps;
  dom["parked-search"].addEventListener("input", () => {
    state.query = dom["parked-search"].value;
    renderListFromStore(state);
  });
  dom["parked-origin"].addEventListener("change", () => {
    const { value } = dom["parked-origin"];
    if (!isOneOf(parkedOriginChoices, value)) return;
    state.origin = value;
    renderListFromStore(state);
  });
  dom["parked-sort"].addEventListener("change", () => {
    const { value } = dom["parked-sort"];
    if (!isOneOf(parkedSorts, value)) return;
    dispatchView({ type: "set-parked-sort", sort: value });
    renderListFromStore(state);
  });
  dom["parked-list"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-parked-question]") : null;
    const questionId = button instanceof HTMLButtonElement ? button.dataset["parkedQuestion"] : undefined;
    const study = store.study();
    if (!questionId || !study) return;
    dispatchView({
      type: "open-parked",
      questionId,
      filter: { query: state.query, origin: state.origin, sort: study.parkedSort }
    });
  });
  dom["parked-back"].addEventListener("click", () => {
    dispatchView({ type: "close-parked" });
  });
}

export function createParkedScreen(deps: ParkedScreenDeps): ParkedScreenUi {
  const state: ParkedState = { deps, query: "", origin: "all" };
  return {
    screen: {
      render: (view, focus) => {
        renderScreen(state, view, focus);
      },
      hide: () => {
        deps.dom["parked-view"].hidden = true;
        deps.dom["parked-actions"].hidden = true;
      },
      focusTarget: () => (deps.cardHost.currentCard() ? deps.dom["question-title"] : deps.dom["parked-title"]),
      updateProgress: view => deps.cardHost.updateStats(view)
    },
    focusRow: questionId => {
      (parkedRowFor(deps.dom, questionId) ?? deps.dom["parked-title"]).focus();
    },
    bindEvents: () => {
      bindEvents(state);
    }
  };
}
