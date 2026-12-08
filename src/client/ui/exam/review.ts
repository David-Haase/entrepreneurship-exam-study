import { isOneOf } from "../../../shared/decode.ts";
import type { ExamAttempt } from "../../../shared/exams.ts";
import type { BankIndex } from "../../core/bank.ts";
import { examReview, reviewFilters, type ReviewFilter, type ReviewItemView } from "../../core/exam/review.ts";
import {
  attemptStats,
  examDateLabel,
  examTimeLabel,
  type ExamOutcome,
  type ExamScoring
} from "../../core/exam/stats.ts";
import type { CourseLabels } from "../../core/labels.ts";
import { queryAll, type Dom } from "../dom.ts";
import { buildChoiceRow } from "../study/feedback.ts";
import { makeSourceLink } from "../study/sources.ts";

export interface ExamReview {
  render(attempt: ExamAttempt, bank: BankIndex): void;
}

const filterLabels: Readonly<Record<ReviewFilter, string>> = {
  all: "All",
  wrong: "Wrong & unanswered",
  correct: "Correct"
};
const outcomeLabels: Readonly<Record<ExamOutcome, string>> = {
  correct: "Correct",
  wrong: "Wrong",
  unanswered: "Unanswered",
  unscored: "Not scored"
};

function textElement<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text: string) {
  const element = doc.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function figureElement(doc: Document, figure: NonNullable<ReviewItemView["figure"]>): HTMLElement {
  const wrap = doc.createElement("figure");
  wrap.className = "question-figure";
  const image = doc.createElement("img");
  image.src = figure.src;
  image.alt = figure.alt;
  wrap.append(image);
  if (figure.caption) wrap.append(textElement(doc, "figcaption", "", figure.caption));
  return wrap;
}

function reviewCard(doc: Document, item: ReviewItemView): HTMLLIElement {
  const card = doc.createElement("li");
  card.className = "exam-review-item";
  card.dataset["outcome"] = item.outcome;
  const meta = textElement(doc, "p", "history-meta", `${item.meta} · `);
  meta.append(textElement(doc, "strong", "", outcomeLabels[item.outcome]));
  card.append(meta, textElement(doc, "p", "exam-review-stem", item.stem));
  if (item.figure) card.append(figureElement(doc, item.figure));
  card.append(...item.choices.map(choice => buildChoiceRow(doc, choice, true)));
  if (item.explanation) card.append(textElement(doc, "p", "explanation", item.explanation));
  if (item.sources.length) {
    const sources = textElement(doc, "p", "history-meta", "");
    for (const [index, source] of item.sources.entries()) {
      if (index) sources.append(" · ");
      sources.append(makeSourceLink(doc, source));
    }
    card.append(sources);
  }
  return card;
}

export function createExamReview(
  dom: Dom,
  context: { readonly course: CourseLabels; readonly scoring: ExamScoring },
  back: () => void
): ExamReview {
  let filter: ReviewFilter = "all";
  let shown: { readonly attempt: ExamAttempt; readonly bank: BankIndex } | null = null;
  const buttons = queryAll(dom["exam-review-filters"], "button[data-review-filter]", HTMLButtonElement);

  function render(attempt: ExamAttempt, bank: BankIndex): void {
    if (shown?.attempt.id !== attempt.id) filter = "all";
    shown = { attempt, bank };
    const stats = attemptStats(attempt, context.scoring);
    const review = examReview(attempt, bank, { ...context, filter });
    dom["exam-review-title"].textContent = attempt.label;
    dom["exam-review-score"].textContent = `${String(stats.correct)} / ${String(stats.total)}`;
    dom["exam-review-percent"].textContent = `${String(stats.percent)}%`;
    dom["exam-review-date"].textContent = examDateLabel(attempt);
    dom["exam-review-correct"].textContent = String(stats.correct);
    dom["exam-review-wrong"].textContent = String(stats.wrong);
    dom["exam-review-unanswered"].textContent = String(stats.unanswered);
    dom["exam-review-unscored-row"].hidden = stats.unscored === 0;
    dom["exam-review-unscored"].textContent = String(stats.unscored);
    dom["exam-review-time"].textContent = examTimeLabel(attempt);
    for (const button of buttons) {
      const value = button.dataset["reviewFilter"];
      if (!isOneOf(reviewFilters, value)) continue;
      button.textContent = `${filterLabels[value]} (${String(review.counts[value])})`;
      button.setAttribute("aria-pressed", String(value === filter));
    }
    const doc = dom["exam-review-list"].ownerDocument;
    dom["exam-review-list"].replaceChildren(...review.items.map(item => reviewCard(doc, item)));
  }

  dom["exam-review-back"].addEventListener("click", back);
  dom["exam-review-filters"].addEventListener("click", event => {
    const value = event.target instanceof HTMLElement ? event.target.dataset["reviewFilter"] : undefined;
    if (!isOneOf(reviewFilters, value) || !shown) return;
    filter = value;
    render(shown.attempt, shown.bank);
  });
  return { render };
}
