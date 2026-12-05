import { isOneOf } from "../../shared/decode.ts";
import type { BankIndex } from "../core/bank.ts";
import {
  examCaption,
  lectureFilterLabel,
  paperFilterLabel,
  studyTotalsDetail,
  type CourseLabels
} from "../core/labels.ts";
import { resolveTheme, themeChoices, toggledChoice } from "../core/theme.ts";
import { studyTotals } from "../core/scheduling.ts";
import { modes, questionOrders } from "../core/types.ts";
import type { ViewAction } from "../core/view-actions.ts";
import { origins } from "../core/view-state.ts";
import type { LoadReport } from "../state/local-progress.ts";
import type { Preferences } from "../state/preferences.ts";
import type { PreferenceName } from "../state/storage-keys.ts";
import type { StudyProgressView } from "../state/study-controller.ts";
import { queryAll, type Dom } from "./dom.ts";
import type { RenderView } from "./screen.ts";
import type { StudyCardHost } from "./study/screen.ts";

export interface LayoutDeps {
  readonly dom: Dom;
  readonly course: CourseLabels;
  readonly preferences: Preferences;
  readonly cardHost: Pick<StudyCardHost, "refreshSlidePreview" | "refreshShortcuts">;
  readonly refreshStudy: () => void;
  readonly dispatchView: (action: ViewAction) => void;
}

export interface LayoutUi {
  renderChrome(view: RenderView): void;
  updateTotals(view: StudyProgressView): void;
  showConfiguredBank(bank: BankIndex, report: LoadReport): void;
  autoSlidePreview(): boolean;
  adaptFilters(): void;
  applyPreferences(): void;
  applyExternalPreference(name: PreferenceName): void;
  bindPreferenceEvents(): void;
  bindNavigationEvents(): void;
  bindMediaEvents(): void;
}

interface LayoutState {
  readonly deps: LayoutDeps;
  readonly modeButtons: readonly HTMLButtonElement[];
  readonly narrowScreen: MediaQueryList;
  readonly desktopSlideScreen: MediaQueryList;
  readonly darkScheme: MediaQueryList;
}

function updateTotals(dom: Dom, view: StudyProgressView): void {
  const { questions } = view.bank;
  const totals = studyTotals(questions, view.study.records, view.study.day);
  dom["daily-plan"].hidden = view.study.mode !== "practice";
  dom["questions-done"].textContent = `${String(totals.done)}/${String(questions.length)}`;
  dom["daily-due"].textContent = String(totals.due);
  dom["daily-recalled"].textContent = String(totals.recalled);
  dom["daily-plan-progress"].max = Math.max(questions.length, 1);
  dom["daily-plan-progress"].value = totals.done;
  dom["daily-plan-detail"].textContent = studyTotalsDetail(totals, questions.length);
  dom["parked-count"].textContent = String(totals.parked);
  dom["parked-count"].hidden = !totals.parked;
}

function renderChrome(state: LayoutState, view: RenderView): void {
  const { dom } = state.deps;
  const { mode, lecture, origin, paper } = view.study;
  for (const button of state.modeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset["mode"] === mode));
  }
  dom["lecture-filter"].value = lecture;
  dom["origin-filter"].value = origin;
  dom["paper-filter"].value = paper;
  dom["question-order"].value = view.questionOrder;
  renderReviewPause(dom, view.reviewsPaused);
  dom["filter-panel"].hidden = mode === "settings" || mode === "parked";
  dom["daily-plan-details"].hidden = mode === "settings" || mode === "parked";
  const active = [lecture, origin, paper].filter(value => value !== "all").length;
  dom["filter-summary"].textContent = active ? `Filters (${String(active)} active)` : "Filters";
  updateTotals(dom, view);
}

function renderReviewPause(dom: Dom, paused: boolean): void {
  const toggle = dom["reviews-pause-toggle"];
  const action = paused ? "Resume" : "Pause";
  toggle.textContent = action;
  toggle.setAttribute("aria-label", `${action} reviews`);
  toggle.classList.toggle("button-secondary", !paused);
  dom["settings-pause-reviews"].checked = paused;
}

function applyReviewPause({ dom, preferences, refreshStudy }: LayoutDeps): void {
  if (dom["daily-plan"].hidden) renderReviewPause(dom, preferences.get("reviewsPaused"));
  else refreshStudy();
}

function showConfiguredBank(deps: LayoutDeps, bank: BankIndex, report: LoadReport): void {
  const { dom, course } = deps;
  const lectureOptions = [
    new Option("All lectures", "all"),
    ...bank.lectureValues.map(number => new Option(lectureFilterLabel(course, number), number))
  ];
  dom["lecture-filter"].replaceChildren(...lectureOptions);
  const paperOptions = [
    new Option("All exam papers", "all"),
    ...bank.paperValues.map(paper => new Option(paperFilterLabel(course, paper), paper))
  ];
  dom["paper-filter"].replaceChildren(...paperOptions);
  const notice = report.revisionChanged
    ? ` Bank updated. ${String(report.preserved)} unchanged question records kept. ${String(report.cleared)} records for revised or removed questions cleared.`
    : "";
  dom["bank-title"].textContent = course.title;
  dom["exam-date-caption"].textContent = examCaption(bank.deadline);
  dom["bank-status"].textContent =
    `${course.title} · ${String(bank.questions.length)} questions · ${bank.custom ? "imported bank" : "default bank"}.${notice}`;
  dom["restore-bank"].disabled = !bank.custom;
}

function setQuestionSourcesOpen(dom: Dom, open: boolean): void {
  const toggle = dom["question-meta-toggle"];
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide sources" : "Show sources";
  dom["question-meta"].hidden = !open;
  dom["settings-show-sources"].checked = open;
}

function setSidebarCollapsed(state: LayoutState, collapsed: boolean): void {
  const { dom } = state.deps;
  const toggle = dom["sidebar-toggle"];
  const active = dom.quiz.ownerDocument.activeElement;
  if (
    collapsed &&
    !state.narrowScreen.matches &&
    (dom["sidebar-controls"].contains(active) || dom["sidebar-progress"].contains(active))
  ) {
    toggle.focus({ preventScroll: true });
  }
  dom["study-layout"].toggleAttribute("data-sidebar-collapsed", collapsed);
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.title = label;
}

function autoSlidePreview(state: LayoutState): boolean {
  return state.deps.preferences.get("slidePreview") ?? state.desktopSlideScreen.matches;
}

function applySlidePreview(state: LayoutState): void {
  const saved = state.deps.preferences.get("slidePreview");
  state.deps.dom["settings-slide-preview"].value = saved === null ? "auto" : String(saved);
  state.deps.cardHost.refreshSlidePreview(autoSlidePreview(state));
}

function applyShortcuts(deps: LayoutDeps): void {
  deps.cardHost.refreshShortcuts(deps.preferences.get("shortcuts"));
}

function applyQuestionOrder(deps: LayoutDeps): void {
  deps.dom["question-order"].value = deps.preferences.get("questionOrder");
}

function applyTheme(state: LayoutState): void {
  const { dom, preferences } = state.deps;
  const choice = preferences.get("theme");
  const shown = resolveTheme(choice, state.darkScheme.matches);
  dom["settings-theme"].value = choice;
  dom.quiz.ownerDocument.documentElement.dataset["theme"] = shown;
  const action = shown === "dark" ? "Switch to light theme" : "Switch to dark theme";
  dom["theme-toggle"].setAttribute("aria-label", action);
  dom["theme-toggle"].title = action;
}

function applyExternalPreference(state: LayoutState, name: PreferenceName): void {
  switch (name) {
    case "sidebarCollapsed":
      setSidebarCollapsed(state, state.deps.preferences.get("sidebarCollapsed"));
      return;
    case "slidePreview":
      applySlidePreview(state);
      return;
    case "sourcesOpen":
      setQuestionSourcesOpen(state.deps.dom, state.deps.preferences.get("sourcesOpen"));
      return;
    case "shortcuts":
      applyShortcuts(state.deps);
      return;
    case "questionOrder":
      applyQuestionOrder(state.deps);
      state.deps.refreshStudy();
      return;
    case "reviewsPaused":
      applyReviewPause(state.deps);
      return;
    case "theme":
      applyTheme(state);
      return;
    case "chartView":
    case "tourSeen":
      return;
  }
}

function bindPreferenceEvents(state: LayoutState): void {
  const { dom, preferences, refreshStudy } = state.deps;
  const saveSources = (open: boolean) => {
    preferences.set("sourcesOpen", open);
    setQuestionSourcesOpen(dom, open);
  };
  dom["question-meta-toggle"].addEventListener("click", () => {
    saveSources(!preferences.get("sourcesOpen"));
  });
  dom["settings-show-sources"].addEventListener("change", () => {
    saveSources(dom["settings-show-sources"].checked);
  });
  dom["sidebar-toggle"].addEventListener("click", () => {
    const collapsed = !preferences.get("sidebarCollapsed");
    preferences.set("sidebarCollapsed", collapsed);
    setSidebarCollapsed(state, collapsed);
  });
  dom["settings-slide-preview"].addEventListener("change", () => {
    const { value } = dom["settings-slide-preview"];
    preferences.set("slidePreview", value === "auto" ? null : value === "true");
    applySlidePreview(state);
  });
  dom["settings-shortcuts"].addEventListener("change", () => {
    preferences.set("shortcuts", dom["settings-shortcuts"].checked);
    applyShortcuts(state.deps);
  });
  dom["question-order"].addEventListener("change", () => {
    const { value } = dom["question-order"];
    if (!isOneOf(questionOrders, value)) return;
    preferences.set("questionOrder", value);
    refreshStudy();
  });
  dom["theme-toggle"].addEventListener("click", () => {
    preferences.set("theme", toggledChoice(preferences.get("theme"), state.darkScheme.matches));
    applyTheme(state);
  });
  dom["settings-theme"].addEventListener("change", () => {
    const { value } = dom["settings-theme"];
    if (!isOneOf(themeChoices, value)) return;
    preferences.set("theme", value);
    applyTheme(state);
  });
}

function bindReviewPauseEvents(deps: LayoutDeps): void {
  const { dom, preferences } = deps;
  const setPaused = (paused: boolean) => {
    preferences.set("reviewsPaused", paused);
    applyReviewPause(deps);
  };
  dom["settings-pause-reviews"].addEventListener("change", () => {
    setPaused(dom["settings-pause-reviews"].checked);
  });
  dom["reviews-pause-toggle"].addEventListener("click", () => {
    setPaused(!preferences.get("reviewsPaused"));
  });
}

function bindNavigationEvents(state: LayoutState): void {
  const { dom, dispatchView } = state.deps;
  for (const button of state.modeButtons) {
    const mode = button.dataset["mode"];
    if (!isOneOf(modes, mode)) continue;
    button.addEventListener("click", () => {
      dispatchView({ type: "set-mode", mode });
    });
  }
  dom["lecture-filter"].addEventListener("change", () => {
    dispatchView({ type: "set-lecture", lecture: dom["lecture-filter"].value });
  });
  dom["origin-filter"].addEventListener("change", () => {
    const { value } = dom["origin-filter"];
    if (isOneOf(origins, value)) dispatchView({ type: "set-origin", origin: value });
  });
  dom["paper-filter"].addEventListener("change", () => {
    dispatchView({ type: "set-paper", paper: dom["paper-filter"].value });
  });
}

function bindMediaEvents(state: LayoutState): void {
  state.narrowScreen.addEventListener("change", () => {
    state.deps.dom["filter-panel"].open = !state.narrowScreen.matches;
  });
  state.desktopSlideScreen.addEventListener("change", () => {
    if (state.deps.preferences.get("slidePreview") === null) applySlidePreview(state);
  });
  state.darkScheme.addEventListener("change", () => {
    applyTheme(state);
  });
}

export function createLayoutUi(deps: LayoutDeps): LayoutUi {
  const state: LayoutState = {
    deps,
    modeButtons: queryAll(deps.dom.quiz.ownerDocument, "[data-mode]", HTMLButtonElement),
    narrowScreen: window.matchMedia("(max-width: 47rem)"),
    desktopSlideScreen: window.matchMedia("(min-width: 64rem)"),
    darkScheme: window.matchMedia("(prefers-color-scheme: dark)")
  };
  return {
    renderChrome: view => {
      renderChrome(state, view);
    },
    updateTotals: view => {
      updateTotals(deps.dom, view);
    },
    showConfiguredBank: (bank, report) => {
      showConfiguredBank(deps, bank, report);
    },
    autoSlidePreview: () => autoSlidePreview(state),
    adaptFilters: () => {
      deps.dom["filter-panel"].open = !state.narrowScreen.matches;
    },
    applyPreferences: () => {
      setSidebarCollapsed(state, deps.preferences.get("sidebarCollapsed"));
      setQuestionSourcesOpen(deps.dom, deps.preferences.get("sourcesOpen"));
      applySlidePreview(state);
      applyShortcuts(deps);
      applyQuestionOrder(deps);
      applyTheme(state);
    },
    applyExternalPreference: name => {
      applyExternalPreference(state, name);
    },
    bindPreferenceEvents: () => {
      bindPreferenceEvents(state);
      bindReviewPauseEvents(deps);
    },
    bindNavigationEvents: () => {
      bindNavigationEvents(state);
    },
    bindMediaEvents: () => {
      bindMediaEvents(state);
    }
  };
}
