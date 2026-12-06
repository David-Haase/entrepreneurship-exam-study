import type { TranscriptReference } from "../../shared/transcript.ts";
import { isUnscored, questionFormat, type BankIndex } from "./bank.ts";
import { selectedOption } from "./card.ts";
import { calendarDate, dayFormatter } from "./dates.ts";
import type { AssistedSource } from "./labels.ts";
import { scopedQuestions } from "./queue.ts";
import { eligible, tomorrowReviews } from "./scheduling.ts";
import { canReviewAgain, type ActiveCard } from "./session.ts";
import { controlShortcuts, helpKeyForOptionCount } from "./shortcuts.ts";
import {
  previewSourceKind,
  primarySlide,
  slidePreviewAsset,
  type Citations,
  type SlidePreviewAsset,
  type SourceLink
} from "./sources.ts";
import type { CardContext, DeepReadonly, Feedback, StudyState } from "./types.ts";

export interface TranscriptPreview extends TranscriptReference {
  readonly questionId: string;
}

export interface SlidePreviewView {
  readonly visible: boolean;
  readonly peekOpen: boolean;
  readonly withSlidePreviewClass: boolean;
  readonly source: SourceLink | null;
  readonly asset: SlidePreviewAsset | null;
  readonly transcript?: TranscriptPreview;
  readonly peekNote: string;
}

export interface CardControlsView {
  readonly helpKey: string;
  readonly unknownHidden: boolean;
  readonly unknownLabel: string;
  readonly unknownShortcut: string | null;
  readonly unknownAriaControls: "slide-preview" | null;
  readonly unknownAriaExpanded: boolean | null;
  readonly assistedRevealHidden: boolean;
  readonly assistedRevealKeyVisible: boolean;
  readonly assistedRevealShortcut: string | null;
  readonly revealResponseHidden: boolean;
  readonly reviewAgainHidden: boolean;
  readonly reviewAgainShortcut: string | null;
  readonly reviewAgainTitle: string | null;
  readonly nextHidden: boolean;
  readonly nextLabel: string;
  readonly nextShortcut: string | null;
  readonly nextTitle: string | null;
  readonly parkHidden: boolean;
  readonly parkLabel: string;
  readonly expandShortcut: string | null;
  readonly expandTitle: string | null;
}

export interface EmptyView {
  readonly title: string;
  readonly message: string;
  readonly actionLabel: string | null;
}

export interface ControlFlags {
  readonly answered: boolean;
  readonly peekSource: AssistedSource | null;
  readonly peekOpen: boolean;
  readonly assisted: boolean;
  readonly shortcuts: boolean;
}

export function contextFeedback(context: DeepReadonly<CardContext>): DeepReadonly<Feedback> | null {
  return context.kind === "history" ? context.feedback : context.session.feedback;
}

export function contextSelected(context: DeepReadonly<CardContext>): number | null {
  return context.kind === "history" ? null : selectedOption(context.session);
}

function unknownLabel(card: ActiveCard, { peekSource, assisted }: ControlFlags): string {
  if (peekSource && assisted) return `Show ${peekSource} again`;
  if (peekSource) return `Practice with ${peekSource}`;
  const unscored = isUnscored(card.question);
  return unscored ? "Reveal answer" : "I don’t know";
}

function isLastParked(context: DeepReadonly<CardContext>, study: DeepReadonly<Pick<StudyState, "records">>): boolean {
  if (context.kind !== "session" || context.mode !== "parked") return false;
  return !context.session.items.slice(context.session.index + 1).some(item => study.records[item.id]?.parked);
}

function shortcut(enabled: boolean, value: string): string | null {
  return enabled ? value : null;
}

function unknownAria(canPeek: boolean, peekOpen: boolean) {
  return canPeek
    ? { unknownAriaControls: "slide-preview" as const, unknownAriaExpanded: peekOpen }
    : { unknownAriaControls: null, unknownAriaExpanded: null };
}

function selectHelpControls(card: ActiveCard, flags: ControlFlags) {
  const freeResponse = questionFormat(card.question).kind === "free-response";
  const helpKey = helpKeyForOptionCount(card.question.options.length);
  const canPeek = flags.peekSource !== null;
  const assistedRevealHidden = flags.answered || freeResponse || !flags.assisted;
  const assistedRevealKeyVisible = flags.peekOpen && !assistedRevealHidden;
  return {
    helpKey,
    unknownHidden: flags.answered || flags.peekOpen || (freeResponse && !canPeek),
    unknownLabel: unknownLabel(card, flags),
    unknownShortcut: shortcut(flags.shortcuts, helpKey),
    ...unknownAria(canPeek, flags.peekOpen),
    assistedRevealHidden,
    assistedRevealKeyVisible,
    assistedRevealShortcut: shortcut(assistedRevealKeyVisible && flags.shortcuts, helpKey),
    revealResponseHidden: flags.answered || !freeResponse
  };
}

function selectActionControls(
  card: ActiveCard,
  study: DeepReadonly<StudyState>,
  flags: Pick<ControlFlags, "answered" | "shortcuts">
) {
  const { context, question } = card;
  const feedback = contextFeedback(context);
  const awaiting = Boolean(feedback?.awaitingSelfRating);
  const isParked = context.kind === "session" && context.mode === "parked";
  return {
    reviewAgainHidden: context.kind !== "session" || !canReviewAgain(question, context.session, study),
    reviewAgainShortcut: shortcut(flags.shortcuts, controlShortcuts.reviewAgain.key),
    reviewAgainTitle: shortcut(flags.shortcuts, controlShortcuts.reviewAgain.title),
    nextHidden: context.kind === "history" || !flags.answered || awaiting,
    nextLabel: isLastParked(context, study) ? "Back to Parked" : "Next question",
    nextShortcut: shortcut(flags.shortcuts, controlShortcuts.next.key),
    nextTitle: shortcut(flags.shortcuts, controlShortcuts.next.title),
    parkHidden: context.kind === "history" || awaiting,
    parkLabel: isParked ? "Unpark question" : "Park for later",
    expandShortcut: shortcut(flags.shortcuts, controlShortcuts.expand.key),
    expandTitle: shortcut(flags.shortcuts, controlShortcuts.expand.title)
  };
}

export function selectControls(
  card: ActiveCard,
  study: DeepReadonly<StudyState>,
  flags: ControlFlags
): CardControlsView {
  return { ...selectHelpControls(card, flags), ...selectActionControls(card, study, flags) };
}

export function isPeekOpen(card: ActiveCard, canPeek: boolean): boolean {
  return canPeek && card.context.kind === "session" && card.context.session.openPeekId === card.question.id;
}

function slidePeekNote(card: ActiveCard, source: AssistedSource | null): string {
  const unscoredOrParked =
    isUnscored(card.question) || (card.context.kind === "session" && card.context.mode === "parked");
  return unscoredOrParked
    ? `Read the ${source ?? "slide"}, then try the question.`
    : "No score. You’ll see this question again.";
}

function previewSlide(citations: Citations, showSource: boolean, transcript?: TranscriptPreview) {
  const source = showSource && !transcript ? primarySlide(citations) : null;
  return { source, asset: slidePreviewAsset(source?.href) };
}

function previewTranscript(card: ActiveCard, citations: Citations, available: boolean): TranscriptPreview | undefined {
  const reference = citations.transcript;
  return available && reference ? { ...reference, questionId: card.question.id } : undefined;
}

export function selectSlidePreview(
  card: ActiveCard,
  citations: Citations,
  autoSlidePreview: boolean
): SlidePreviewView {
  const answered = contextFeedback(card.context) !== null;
  const sourceKind = previewSourceKind(citations);
  const peekOpen = isPeekOpen(card, !answered && sourceKind !== null);
  const transcript = previewTranscript(card, citations, answered || peekOpen);
  const { source, asset } = previewSlide(citations, autoSlidePreview || peekOpen, transcript);
  const visible = peekOpen || (answered && Boolean(asset ?? (autoSlidePreview && transcript)));
  return {
    visible,
    peekOpen,
    withSlidePreviewClass: answered && visible,
    source,
    asset,
    ...(transcript && { transcript }),
    peekNote: slidePeekNote(card, sourceKind)
  };
}

function nextDueMessage(active: readonly { readonly id: string }[], study: DeepReadonly<StudyState>): string {
  const nextDue = active
    .map(question => study.records[question.id]?.due)
    .filter((due): due is string => Boolean(due && due > study.day))
    .sort()[0];
  return nextDue
    ? `Next review on ${dayFormatter.format(calendarDate(nextDue))}.`
    : "You’ve seen every available question in this selection.";
}

export function selectEmptyView(bank: BankIndex, study: DeepReadonly<StudyState>, reviewsPaused: boolean): EmptyView {
  if (!bank.questions.length) {
    return { title: "Question bank unavailable", message: "This copy has no questions.", actionLabel: null };
  }
  const matching = scopedQuestions(bank.questions, study);
  if (!matching.length) {
    return { title: "No questions match", message: "Choose another lecture, origin or exam paper.", actionLabel: null };
  }
  const active = matching.filter(question => eligible(study.records[question.id], "practice"));
  if (!active.length) {
    return {
      title: "All matching questions are parked",
      message: "Open Parked to review or unpark them, or change your filters.",
      actionLabel: null
    };
  }
  if (reviewsPaused) {
    return {
      title: "No new cards or retries",
      message: "Resume reviews under Due now or in Settings.",
      actionLabel: null
    };
  }
  const earlyCount = tomorrowReviews(matching, study.records, study.day).length;
  const actionLabel =
    earlyCount > 0
      ? earlyCount === 1
        ? "Review tomorrow’s card"
        : `Review tomorrow’s cards (${String(earlyCount)})`
      : null;
  return { title: "Caught up for now", message: nextDueMessage(active, study), actionLabel };
}
