import { figureSource, isUnscored, questionFormat, type BankIndex } from "./bank.ts";
import { explanationForDisplay } from "./card.ts";
import {
  contextFeedback,
  contextSelected,
  isPeekOpen,
  selectControls,
  selectEmptyView,
  selectSlidePreview,
  type CardControlsView,
  type EmptyView,
  type SlidePreviewView
} from "./card-controls.ts";
import { calendarDate, shortDayFormatter } from "./dates.ts";
import { plural, recallAccuracy, type CourseLabels } from "./labels.ts";
import { lecturePage } from "./queue.ts";
import { isUnseen, recordedPractices, reviewRequested } from "./scheduling.ts";
import type { ActiveCard } from "./session.ts";
import { primarySlide, resolveCitations, type Citations } from "./sources.ts";
import type {
  CardContext,
  DeepReadonly,
  Feedback,
  ProgressRecord,
  Question,
  QuestionFormat,
  StudyState
} from "./types.ts";

export { selectEmptyView, selectSlidePreview, type CardControlsView, type EmptyView, type SlidePreviewView };

export interface ChoiceItemView {
  readonly index: number;
  readonly position: number;
  readonly keyLabel: string;
  readonly text: string;
  readonly shortcut: string | null;
  readonly state: "neutral" | "correct" | "incorrect";
  readonly statusLabel: string | null;
}

export interface FeedbackView {
  readonly title: string;
  readonly tone: "neutral" | "correct" | "incorrect";
  readonly answers: readonly ChoiceItemView[];
  readonly writtenAnswer: string | null;
  readonly explanation: string;
  readonly explanationLabel: string | null;
  readonly disputeNote: string | null;
  readonly awaitingSelfRating: boolean;
  readonly schedule: string;
}

export interface CardView {
  readonly questionId: string;
  readonly isHistory: boolean;
  readonly parkedActionsVisible: boolean;
  readonly examWording: { readonly visible: boolean; readonly text: string; readonly modified: boolean };
  readonly sampleBadge: string | null;
  readonly statusBadge: { readonly text: string; readonly repeat: boolean } | null;
  readonly lectureLabel: string;
  readonly citations: Citations;
  readonly stats: readonly string[];
  readonly stem: string;
  readonly figure: { readonly src: string; readonly alt: string; readonly caption: string } | null;
  readonly format: QuestionFormat;
  readonly answered: boolean;
  readonly choicesHidden: boolean;
  readonly choices: readonly ChoiceItemView[];
  readonly recallBoxHidden: boolean;
  readonly draftText: string;
  readonly controls: CardControlsView;
  readonly feedback: FeedbackView | null;
  readonly slidePreview: SlidePreviewView;
}

export interface CardViewOptions {
  readonly bank: BankIndex;
  readonly study: DeepReadonly<StudyState>;
  readonly course: CourseLabels;
  readonly shortcuts: boolean;
  readonly autoSlidePreview: boolean;
}

const defaultDisputeNote =
  "The official key conflicts with the lecture source. The official answer is shown here, but this item is not scored and does not affect progress.";
const selfRatingSchedule = "Compare your response with the expected response, then choose how soon to review it.";

function choiceStatusLabel(disputed: boolean, isCorrect: boolean, isSelected: boolean): string | null {
  if (!isCorrect && !isSelected) return null;
  if (disputed) {
    if (isCorrect && isSelected) return "Your choice · official key";
    return isCorrect ? "Official key" : "Your choice";
  }
  if (isCorrect && isSelected) return "Your correct answer";
  return isCorrect ? "Correct answer" : "Your answer";
}

function choiceOutcome(question: Question, index: number, selected: number | null, answered: boolean) {
  if (!answered || question.answer === null) return { state: "neutral" as const, statusLabel: null };
  const isCorrect = index === question.answer;
  const isSelected = selected === index;
  const state = isCorrect ? ("correct" as const) : isSelected ? ("incorrect" as const) : ("neutral" as const);
  return { state, statusLabel: choiceStatusLabel(Boolean(question.disputed), isCorrect, isSelected) };
}

function buildChoiceItem(
  card: ActiveCard,
  entry: { readonly index: number; readonly position: number },
  state: { readonly answered: boolean; readonly selected: number | null; readonly shortcuts: boolean }
): ChoiceItemView {
  const keyLabel = card.context.kind === "history" ? String.fromCharCode(65 + entry.index) : String(entry.position + 1);
  const shortcut = !state.answered && state.shortcuts && entry.position < 5 ? String(entry.position + 1) : null;
  const outcome = choiceOutcome(card.question, entry.index, state.selected, state.answered);
  return {
    index: entry.index,
    position: entry.position + 1,
    keyLabel,
    text: card.question.options[entry.index] ?? "",
    shortcut,
    ...outcome
  };
}

function reviewStatLabel(
  context: DeepReadonly<CardContext>,
  record: DeepReadonly<ProgressRecord>,
  day: string
): string | null {
  const feedback = contextFeedback(context);
  if (
    context.kind !== "session" ||
    context.mode !== "practice" ||
    !feedback ||
    feedback.awaitingSelfRating ||
    record.parked
  ) {
    return null;
  }
  if (reviewRequested(record)) return "Review due now";
  if (record.due && record.due > day) return `Review ${shortDayFormatter.format(calendarDate(record.due))}`;
  return null;
}

function accuracyStatLabel(question: Question, record: DeepReadonly<ProgressRecord>): string | null {
  const attempts = record.recallAttempts || 0;
  if (!attempts || isUnscored(question)) return null;
  const correct = record.recallCorrect || 0;
  const label = questionFormat(question).kind === "free-response" ? "marked known" : "correct";
  return `${String(correct)}/${String(attempts)} ${label} (${recallAccuracy({ correct, attempts })})`;
}

export function selectCardStats(
  question: Question,
  context: DeepReadonly<CardContext>,
  study: DeepReadonly<Pick<StudyState, "day" | "records">>
): readonly string[] {
  const record = context.kind === "history" ? context.record : study.records[question.id];
  const practices = record ? recordedPractices(record) : 0;
  if (!record || !practices) return [];
  const stats = [`${String(practices)} ${plural(practices, "practice")}`];
  const accuracy = accuracyStatLabel(question, record);
  if (accuracy) stats.push(accuracy);
  const review = reviewStatLabel(context, record, study.day);
  if (review) stats.push(review);
  return stats;
}

function feedbackTone(question: Question, feedback: DeepReadonly<Feedback>, selected: number | null) {
  if (feedback.assisted || selected === null || isUnscored(question)) return "neutral" as const;
  if (feedback.hard) return "incorrect" as const;
  return selected === question.answer ? ("correct" as const) : ("neutral" as const);
}

function writtenAnswerFor(card: ActiveCard, freeResponse: boolean): string | null {
  if (!freeResponse || card.context.kind !== "session") return null;
  return card.context.session.response?.trim() || null;
}

function disputeNoteFor(question: Question): string | null {
  return question.disputed ? question.disputeNote || defaultDisputeNote : null;
}

function selectFeedback(card: ActiveCard, allChoices: readonly ChoiceItemView[]): FeedbackView | null {
  const feedback = contextFeedback(card.context);
  if (!feedback) return null;
  const { question, context, optionOrder } = card;
  const selected = contextSelected(context);
  const freeResponse = questionFormat(question).kind === "free-response";
  const showChoice = (choice: ChoiceItemView) =>
    context.kind === "history" ||
    question.answer === null ||
    choice.index === selected ||
    choice.index === question.answer;
  const awaitingSelfRating = Boolean(feedback.awaitingSelfRating);
  return {
    title: feedback.sampleTitle || feedback.title,
    tone: feedbackTone(question, feedback, selected),
    answers: allChoices.filter(showChoice),
    writtenAnswer: writtenAnswerFor(card, freeResponse),
    explanation: context.kind === "session" ? explanationForDisplay(question, optionOrder) : question.explanation,
    explanationLabel: freeResponse ? "Expected response" : null,
    disputeNote: disputeNoteFor(question),
    awaitingSelfRating,
    schedule: awaitingSelfRating ? selfRatingSchedule : (feedback.schedule ?? "")
  };
}

function selectStatusBadge(
  card: ActiveCard,
  study: DeepReadonly<Pick<StudyState, "records" | "pendingPeeks">>,
  answered: boolean
): { readonly text: string; readonly repeat: boolean } | null {
  if (answered || card.context.kind !== "session") return null;
  const assisted = study.pendingPeeks[card.question.id] === true;
  const retry = card.context.entry.retry;
  const repeated = retry || !isUnseen(study.records[card.question.id]);
  const text = assisted ? "Assisted" : retry ? "Retry" : repeated ? "Review" : "New";
  return { text, repeat: assisted || repeated };
}

function selectFigure(bank: BankIndex, question: Question) {
  if (!question.figure) return null;
  return {
    src: figureSource(bank.bank, question) ?? question.figure,
    alt: question.figureAlt || "Question illustration",
    caption: question.figureCaption || ""
  };
}

function selectLectureLabel(question: Question): string {
  if (question.lecture <= 0) return "Historical exam material";
  const page = lecturePage(question);
  return `Lecture ${String(question.lecture)}${page < Number.MAX_SAFE_INTEGER ? ` · Slide ${String(page)}` : ""}`;
}

function selectDraftText(card: ActiveCard, study: DeepReadonly<Pick<StudyState, "drafts">>): string {
  if (card.context.kind !== "session") return "";
  const draft = study.drafts[card.question.id];
  return draft?.cleared ? "" : (draft?.text ?? card.context.session.response ?? "");
}

function sampleBadgeText(sampleNumber: number, adaptedExam: boolean): string | null {
  if (!sampleNumber) return null;
  return `${adaptedExam ? "Practice sample" : "Sample"} ${String(sampleNumber)}/3`;
}

export function selectCardView(card: ActiveCard, options: CardViewOptions): CardView {
  const { question, context, sampleNumber, optionOrder } = card;
  const adaptedExam = question.kind === "original" && sampleNumber > 1;
  const citations = resolveCitations(question, options.bank.bank, options.course, adaptedExam);
  const answered = contextFeedback(context) !== null;
  const format = questionFormat(question);
  const freeResponse = format.kind === "free-response";
  const choices = optionOrder.map((index, position) =>
    buildChoiceItem(
      card,
      { index, position },
      { answered, selected: contextSelected(context), shortcuts: options.shortcuts }
    )
  );
  const canPeek = !answered && primarySlide(citations) !== null;
  const assisted = context.kind === "session" && options.study.pendingPeeks[question.id] === true;
  return {
    questionId: question.id,
    isHistory: context.kind === "history",
    parkedActionsVisible: context.kind === "session" && context.mode === "parked",
    examWording: {
      visible: question.kind === "original",
      text: adaptedExam ? "Modified" : "Original wording",
      modified: adaptedExam
    },
    sampleBadge: sampleBadgeText(sampleNumber, adaptedExam),
    statusBadge: selectStatusBadge(card, options.study, answered),
    lectureLabel: selectLectureLabel(question),
    citations,
    stats: selectCardStats(question, context, options.study),
    stem: question.stem,
    figure: selectFigure(options.bank, question),
    format,
    answered,
    choicesHidden: freeResponse || answered,
    choices,
    recallBoxHidden: !freeResponse || answered,
    draftText: selectDraftText(card, options.study),
    controls: selectControls(card, options.study, {
      answered,
      canPeek,
      peekOpen: isPeekOpen(card, canPeek),
      assisted,
      shortcuts: options.shortcuts
    }),
    feedback: selectFeedback(card, choices),
    slidePreview: selectSlidePreview(card, citations, options.autoSlidePreview)
  };
}
