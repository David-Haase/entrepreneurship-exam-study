import type { CourseMeta } from "../../shared/course.ts";
import { isOneOf } from "../../shared/decode.ts";
import { sampleQuestion, shuffleOptionOrder } from "../core/card.ts";
import { slidePreviewAsset } from "../core/sources.ts";
import type { Mode, Question, Random } from "../core/types.ts";
import type { Preferences } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import { queryAll, type Dom } from "./dom.ts";
import type { PreviewOverride } from "./render-loop.ts";
import type { SlideUi } from "./study/slides.ts";

export interface TourDeps {
  readonly dom: Dom;
  readonly course: Pick<CourseMeta, "tour">;
  readonly store: Pick<ProgressStore, "bank" | "study">;
  readonly preferences: Preferences;
  readonly slides: Pick<SlideUi, "openViewer">;
  readonly random: Random;
  readonly render: () => void;
}

export interface TourUi {
  open(opener?: HTMLElement | null): void;
  wasOpened(): boolean;
  previewOverride(): PreviewOverride | null;
  bindEvents(): void;
}

interface TourState {
  readonly deps: TourDeps;
  readonly allSections: readonly HTMLElement[];
  readonly targets: Readonly<Record<string, HTMLElement>>;
  sections: readonly HTMLElement[];
  answers: readonly HTMLButtonElement[];
  step: number;
  answered: boolean;
  slideRevealed: boolean;
  sampleQuestion: Question | null;
  sampleNumber: number;
  opener: HTMLElement | null;
  wasOpened: boolean;
  scrollY: number;
  devicePanelWasOpen: boolean;
  highlighted: HTMLElement | null;
}

const modes: readonly Mode[] = ["practice", "parked", "history", "settings"];
const tourReviewHint = "Missed answers come back later in the session or the next day.";
const tourDevicesHint =
  "Copy your private resume link here or at the top of the page and open it on another device. Settings also lets you adjust review timing and back up your progress.";

function renderTourSample(state: TourState): void {
  const { dom, store } = state.deps;
  const bank = store.bank();
  if (!bank || !state.sampleQuestion) return;
  const sample = sampleQuestion(state.sampleQuestion, bank.variants, state.sampleNumber);
  const isExam = sample.kind === "original";
  const modified = isExam && state.sampleNumber > 1;
  dom["tour-sample-status"].textContent = `${modified ? "Practice sample" : "Sample"} ${String(state.sampleNumber)}/3`;
  const wording = dom["tour-exam-wording"];
  wording.hidden = !isExam;
  wording.textContent = modified ? "Modified" : "Original wording";
  wording.toggleAttribute("data-modified", modified);
  dom["tour-sample-stem"].textContent = sample.stem;
}

function applyTourHighlight(state: TourState, target: string | undefined): void {
  const { dom } = state.deps;
  state.highlighted?.removeAttribute("data-tour-highlight");
  state.highlighted = target ? (state.targets[target] ?? null) : null;
  dom["quick-tour"].toggleAttribute("data-walkthrough", state.highlighted !== null);
  dom["progress-tools"].open = target === "progress-tools" || state.devicePanelWasOpen;
}

function showTourStep(state: TourState, index: number): void {
  const { dom, render } = state.deps;
  const current = state.sections[index];
  if (!current) return;
  state.step = index;
  for (const section of state.allSections) section.hidden = section !== current;
  dom["tour-counter"].textContent = `${String(index + 1)} of ${String(state.sections.length)}`;
  dom["tour-title"].textContent = current.dataset["tourTitle"] ?? "";
  dom["tour-back"].hidden = index === 0;
  dom["tour-next"].textContent = state.sections[index + 1]?.dataset["tourEntry"] || "Done";
  applyTourHighlight(state, current.dataset["tourTarget"]);
  const dialog = dom["quick-tour"];
  if (!dialog.open) return;
  render();
  state.highlighted?.setAttribute("data-tour-highlight", "");
  dom["tour-title"].focus({ preventScroll: true });
  dialog.scrollTop = 0;
  if (state.highlighted) state.highlighted.scrollIntoView({ block: "start", behavior: "instant" });
  else window.scrollTo({ top: state.scrollY, behavior: "instant" });
}

function resetTourAnswers(state: TourState): void {
  const previous = state.answers;
  const order = shuffleOptionOrder(
    previous.map(button => button.textContent || ""),
    state.deps.random
  );
  state.answers = order
    .map(index => previous[index])
    .filter((button): button is HTMLButtonElement => button !== undefined);
  state.answers.forEach((button, index) => {
    button.disabled = false;
    button.classList.remove("choice-correct", "choice-incorrect");
    button.setAttribute("aria-keyshortcuts", String(index + 1));
    const badge = button.querySelector(".choice-letter");
    if (badge) badge.textContent = String(index + 1);
  });
  state.deps.dom["tour-peek"].before(...state.answers);
}

function openQuickTour(state: TourState, opener: HTMLElement | null = null): void {
  const { dom, course, store, preferences } = state.deps;
  const bank = store.bank();
  const dialog = dom["quick-tour"];
  if (!store.study() || !bank || dialog.open || dom.quiz.ownerDocument.querySelector("dialog[open]")) return;
  const exampleId = bank.variants.has(course.tour.sampleQuestionId)
    ? course.tour.sampleQuestionId
    : bank.variants.keys().next().value;
  state.sampleQuestion = exampleId !== undefined ? (bank.byId.get(exampleId) ?? null) : null;
  state.sections = state.allSections.filter(
    section => state.sampleQuestion !== null || section.dataset["tourTarget"] !== "sample-settings"
  );
  state.sampleNumber = 1;
  state.answered = false;
  state.slideRevealed = false;
  if (state.sampleQuestion) renderTourSample(state);
  state.opener = opener;
  state.scrollY = window.scrollY;
  state.devicePanelWasOpen = dom["progress-tools"].open;
  resetTourAnswers(state);
  dom["tour-slide"].hidden = true;
  dom["tour-peek"].hidden = false;
  dom["tour-peek-label"].textContent = "Practice with slide";
  dom["tour-score"].hidden = true;
  dom["tour-review-note"].textContent = tourReviewHint;
  dom["tour-devices"].textContent = tourDevicesHint;
  dialog.showModal();
  state.wasOpened = true;
  preferences.set("tourSeen", true);
  showTourStep(state, 0);
}

function focusAfterTourClose(dom: Dom, opener: HTMLElement | null): void {
  const fallback = !dom["question-view"].hidden
    ? dom["question-title"]
    : !dom["history-view"].hidden
      ? dom["history-title"]
      : !dom["parked-view"].hidden
        ? dom["parked-title"]
        : dom.quiz;
  (opener ?? fallback).focus({ preventScroll: true });
}

function closeQuickTour(state: TourState): void {
  const { dom, render } = state.deps;
  const dialog = dom["quick-tour"];
  if (!dialog.open) return;
  dialog.close();
  state.highlighted?.removeAttribute("data-tour-highlight");
  state.highlighted = null;
  dialog.removeAttribute("data-walkthrough");
  dom["progress-tools"].open = state.devicePanelWasOpen;
  render();
  window.scrollTo({ top: state.scrollY, behavior: "instant" });
  focusAfterTourClose(dom, state.opener);
}

function answerTourQuestion(state: TourState, choice: number | null): void {
  const { dom } = state.deps;
  if (state.step !== 0 || state.answered) return;
  state.answered = true;
  for (const button of state.answers) {
    button.disabled = true;
    const answer = Number(button.dataset["tourAnswer"]);
    button.classList.toggle("choice-correct", answer === 2);
    button.classList.toggle("choice-incorrect", choice === answer && answer !== 2);
  }
  const feedback = dom["tour-score"];
  feedback.textContent = state.slideRevealed
    ? "Practiced with slide. Revenue Streams is the answer. In Study, this card comes back for another try."
    : choice === 2
      ? "Correct. Revenue Streams captures how the business gets paid."
      : "The answer is Revenue Streams. The other blocks describe who you serve, how you reach them, or what you need.";
  dom["tour-peek"].hidden = true;
  feedback.hidden = false;
  feedback.focus();
}

function peekTourSlide(state: TourState): void {
  const { dom } = state.deps;
  if (state.slideRevealed) {
    answerTourQuestion(state, null);
    return;
  }
  state.slideRevealed = true;
  dom["tour-slide"].hidden = false;
  dom["tour-peek-label"].textContent = "Reveal answer";
  dom["tour-slide"].focus();
}

function queueTourSample(dom: Dom): void {
  dom["tour-review-note"].textContent =
    "Sample queued. In Study, this returns after 10–15 other questions when the queue allows.";
}

function expandTourSlide(deps: TourDeps): void {
  const { href, title } = deps.course.tour.slide;
  deps.slides.openViewer({ href, title, asset: slidePreviewAsset(href) });
}

function advanceTourStep(state: TourState): void {
  if (state.step < state.sections.length - 1) showTourStep(state, state.step + 1);
  else closeQuickTour(state);
}

function ignoreTourKey(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  );
}

function resolveStepZeroKey(state: TourState, key: string): (() => void) | null {
  if (/^[1-4]$/.test(key)) {
    const button = state.answers[Number(key) - 1];
    return button
      ? () => {
          answerTourQuestion(state, Number(button.dataset["tourAnswer"]));
        }
      : null;
  }
  if (key === "5") {
    return () => {
      peekTourSlide(state);
    };
  }
  return null;
}

function resolveStepOneKey(state: TourState, key: string): (() => void) | null {
  const lower = key.toLowerCase();
  if (lower === "r") {
    return () => {
      queueTourSample(state.deps.dom);
    };
  }
  if (lower === "f" && state.deps.preferences.get("shortcuts")) {
    return () => {
      expandTourSlide(state.deps);
    };
  }
  return null;
}

function resolveTourKeyAction(state: TourState, event: KeyboardEvent): (() => void) | null {
  const stepAction =
    state.step === 0 && !state.answered
      ? resolveStepZeroKey(state, event.key)
      : state.step === 1
        ? resolveStepOneKey(state, event.key)
        : null;
  if (stepAction) return stepAction;
  const onButton = event.target instanceof Element && Boolean(event.target.closest("button"));
  if ((event.key === "Enter" || event.key === " ") && !onButton) {
    return () => {
      advanceTourStep(state);
    };
  }
  return null;
}

function bindEvents(state: TourState): void {
  const { dom } = state.deps;
  const dialog = dom["quick-tour"];
  dom["open-tour"].addEventListener("click", () => {
    openQuickTour(state, dom["open-tour"]);
  });
  dom["tour-skip"].addEventListener("click", () => {
    closeQuickTour(state);
  });
  dom["tour-back"].addEventListener("click", () => {
    showTourStep(state, state.step - 1);
  });
  dom["tour-next-sample"].addEventListener("click", () => {
    state.sampleNumber = (state.sampleNumber % 3) + 1;
    renderTourSample(state);
  });
  dom["tour-next"].addEventListener("click", () => {
    advanceTourStep(state);
  });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    closeQuickTour(state);
  });
  for (const button of state.answers) {
    button.addEventListener("click", () => {
      answerTourQuestion(state, Number(button.dataset["tourAnswer"]));
    });
  }
  dom["tour-peek"].addEventListener("click", () => {
    peekTourSlide(state);
  });
  dom["tour-review"].addEventListener("click", () => {
    queueTourSample(dom);
  });
  dom["tour-expand-slide"].addEventListener("click", () => {
    expandTourSlide(state.deps);
  });
  dom["tour-park"].addEventListener("click", () => {
    dom["tour-review-note"].textContent = "Sample parked. In Study, you can bring it back from the Parked tab.";
  });
  dialog.addEventListener("keydown", event => {
    if (ignoreTourKey(event)) return;
    const action = resolveTourKeyAction(state, event);
    if (!action) return;
    event.preventDefault();
    action();
  });
}

function previewOverride(state: TourState): PreviewOverride | null {
  if (!state.deps.dom["quick-tour"].open) return null;
  const mode = state.sections[state.step]?.dataset["tourMode"];
  return isOneOf(modes, mode) ? { mode } : null;
}

export function createTourUi(deps: TourDeps): TourUi {
  const dialog = deps.dom["quick-tour"];
  const allSections = queryAll(dialog, "[data-tour-step]", HTMLElement);
  const state: TourState = {
    deps,
    allSections,
    targets: {
      "sample-settings": deps.dom["sample-settings"],
      "history-title": deps.dom["history-title"],
      "parked-title": deps.dom["parked-title"],
      "progress-tools": deps.dom["progress-tools"]
    },
    sections: allSections,
    answers: queryAll(dialog, "[data-tour-answer]", HTMLButtonElement),
    step: 0,
    answered: false,
    slideRevealed: false,
    sampleQuestion: null,
    sampleNumber: 1,
    opener: null,
    wasOpened: false,
    scrollY: 0,
    devicePanelWasOpen: false,
    highlighted: null
  };
  return {
    open: opener => {
      openQuickTour(state, opener ?? null);
    },
    wasOpened: () => state.wasOpened,
    previewOverride: () => previewOverride(state),
    bindEvents: () => {
      bindEvents(state);
    }
  };
}
