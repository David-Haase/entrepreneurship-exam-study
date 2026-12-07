import { isProgressQuestion, isUnscored, questionFormat, type BankIndex } from "./bank.ts";
import { setSampleFeedback } from "./card.ts";
import { bankIdentity } from "./fingerprint.ts";
import { historyResultLabel, type CourseLabels } from "./labels.ts";
import { currentKey, scopedQuestions } from "./queue.ts";
import { nextStamp } from "./records.ts";
import {
  dueDateFor,
  markAttemptSeen,
  nextSchedule,
  recordAttempt,
  tomorrowReviews,
  type SchedulePlan,
  type SeenAttemptOptions
} from "./scheduling.ts";
import { addRetry, advance, canReviewAgain, currentSession, type ActiveCard, type PrepareEnv } from "./session.ts";
import { assistedSourceFor, hasTranscriptSource, previewSourceKind, resolveCitations } from "./sources.ts";
import type {
  FocusTarget,
  Question,
  QuestionOrder,
  ReviewResult,
  SamplingPreferences,
  Session,
  SessionItem,
  StudyState
} from "./types.ts";

export type StudyAction =
  | { readonly type: "answer"; readonly selected: number | null }
  | { readonly type: "peek-slide" }
  | { readonly type: "hide-slide" }
  | { readonly type: "transcript-opened"; readonly questionId: string }
  | { readonly type: "reveal-response"; readonly response: string }
  | { readonly type: "self-rate"; readonly rating: "easy" | "hard" }
  | { readonly type: "review-again" }
  | { readonly type: "park-toggle" }
  | { readonly type: "next" }
  | { readonly type: "queue-tomorrow" }
  | { readonly type: "update-draft"; readonly text: string };

export type ActionOutcome =
  | { readonly kind: "ignored" }
  | { readonly kind: "view-saved" }
  | {
      readonly kind: "changed";
      readonly focus?: FocusTarget;
      readonly announce?: string;
      readonly sync: boolean;
      readonly closeParked?: { readonly focusId: string | undefined };
    };

export interface StudyEnv extends PrepareEnv {
  readonly now: () => number;
  readonly nextAttemptId: () => string;
}

export interface StudyActionContext {
  readonly bank: BankIndex;
  readonly sampling: SamplingPreferences;
  readonly questionOrder: QuestionOrder;
  readonly reviewsPaused: boolean;
  readonly course: CourseLabels;
  readonly env: StudyEnv;
  readonly displayedCard: ActiveCard | null;
}

interface ActiveTarget {
  readonly question: Question;
  readonly session: Session;
  readonly entry: SessionItem;
}

const ignored: ActionOutcome = { kind: "ignored" };

function schedulePlan(study: StudyState, bank: BankIndex): SchedulePlan {
  return { day: study.day, reviewSettings: study.reviewSettings, consolidationDay: bank.consolidationDay };
}

function seenOptions(study: StudyState, context: StudyActionContext, retry: boolean): SeenAttemptOptions {
  return {
    day: study.day,
    mode: study.mode,
    now: context.env.now(),
    retry,
    nextAttemptId: context.env.nextAttemptId
  };
}

function sessionOf(study: StudyState, context: StudyActionContext): Session {
  return currentSession(study, context.bank, {
    questionOrder: context.questionOrder,
    random: context.env.random,
    sampling: context.sampling
  });
}

function retryContext(study: StudyState, context: StudyActionContext) {
  return {
    study,
    bank: context.bank,
    random: context.env.random,
    sampling: context.sampling,
    reviewsPaused: context.reviewsPaused
  };
}

function activeEntry(study: StudyState, context: StudyActionContext) {
  const session = sessionOf(study, context);
  const entry = session.items[session.index];
  const canonical = entry ? context.bank.byId.get(entry.id) : undefined;
  return { session, entry, canonical };
}

function finishAssistedAttempt(
  study: StudyState,
  context: StudyActionContext,
  target: ActiveTarget & { readonly sampleNumber: number }
): ActionOutcome | null {
  const { question, session, entry, sampleNumber } = target;
  if (study.pendingPeeks[question.id] !== true) return null;
  Reflect.deleteProperty(study.pendingPeeks, question.id);
  session.openPeekId = null;
  const record = markAttemptSeen(study.records[question.id], seenOptions(study, context, entry.retry));
  record.lastResult = "assisted";
  let schedule = "";
  if (isProgressQuestion(question)) {
    record.due = dueDateFor(study.day, 1, record.recallStreak || 0, context.bank.consolidationDay);
    if (study.mode === "practice") {
      schedule = addRetry(session, entry, retryContext(study, context))
        ? "Try it from memory after 10–15 other questions."
        : "Try it from memory tomorrow.";
    }
  }
  study.records[question.id] = record;
  session.feedback = {
    title: historyResultLabel(record, assistedSourceFor(question, context.course)),
    assisted: true,
    schedule
  };
  setSampleFeedback(session, sampleNumber);
  return { kind: "changed", focus: "feedback-title", sync: true };
}

function applyUnscoredAnswer(study: StudyState, context: StudyActionContext, target: ActiveTarget): ActionOutcome {
  study.records[target.question.id] = markAttemptSeen(
    study.records[target.question.id],
    seenOptions(study, context, target.entry.retry)
  );
  target.session.feedback = { title: "Self-study question", schedule: "This question is ungraded." };
  return { kind: "changed", focus: "feedback-title", sync: true };
}

function applyGradedAnswer(
  study: StudyState,
  context: StudyActionContext,
  target: ActiveTarget & { readonly sampleNumber: number; readonly selected: number | null }
): ActionOutcome {
  const { question, session, entry, sampleNumber, selected } = target;
  const unknown = selected === null;
  const correct = !unknown && selected === question.answer;
  const hard = !correct;
  const result: ReviewResult = correct ? "correct" : unknown ? "needs-review" : "incorrect";
  const next = recordAttempt(study.records[question.id], question, {
    ...seenOptions(study, context, entry.retry),
    plan: schedulePlan(study, context.bank),
    hard,
    result
  });
  if (next) study.records[question.id] = next;
  if (hard && (study.mode === "practice" || !unknown)) addRetry(session, entry, retryContext(study, context));
  session.feedback = { title: unknown ? "Answer revealed" : correct ? "Correct" : "Incorrect", hard };
  setSampleFeedback(session, sampleNumber);
  return { kind: "changed", focus: "feedback-title", sync: true };
}

function displayedTarget(study: StudyState, context: StudyActionContext) {
  const card = context.displayedCard;
  if (card?.context.kind !== "session" || card.context.mode !== study.mode) return null;
  const session = study.sessions[currentKey(study, context.bank)];
  const entry = session?.items[session.index];
  if (session !== card.context.session || !entry || entry !== card.context.entry) return null;
  if (context.bank.byId.get(entry.id) !== card.canonical) return null;
  return { session, entry, question: card.question, sampleNumber: card.sampleNumber, optionOrder: card.optionOrder };
}

function applyAnswer(study: StudyState, context: StudyActionContext, selected: number | null): ActionOutcome {
  const target = displayedTarget(study, context);
  if (!target || target.session.feedback || questionFormat(target.question).kind === "free-response") return ignored;
  const { session, question } = target;
  if (selected !== null && !target.optionOrder.includes(selected)) return ignored;
  session.selected = selected;
  const assisted = finishAssistedAttempt(study, context, target);
  if (assisted) return assisted;
  session.openPeekId = null;
  if (isUnscored(question)) return applyUnscoredAnswer(study, context, target);
  return applyGradedAnswer(study, context, { ...target, selected });
}

function applyPeekSlide(study: StudyState, context: StudyActionContext): ActionOutcome {
  const target = displayedTarget(study, context);
  if (!target || target.session.feedback) return ignored;
  const { question, session, entry } = target;
  const citations = resolveCitations(question, context.course, false);
  const sourceKind = previewSourceKind(citations);
  if (sourceKind === null) return applyAnswer(study, context, null);
  if (sourceKind !== "transcript") study.pendingPeeks[entry.id] = true;
  session.openPeekId = entry.id;
  return { kind: "changed", focus: "hide-slide", sync: false };
}

function applyTranscriptOpened(study: StudyState, context: StudyActionContext, questionId: string): ActionOutcome {
  const target = displayedTarget(study, context);
  if (!target || target.entry.id !== questionId || target.session.openPeekId !== questionId) return ignored;
  if (
    target.session.feedback ||
    !hasTranscriptSource(target.question, context.course) ||
    study.pendingPeeks[questionId]
  ) {
    return ignored;
  }
  study.pendingPeeks[questionId] = true;
  return { kind: "changed", sync: false };
}

function applyHideSlide(study: StudyState, context: StudyActionContext): ActionOutcome {
  sessionOf(study, context).openPeekId = null;
  return { kind: "changed", focus: "unknown-choice", sync: false };
}

function applyRevealResponse(study: StudyState, context: StudyActionContext, response: string): ActionOutcome {
  const { session, entry, canonical } = activeEntry(study, context);
  if (!entry || !canonical || questionFormat(canonical).kind !== "free-response" || session.feedback) return ignored;
  session.response = response;
  const assisted = finishAssistedAttempt(study, context, { question: canonical, session, entry, sampleNumber: 0 });
  if (assisted) return assisted;
  const awaitingSelfRating = Boolean(canonical.selfAssess) && !isUnscored(canonical);
  session.feedback = {
    awaitingSelfRating,
    title: awaitingSelfRating ? "Compare your response" : "Self-study question",
    hard: false,
    schedule: awaitingSelfRating ? "" : "No score or spaced-review progress is recorded for this self-study item."
  };
  if (!awaitingSelfRating) {
    study.records[canonical.id] = markAttemptSeen(
      study.records[canonical.id],
      seenOptions(study, context, entry.retry)
    );
  }
  return { kind: "changed", focus: "feedback-title", sync: !awaitingSelfRating };
}

function applySelfRate(study: StudyState, context: StudyActionContext, rating: "easy" | "hard"): ActionOutcome {
  const { session, entry, canonical } = activeEntry(study, context);
  if (!entry || !canonical || !session.feedback?.awaitingSelfRating) return ignored;
  const hard = rating === "hard";
  const next = recordAttempt(study.records[canonical.id], canonical, {
    ...seenOptions(study, context, entry.retry),
    plan: schedulePlan(study, context.bank),
    hard,
    result: hard ? "needs-review" : "self-assessed"
  });
  if (next) study.records[canonical.id] = next;
  if (hard) addRetry(session, entry, retryContext(study, context));
  advance(session, study, context.bank, context.env);
  return { kind: "changed", focus: "question-title", sync: true };
}

function applyReviewAgain(study: StudyState, context: StudyActionContext): ActionOutcome {
  if (study.mode !== "practice") return ignored;
  const target = displayedTarget(study, context);
  if (!target) return ignored;
  const { session, entry, question } = target;
  if (!canReviewAgain(question, session, study)) return ignored;
  const existing = study.records[question.id];
  if (!existing) return ignored;
  const scheduled = nextSchedule(existing, true, schedulePlan(study, context.bank));
  scheduled.lastResult = "needs-review";
  scheduled.syncReviewedAt = nextStamp(context.env.now(), scheduled.syncReviewedAt || 0);
  study.records[question.id] = scheduled;
  const announce = addRetry(session, entry, retryContext(study, context))
    ? "Review again later in this session."
    : "Review again tomorrow.";
  advance(session, study, context.bank, context.env);
  return { kind: "changed", focus: "question-title", announce, sync: true };
}

function applyParkToggle(study: StudyState, context: StudyActionContext): ActionOutcome {
  const { session, entry } = activeEntry(study, context);
  if (!entry) return ignored;
  const existing = study.records[entry.id];
  const parked = study.mode !== "parked";
  study.records[entry.id] = {
    ...existing,
    parked,
    syncParkedAt: nextStamp(context.env.now(), existing?.syncParkedAt || 0)
  };
  const announce = parked ? "Question parked." : "Question unparked.";
  if (parked) {
    advance(session, study, context.bank, context.env);
    return { kind: "changed", focus: "question-title", announce, sync: true };
  }
  const focusId = session.items.slice(session.index + 1).find(item => study.records[item.id]?.parked)?.id;
  return { kind: "changed", announce, sync: true, closeParked: { focusId } };
}

function applyNext(study: StudyState, context: StudyActionContext): ActionOutcome {
  if (study.mode === "history") return ignored;
  const session = sessionOf(study, context);
  if (!session.feedback || session.feedback.awaitingSelfRating) return ignored;
  advance(session, study, context.bank, context.env);
  return { kind: "changed", focus: "question-title", sync: false };
}

function applyQueueTomorrow(study: StudyState, context: StudyActionContext): ActionOutcome {
  if (study.mode !== "practice" || context.reviewsPaused) return ignored;
  const early = tomorrowReviews(scopedQuestions(context.bank.questions, study), study.records, study.day);
  if (!early.length) return ignored;
  const now = context.env.now();
  for (const question of early) {
    const record = study.records[question.id];
    if (!record) continue;
    study.records[question.id] = { ...record, reviewRequestedAt: nextStamp(now, record.syncReviewedAt || 0) };
  }
  const announce =
    early.length === 1 ? "Tomorrow’s review is ready." : `${String(early.length)} reviews moved to today’s queue.`;
  return { kind: "changed", focus: "question-title", announce, sync: true };
}

function applyUpdateDraft(study: StudyState, context: StudyActionContext, text: string): ActionOutcome {
  const { session, canonical } = activeEntry(study, context);
  session.response = text;
  if (canonical) {
    study.drafts[canonical.id] = {
      text,
      cleared: false,
      updatedAt: context.env.preciseNow(),
      writer: context.env.writerId,
      signature: bankIdentity({ id: canonical.id, question: canonical })
    };
  }
  return { kind: "view-saved" };
}

type StudyActions = { [K in StudyAction["type"]]: Extract<StudyAction, { readonly type: K }> };
type StudyHandlers = {
  readonly [K in keyof StudyActions]: (
    study: StudyState,
    context: StudyActionContext,
    action: StudyActions[K]
  ) => ActionOutcome;
};

const studyHandlers: StudyHandlers = {
  answer: (study, context, action) => applyAnswer(study, context, action.selected),
  "peek-slide": applyPeekSlide,
  "hide-slide": applyHideSlide,
  "transcript-opened": (study, context, action) => applyTranscriptOpened(study, context, action.questionId),
  "reveal-response": (study, context, action) => applyRevealResponse(study, context, action.response),
  "self-rate": (study, context, action) => applySelfRate(study, context, action.rating),
  "review-again": applyReviewAgain,
  "park-toggle": applyParkToggle,
  next: applyNext,
  "queue-tomorrow": applyQueueTomorrow,
  "update-draft": (study, context, action) => applyUpdateDraft(study, context, action.text)
};

export function applyStudyAction<K extends keyof StudyActions>(
  study: StudyState,
  context: StudyActionContext,
  action: StudyActions[K] & { readonly type: K }
): ActionOutcome {
  return studyHandlers[action.type](study, context, action);
}
