import type { CardControlsView, EmptyView } from "../../core/card-controls.ts";
import type { CardView, ChoiceItemView } from "../../core/card-view.ts";
import { choiceShortcutKey, controlShortcuts, helpKeyForOptionCount } from "../../core/shortcuts.ts";
import { queryAll, type Dom } from "../dom.ts";
import { buildChoiceRow, clearFeedback, renderFeedback } from "./feedback.ts";
import type { SlideUi } from "./slides.ts";
import { renderCitations } from "./sources.ts";

function setShortcut(button: HTMLElement, shortcut: string | null, title: string | null = null): void {
  if (shortcut !== null) {
    button.setAttribute("aria-keyshortcuts", shortcut);
    if (title !== null) button.title = title;
  } else {
    button.removeAttribute("aria-keyshortcuts");
    button.removeAttribute("title");
  }
}

export function renderCardStats(dom: Dom, stats: readonly string[]): void {
  const row = dom["card-stats"];
  row.hidden = stats.length === 0;
  if (!stats.length) return;
  const doc = row.ownerDocument;
  row.replaceChildren(
    ...stats.map(label => {
      const item = doc.createElement("span");
      item.textContent = label;
      return item;
    })
  );
}

function renderCardHeader(dom: Dom, view: CardView): void {
  const wording = dom["exam-wording"];
  wording.hidden = !view.examWording.visible;
  wording.textContent = view.examWording.text;
  wording.toggleAttribute("data-modified", view.examWording.modified);
  const sampleBadge = dom["sample-status"];
  sampleBadge.hidden = view.sampleBadge === null;
  sampleBadge.textContent = view.sampleBadge ?? "";
  const status = dom["question-status"];
  status.hidden = view.statusBadge === null;
  if (view.statusBadge) {
    status.textContent = view.statusBadge.text;
    status.toggleAttribute("data-repeat", view.statusBadge.repeat);
  }
  dom["lecture-label"].textContent = view.lectureLabel;
}

function renderFigure(dom: Dom, figure: CardView["figure"]): void {
  dom["figure-wrap"].hidden = figure === null;
  if (!figure) return;
  dom["question-figure"].src = figure.src;
  dom["question-figure"].alt = figure.alt;
  dom["figure-caption"].textContent = figure.caption;
  dom["figure-caption"].hidden = !figure.caption;
}

function renderUnknownControl(dom: Dom, controls: CardControlsView): void {
  const unknown = dom["unknown-choice"];
  dom["unknown-key"].textContent = controls.helpKey;
  dom["assisted-reveal-key"].textContent = controls.helpKey;
  unknown.hidden = controls.unknownHidden;
  if (controls.unknownAriaControls !== null && controls.unknownAriaExpanded !== null) {
    unknown.setAttribute("aria-controls", controls.unknownAriaControls);
    unknown.setAttribute("aria-expanded", String(controls.unknownAriaExpanded));
  } else {
    unknown.removeAttribute("aria-controls");
    unknown.removeAttribute("aria-expanded");
  }
  dom["unknown-label"].textContent = controls.unknownLabel;
}

export function renderControlShortcuts(dom: Dom, controls: CardControlsView): void {
  setShortcut(dom["unknown-choice"], controls.unknownShortcut);
  setShortcut(dom["assisted-reveal"], controls.assistedRevealShortcut);
  setShortcut(dom["expand-slide"], controls.expandShortcut, controls.expandTitle);
  setShortcut(dom["review-again"], controls.reviewAgainShortcut, controls.reviewAgainTitle);
  setShortcut(dom["next-question"], controls.nextShortcut, controls.nextTitle);
}

export function renderChoiceShortcuts(dom: Dom, choices: readonly ChoiceItemView[]): void {
  const byPosition = new Map(choices.map(item => [String(item.position), item.shortcut]));
  for (const button of queryAll(dom.choices, "button[data-answer]", HTMLButtonElement)) {
    const shortcut = byPosition.get(button.dataset["position"] ?? "") ?? null;
    if (shortcut !== null) button.setAttribute("aria-keyshortcuts", shortcut);
    else button.removeAttribute("aria-keyshortcuts");
  }
}

export function renderGlobalShortcuts(dom: Dom, enabled: boolean): void {
  dom["settings-shortcuts"].checked = enabled;
  const { key, title } = controlShortcuts.expand;
  setShortcut(dom["tour-expand-slide"], enabled ? key : null, enabled ? title : null);
  setShortcut(dom["tour-review"], enabled ? controlShortcuts.reviewAgain.key : null);
  const tourButtons = queryAll(dom["quick-tour"], "button[data-tour-answer]", HTMLButtonElement);
  tourButtons.forEach((button, index) => {
    setShortcut(button, enabled ? choiceShortcutKey(index + 1) : null);
  });
  setShortcut(dom["tour-peek"], enabled ? helpKeyForOptionCount(tourButtons.length) : null);
}

export function renderDefaultControlShortcuts(dom: Dom, enabled: boolean): void {
  const when = (value: string) => (enabled ? value : null);
  setShortcut(dom["unknown-choice"], when("5"));
  setShortcut(dom["assisted-reveal"], null);
  setShortcut(dom["expand-slide"], when(controlShortcuts.expand.key), when(controlShortcuts.expand.title));
  setShortcut(dom["review-again"], when(controlShortcuts.reviewAgain.key), when(controlShortcuts.reviewAgain.title));
  setShortcut(dom["next-question"], when(controlShortcuts.next.key), when(controlShortcuts.next.title));
  for (const button of queryAll(dom.choices, "button[data-answer]", HTMLButtonElement)) {
    const shortcut = enabled ? choiceShortcutKey(Number(button.dataset["position"])) : null;
    if (shortcut !== null) button.setAttribute("aria-keyshortcuts", shortcut);
    else button.removeAttribute("aria-keyshortcuts");
  }
}

function renderControls(dom: Dom, controls: CardControlsView): void {
  renderUnknownControl(dom, controls);
  dom["assisted-reveal"].hidden = controls.assistedRevealHidden;
  dom["assisted-reveal-key"].hidden = !controls.assistedRevealKeyVisible;
  dom["reveal-response"].hidden = controls.revealResponseHidden;
  dom["review-again"].hidden = controls.reviewAgainHidden;
  dom["next-question"].hidden = controls.nextHidden;
  dom["next-question"].textContent = controls.nextLabel;
  dom["park-question"].textContent = controls.parkLabel;
  dom["park-question"].hidden = controls.parkHidden;
  renderControlShortcuts(dom, controls);
}

export function renderCard(dom: Dom, view: CardView, slides: SlideUi, preserveChoices = false): void {
  renderCardHeader(dom, view);
  renderCitations(dom, view.citations);
  renderCardStats(dom, view.stats);
  dom["question-title"].textContent = view.stem;
  renderFigure(dom, view.figure);
  dom.choices.hidden = view.choicesHidden;
  dom["recall-box"].hidden = view.recallBoxHidden;
  if (dom["recall-response"].value !== view.draftText) dom["recall-response"].value = view.draftText;
  if (preserveChoices) {
    renderChoiceShortcuts(dom, view.choices);
  } else {
    const doc = dom.choices.ownerDocument;
    const choiceNodes = view.answered ? [] : view.choices.map(item => buildChoiceRow(doc, item, false));
    dom.choices.replaceChildren(dom["choices-legend"], ...choiceNodes);
  }
  renderControls(dom, view.controls);
  if (view.feedback) renderFeedback(dom, view.feedback);
  else clearFeedback(dom);
  slides.renderPreview(view.slidePreview);
}

export function renderEmpty(dom: Dom, empty: EmptyView): void {
  dom["empty-title"].textContent = empty.title;
  dom["empty-message"].textContent = empty.message;
  dom["empty-action"].hidden = empty.actionLabel === null;
  if (empty.actionLabel !== null) dom["empty-action"].textContent = empty.actionLabel;
}
