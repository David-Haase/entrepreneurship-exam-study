import type { ExamAttempt, ExamAttemptItem } from "../../../shared/exams.ts";
import type { BankIndex } from "../bank.ts";
import { explanationForDisplay } from "../card.ts";
import { choiceItem, selectFigure, type CardView, type ChoiceItemView } from "../card-view.ts";
import { lectureFilterLabel, type CourseLabels } from "../labels.ts";
import { resolveCitations, type SourceLink } from "../sources.ts";
import { examQuestion } from "./session.ts";
import { itemOutcome, type ExamOutcome, type ExamScoring } from "./stats.ts";

export const reviewFilters = ["all", "wrong", "correct"] as const;
export type ReviewFilter = (typeof reviewFilters)[number];

export interface ReviewItemView {
  readonly outcome: ExamOutcome;
  readonly meta: string;
  readonly stem: string;
  readonly figure: CardView["figure"];
  readonly choices: readonly ChoiceItemView[];
  readonly explanation: string;
  readonly sources: readonly SourceLink[];
}

export interface ExamReviewView {
  readonly counts: Readonly<Record<ReviewFilter, number>>;
  readonly items: readonly ReviewItemView[];
}

const shows: Readonly<Record<ReviewFilter, (outcome: ExamOutcome) => boolean>> = {
  all: () => true,
  wrong: outcome => outcome === "wrong" || outcome === "unanswered",
  correct: outcome => outcome === "correct"
};

const removedItem = {
  stem: "This question was edited or removed in a newer question bank revision.",
  figure: null,
  choices: [],
  explanation: "",
  sources: []
};

function reviewItem(
  item: ExamAttemptItem,
  number: number,
  bank: BankIndex,
  context: { readonly course: CourseLabels; readonly scoring: ExamScoring }
): ReviewItemView {
  const { course } = context;
  const outcome = itemOutcome(item, context.scoring);
  const label = `Q${String(number + 1)}`;
  const question = examQuestion(item, bank);
  if (!question) return { outcome, meta: label, ...removedItem };
  const citations = resolveCitations(question, course, question.kind === "original" && item.sample > 1);
  const lectureLink = citations.lecture.kind === "link" ? citations.lecture.link : null;
  return {
    outcome,
    meta: [label, citations.origin, lectureFilterLabel(course, question.lecture)].join(" · "),
    stem: question.stem,
    figure: selectFigure(question),
    choices: item.optionOrder.map((index, position) =>
      choiceItem(question, { index, position }, { answered: true, selected: item.selected, shortcuts: false })
    ),
    explanation: explanationForDisplay(question, item.optionOrder, course.explanationOverrides),
    sources: [lectureLink, citations.examPage, citations.keyPage].filter(link => link !== null)
  };
}

export function examReview(
  attempt: ExamAttempt,
  bank: BankIndex,
  context: { readonly course: CourseLabels; readonly scoring: ExamScoring; readonly filter: ReviewFilter }
): ExamReviewView {
  const { filter } = context;
  const outcomes = attempt.items.map(item => itemOutcome(item, context.scoring));
  const count = (shown: ReviewFilter) => outcomes.filter(shows[shown]).length;
  return {
    counts: { all: count("all"), wrong: count("wrong"), correct: count("correct") },
    items: attempt.items.flatMap((item, number) =>
      shows[filter](outcomes[number] ?? "unscored") ? [reviewItem(item, number, bank, context)] : []
    )
  };
}
