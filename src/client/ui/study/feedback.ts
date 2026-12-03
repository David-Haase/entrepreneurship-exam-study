import type { ChoiceItemView, FeedbackView } from "../../core/card-view.ts";
import type { Dom } from "../dom.ts";

const feedbackTextIds = [
  "feedback-title",
  "written-answer-text",
  "explanation",
  "explanation-label",
  "dispute-note",
  "schedule"
] as const;

export function buildChoiceRow(doc: Document, item: ChoiceItemView, answered: boolean): HTMLDivElement {
  const row = doc.createElement("div");
  row.className = "choice";
  const choice = answered ? doc.createElement("div") : doc.createElement("button");
  choice.className = "choice-row";
  if (choice instanceof HTMLButtonElement) {
    choice.type = "button";
    choice.dataset["answer"] = String(item.index);
    choice.dataset["position"] = String(item.position);
    if (item.shortcut !== null) choice.setAttribute("aria-keyshortcuts", item.shortcut);
  }
  const letter = doc.createElement("span");
  letter.className = "choice-letter";
  letter.setAttribute("aria-hidden", "true");
  letter.textContent = item.keyLabel;
  const copy = doc.createElement("span");
  copy.className = "choice-text";
  copy.textContent = item.text;
  choice.append(letter, copy);
  if (answered && item.statusLabel !== null) {
    choice.classList.add(item.state === "correct" ? "choice-correct" : "choice-incorrect");
    const status = doc.createElement("span");
    status.className = "choice-status";
    status.textContent = item.statusLabel;
    choice.append(status);
  }
  row.append(choice);
  return row;
}

export function renderFeedback(dom: Dom, feedback: FeedbackView): void {
  const doc = dom.feedback.ownerDocument;
  dom.feedback.hidden = false;
  dom["feedback-title"].classList.toggle("incorrect", feedback.tone === "incorrect");
  dom["feedback-title"].classList.toggle("correct", feedback.tone === "correct");
  dom["feedback-title"].textContent = feedback.title;
  dom["feedback-answers"].replaceChildren(...feedback.answers.map(item => buildChoiceRow(doc, item, true)));
  dom["feedback-answers"].hidden = feedback.answers.length === 0;
  dom["written-answer"].hidden = feedback.writtenAnswer === null;
  dom["written-answer-text"].textContent = feedback.writtenAnswer ?? "";
  dom.explanation.textContent = feedback.explanation;
  dom["explanation-label"].hidden = feedback.explanationLabel === null;
  dom["explanation-label"].textContent = feedback.explanationLabel ?? "";
  dom["dispute-note"].hidden = feedback.disputeNote === null;
  dom["dispute-note"].textContent = feedback.disputeNote ?? "";
  dom["self-rating"].hidden = !feedback.awaitingSelfRating;
  dom.schedule.textContent = feedback.schedule;
}

export function clearFeedback(dom: Dom): void {
  dom.feedback.hidden = true;
  dom["feedback-answers"].replaceChildren();
  dom["feedback-answers"].hidden = true;
  dom["written-answer"].hidden = true;
  dom["self-rating"].hidden = true;
  for (const id of feedbackTextIds) dom[id].textContent = "";
}
