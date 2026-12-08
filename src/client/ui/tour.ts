import type { CourseMeta, TourPracticeQuestion } from "../../shared/course.ts";
import { isOneOf } from "../../shared/decode.ts";
import type { BankIndex } from "../core/bank.ts";
import { sampleCountFor, sampleQuestion, shuffleOptionOrder } from "../core/card.ts";
import { examWordingLabel, sampleBadgeText } from "../core/card-view.ts";
import {
  choiceShortcutKey,
  controlShortcuts,
  helpKeyForOptionCount,
  resolveTourKey,
  type TourKeyCommand
} from "../core/shortcuts.ts";
import { slidePreviewAsset } from "../core/sources.ts";
import { modes, type Mode, type Question, type Random } from "../core/types.ts";
import type { Preferences } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import { queryAll, type Dom } from "./dom.ts";
import type { SlideUi } from "./study/slides.ts";

export interface TourDeps {
  readonly dom: Dom;
  readonly course: Pick<CourseMeta, "tour">;
  readonly store: Pick<ProgressStore, "bank" | "study">;
  readonly preferences: Preferences;
  readonly slides: Pick<SlideUi, "openViewer">;
  readonly random: Random;
  readonly refreshStudy: () => void;
  readonly focusTarget: () => HTMLElement | null;
}

export interface TourUi {
  open(opener?: HTMLElement | null): void;
  wasOpened(): boolean;
  previewMode(): Mode | null;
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

const tourReviewHint = "Missed answers come back later in the session or the next day.";
const tourDevicesHint =
  "Copy your private resume link here or at the top of the page and open it on another device. Settings also lets you adjust review timing and back up your progress.";

function setKeyShortcut(button: HTMLElement, value: string | null): void {
  if (value !== null) button.setAttribute("aria-keyshortcuts", value);
  else button.removeAttribute("aria-keyshortcuts");
}

function populatePracticeQuestion(dom: Dom, question: TourPracticeQuestion): HTMLButtonElement[] {
  const doc = dom["quick-tour"].ownerDocument;
  dom["tour-prompt"].textContent = question.stem;
  const slideLabel = doc.createElement("strong");
  slideLabel.textContent = "Example slide.";
  dom["tour-slide"].replaceChildren(slideLabel, doc.createTextNode(` ${question.slideExcerpt}`));
  const buttons = question.options.map((option, index) => {
    const button = doc.createElement("button");
    button.className = "choice-row";
    button.type = "button";
    button.dataset["tourAnswer"] = String(index);
    const letter = doc.createElement("span");
    letter.className = "choice-letter";
    letter.setAttribute("aria-hidden", "true");
    letter.textContent = String(index + 1);
    button.append(letter, doc.createTextNode(option));
    return button;
  });
  const peekBadge = dom["tour-peek"].querySelector(".choice-letter");
  if (peekBadge) peekBadge.textContent = helpKeyForOptionCount(question.options.length);
  dom["tour-peek"].before(...buttons);
  return buttons;
}

function renderTourSample(state: TourState): void {
  const { dom, store } = state.deps;
  const bank = store.bank();
  if (!bank || !state.sampleQuestion) return;
  const sampleCount = sampleCountFor(state.sampleQuestion.id, bank.variants);
  const sample = sampleQuestion(state.sampleQuestion, bank.variants, state.sampleNumber);
  const isExam = sample.kind === "original";
  const modified = isExam && state.sampleNumber > 1;
  dom["tour-sample-status"].textContent = sampleBadgeText(state.sampleNumber, sampleCount, modified) ?? "";
  const wording = dom["tour-exam-wording"];
  wording.hidden = !isExam;
  wording.textContent = examWordingLabel(modified);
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
  const { dom, refreshStudy } = state.deps;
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
  refreshStudy();
  state.highlighted?.setAttribute("data-tour-highlight", "");
  dom["tour-title"].focus({ preventScroll: true });
  dialog.scrollTop = 0;
  if (state.highlighted) state.highlighted.scrollIntoView({ block: "start", behavior: "instant" });
  else window.scrollTo({ top: state.scrollY, behavior: "instant" });
}

function resetTourAnswers(state: TourState): void {
  const { dom, preferences, random } = state.deps;
  const shortcuts = preferences.get("shortcuts");
  const previous = state.answers;
  const order = shuffleOptionOrder(
    previous.map(button => button.textContent || ""),
    random
  );
  state.answers = order
    .map(index => previous[index])
    .filter((button): button is HTMLButtonElement => button !== undefined);
  state.answers.forEach((button, index) => {
    button.disabled = false;
    button.classList.remove("choice-correct", "choice-incorrect");
    setKeyShortcut(button, shortcuts ? choiceShortcutKey(index + 1) : null);
    const badge = button.querySelector(".choice-letter");
    if (badge) badge.textContent = String(index + 1);
  });
  setKeyShortcut(dom["tour-peek"], shortcuts ? helpKeyForOptionCount(state.answers.length) : null);
  setKeyShortcut(dom["tour-review"], shortcuts ? controlShortcuts.reviewAgain.key : null);
  dom["tour-peek"].before(...state.answers);
}

function tourSampleQuestion(bank: BankIndex, preferredId: string | undefined): Question | null {
  const id =
    preferredId !== undefined && bank.variants.has(preferredId) ? preferredId : bank.variants.keys().next().value;
  return id === undefined ? null : (bank.byId.get(id) ?? null);
}

function openQuickTour(state: TourState, opener: HTMLElement | null = null): void {
  const { dom, course, store, preferences } = state.deps;
  const bank = store.bank();
  const dialog = dom["quick-tour"];
  if (!store.study() || !bank || dialog.open || dom.quiz.ownerDocument.querySelector("dialog[open]")) return;
  state.sampleQuestion = tourSampleQuestion(bank, course.tour.sampleQuestionId);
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

function closeQuickTour(state: TourState): void {
  const { dom, refreshStudy, focusTarget } = state.deps;
  const dialog = dom["quick-tour"];
  if (!dialog.open) return;
  dialog.close();
  state.highlighted?.removeAttribute("data-tour-highlight");
  state.highlighted = null;
  dialog.removeAttribute("data-walkthrough");
  dom["progress-tools"].open = state.devicePanelWasOpen;
  refreshStudy();
  window.scrollTo({ top: state.scrollY, behavior: "instant" });
  (state.opener ?? focusTarget() ?? dom.quiz).focus({ preventScroll: true });
}

function answerTourQuestion(state: TourState, choice: number | null): void {
  const { dom, course } = state.deps;
  if (state.step !== 0 || state.answered) return;
  state.answered = true;
  const { answer: correctIndex, assistedFeedback, correctFeedback, incorrectFeedback } = course.tour.question;
  for (const button of state.answers) {
    button.disabled = true;
    const answer = Number(button.dataset["tourAnswer"]);
    button.classList.toggle("choice-correct", answer === correctIndex);
    button.classList.toggle("choice-incorrect", choice === answer && answer !== correctIndex);
  }
  const feedback = dom["tour-score"];
  feedback.textContent = state.slideRevealed
    ? assistedFeedback
    : choice === correctIndex
      ? correctFeedback
      : incorrectFeedback;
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

const tourQueuedNote = "Sample queued. In Study, this returns after 10–15 other questions when the queue allows.";
const tourParkedNote = "Sample parked. In Study, you can bring it back from the Parked tab.";

function expandTourSlide(deps: TourDeps): void {
  const { href, title } = deps.course.tour.slide;
  deps.slides.openViewer({ href, title, asset: slidePreviewAsset(href) });
}

function advanceTourStep(state: TourState): void {
  if (state.step < state.sections.length - 1) showTourStep(state, state.step + 1);
  else closeQuickTour(state);
}

function cycleTourSample(state: TourState): void {
  const bank = state.deps.store.bank();
  const count = bank && state.sampleQuestion ? sampleCountFor(state.sampleQuestion.id, bank.variants) : 0;
  if (count < 2) return;
  state.sampleNumber = (state.sampleNumber % count) + 1;
  renderTourSample(state);
}

function runTourCommand(state: TourState, command: TourKeyCommand): void {
  switch (command.kind) {
    case "answer": {
      const button = state.answers[command.position - 1];
      if (button) answerTourQuestion(state, Number(button.dataset["tourAnswer"]));
      return;
    }
    case "peek":
      peekTourSlide(state);
      return;
    case "review-again":
      state.deps.dom["tour-review-note"].textContent = tourQueuedNote;
      return;
    case "expand-slide":
      expandTourSlide(state.deps);
      return;
    case "advance":
      advanceTourStep(state);
  }
}

function bindClick<T>(button: HTMLElement, handler: (value: T) => void, value: T): void {
  button.addEventListener("click", () => {
    handler(value);
  });
}

function bindTourKeydown(state: TourState): void {
  state.deps.dom["quick-tour"].addEventListener("keydown", event => {
    const interactiveTarget = event.target instanceof Element && Boolean(event.target.closest("button"));
    const command = resolveTourKey(event, {
      enabled: state.deps.preferences.get("shortcuts"),
      step: state.step,
      answered: state.answered,
      optionCount: state.answers.length,
      interactiveTarget
    });
    if (!command) return;
    event.preventDefault();
    runTourCommand(state, command);
  });
}

function bindEvents(state: TourState): void {
  const { dom } = state.deps;
  const setNote = (note: string) => {
    dom["tour-review-note"].textContent = note;
  };
  dom["open-tour"].addEventListener("click", () => {
    openQuickTour(state, dom["open-tour"]);
  });
  dom["tour-back"].addEventListener("click", () => {
    showTourStep(state, state.step - 1);
  });
  dom["quick-tour"].addEventListener("cancel", event => {
    event.preventDefault();
    closeQuickTour(state);
  });
  bindClick(dom["tour-skip"], closeQuickTour, state);
  bindClick(dom["tour-next-sample"], cycleTourSample, state);
  bindClick(dom["tour-next"], advanceTourStep, state);
  bindClick(dom["tour-peek"], peekTourSlide, state);
  bindClick(dom["tour-review"], setNote, tourQueuedNote);
  bindClick(dom["tour-park"], setNote, tourParkedNote);
  bindClick(dom["tour-expand-slide"], expandTourSlide, state.deps);
  for (const button of state.answers) {
    button.addEventListener("click", () => {
      answerTourQuestion(state, Number(button.dataset["tourAnswer"]));
    });
  }
  bindTourKeydown(state);
}

function previewMode(state: TourState): Mode | null {
  if (!state.deps.dom["quick-tour"].open) return null;
  const mode = state.sections[state.step]?.dataset["tourMode"];
  return isOneOf(modes, mode) ? mode : null;
}

export function createTourUi(deps: TourDeps): TourUi {
  const dialog = deps.dom["quick-tour"];
  const allSections = queryAll(dialog, "[data-tour-step]", HTMLElement);
  const answers = populatePracticeQuestion(deps.dom, deps.course.tour.question);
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
    answers,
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
    previewMode: () => previewMode(state),
    bindEvents: () => {
      bindEvents(state);
    }
  };
}
