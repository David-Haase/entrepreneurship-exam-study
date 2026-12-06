import type { CardView } from "../../core/card-view.ts";
import { resolveStudyKey, type StudyKeyCommand } from "../../core/shortcuts.ts";
import type { StudyAction } from "../../core/study-actions.ts";
import { queryAll, type Dom } from "../dom.ts";
import type { SlideUi } from "./slides.ts";

export interface StudyEventsDeps {
  readonly dom: Dom;
  readonly slides: SlideUi;
  readonly shortcutsEnabled: () => boolean;
  readonly currentCard: () => CardView | null;
  readonly dispatch: (action: StudyAction) => void;
}

interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

function runKeyCommand(deps: StudyEventsDeps, command: StudyKeyCommand): void {
  switch (command.kind) {
    case "close-viewer":
      deps.slides.closeViewer();
      return;
    case "expand-slide":
      deps.slides.expandCurrent();
      return;
    case "reveal-response":
      deps.dispatch({ type: "reveal-response", response: deps.dom["recall-response"].value });
      return;
    case "action":
      deps.dispatch(command.action);
  }
}

function handleKeydown(deps: StudyEventsDeps, event: KeyboardEvent): void {
  const doc = deps.dom.quiz.ownerDocument;
  const target = event.target instanceof Element ? event.target : null;
  const command = resolveStudyKey(event, {
    enabled: deps.shortcutsEnabled(),
    slideViewerOpen: deps.slides.isViewerOpen(),
    dialogOpen: Boolean(doc.querySelector("dialog[open]")),
    editableTarget: target === null || Boolean(target.closest("input, textarea, select, [contenteditable]")),
    interactiveTarget:
      target !== null &&
      target !== deps.dom["next-question"] &&
      Boolean(target.closest("button, a[href], summary, #transcript-preview")),
    card: deps.currentCard(),
    slideExpandable: deps.slides.isExpandable()
  });
  if (!command) return;
  event.preventDefault();
  runKeyCommand(deps, command);
}

function bindSwipeEvents(deps: StudyEventsDeps): void {
  let reviewTouch: TouchPoint | null = null;
  const feedback = deps.dom.feedback;
  feedback.addEventListener(
    "touchstart",
    event => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      const canContinue = !(deps.currentCard()?.controls.nextHidden ?? true);
      reviewTouch = touch && canContinue ? { x: touch.clientX, y: touch.clientY } : null;
    },
    { passive: true }
  );
  feedback.addEventListener("touchcancel", () => {
    reviewTouch = null;
  });
  feedback.addEventListener("touchend", event => {
    const start = reviewTouch;
    reviewTouch = null;
    const touch = event.touches.length === 0 && event.changedTouches.length === 1 ? event.changedTouches[0] : undefined;
    if (!start || !touch) return;
    const distance = start.x - touch.clientX;
    if (distance >= 72 && distance > 1.5 * Math.abs(start.y - touch.clientY)) deps.dispatch({ type: "next" });
  });
}

function bindChoiceAndPeekEvents(deps: StudyEventsDeps): void {
  const { dom, dispatch } = deps;
  dom["question-form"].addEventListener("submit", event => {
    event.preventDefault();
  });
  dom.choices.addEventListener("click", event => {
    const target = event.target instanceof Element ? event.target.closest("button[data-answer]") : null;
    if (target instanceof HTMLButtonElement) dispatch({ type: "answer", selected: Number(target.dataset["answer"]) });
  });
  dom["unknown-choice"].addEventListener("click", () => {
    dispatch({ type: "peek-slide" });
  });
  dom["hide-slide"].addEventListener("click", () => {
    dispatch({ type: "hide-slide" });
  });
  dom["assisted-reveal"].addEventListener("click", () => {
    dispatch({ type: "answer", selected: null });
  });
}

function bindResponseAndNavigationEvents(deps: StudyEventsDeps): void {
  const { dom, dispatch } = deps;
  dom["recall-response"].addEventListener("input", () => {
    dispatch({ type: "update-draft", text: dom["recall-response"].value });
  });
  for (const button of queryAll(dom["self-rating"], "button[data-self-rating]", HTMLButtonElement)) {
    const rating = button.dataset["selfRating"];
    if (rating === "hard" || rating === "easy") {
      button.addEventListener("click", () => {
        dispatch({ type: "self-rate", rating });
      });
    }
  }
  dom["reveal-response"].addEventListener("click", () => {
    dispatch({ type: "reveal-response", response: dom["recall-response"].value });
  });
  dom["next-question"].addEventListener("click", () => {
    dispatch({ type: "next" });
  });
  dom["review-again"].addEventListener("click", () => {
    dispatch({ type: "review-again" });
  });
}

export function mountStudyEvents(deps: StudyEventsDeps): void {
  const doc = deps.dom.quiz.ownerDocument;
  bindChoiceAndPeekEvents(deps);
  bindResponseAndNavigationEvents(deps);
  doc.addEventListener("keydown", event => {
    handleKeydown(deps, event);
  });
  bindSwipeEvents(deps);
  deps.dom["park-question"].addEventListener("click", () => {
    deps.dispatch({ type: "park-toggle" });
  });
  deps.dom["empty-action"].addEventListener("click", () => {
    if (!deps.dom["empty-view"].hidden) deps.dispatch({ type: "queue-tomorrow" });
  });
}
