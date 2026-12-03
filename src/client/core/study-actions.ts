import { isProgressQuestion, isUnscored, questionFormat, type BankIndex } from "./bank.ts";
import { sampleQuestion, setSampleFeedback, studySampleNumber } from "./card.ts";
import { bankIdentity } from "./fingerprint.ts";
import type { CourseLabels } from "./labels.ts";
import { scopedQuestions } from "./queue.ts";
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
import { addRetry, advance, canReviewAgain, currentSession, type PrepareEnv } from "./session.ts";
import { primarySlide, resolveCitations } from "./sources.ts";
import type {
  FocusTarget,
  ProgressRecord,
  Question,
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
  | { readonly type: "reveal-response"; readonly response: string }
  | { readonly type: "self-rate"; readonly rating: "easy" | "hard" }
  | { readonly type: "review-again"; readonly expectedId?: string }
  | { readonly type: "park-toggle" }
  | { readonly type: "next" }
  | { readonly type: "queue-tomorrow" }
  | { readonly type: "update-draft"; readonly text: string };

export type ActionOutcome =
  | { readonly kind: "ignored" }
  | { readonly kind: "draft-saved" }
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
  readonly course: CourseLabels;
  readonly env: StudyEnv;
}

interface ActiveTarget {
  readonly question: Question;
  readonly session: Session;
  readonly entry: SessionItem;
}

const ignored: ActionOutcome = { kind: "ignored" };

function setRecord(records: Record<string, ProgressRecord>, id: string, record: ProgressRecord): void {
  Object.defineProperty(records, id, { value: record, enumerable: true, writable: true, configurable: true });
}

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

function activeEntry(study: StudyState, context: StudyActionContext) {
  const session = currentSession(study, context.bank, context.env.random);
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
      schedule = addRetry(session, entry, study, context.bank)
        ? "Try it from memory after 10–15 other questions."
        : "Try it from memory tomorrow.";
    }
  }
  setRecord(study.records, question.id, record);
  session.feedback = { title: "Practiced with slide", assisted: true, schedule };
  setSampleFeedback(session, sampleNumber);
  return { kind: "changed", focus: "feedback-title", sync: true };
}

function resolveQuestionSample(
  study: StudyState,
  context: StudyActionContext,
  target: { readonly canonical: Question; readonly session: Session; readonly entry: SessionItem }
) {
  const sampleNumber = studySampleNumber(target.canonical, {
    mode: study.mode,
    session: target.session,
    entry: target.entry,
    record: study.records[target.canonical.id],
    variants: context.bank.variants,
    sampling: context.sampling,
    preview: false
  });
  return { sampleNumber, question: sampleQuestion(target.canonical, context.bank.variants, sampleNumber) };
}

function isValidSelection(selected: number | null, optionCount: number): boolean {
  return selected === null || (Number.isInteger(selected) && selected >= 0 && selected < optionCount);
}

function applyUnscoredAnswer(study: StudyState, context: StudyActionContext, target: ActiveTarget): ActionOutcome {
  const record = markAttemptSeen(study.records[target.question.id], seenOptions(study, context, target.entry.retry));
  setRecord(study.records, target.question.id, record);
  target.session.feedback = {
    title: target.question.disputed ? "Official key · disputed question" : "Self-study question",
    schedule: "This question is ungraded."
  };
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
  if (next) setRecord(study.records, question.id, next);
  if (hard && (study.mode === "practice" || !unknown)) addRetry(session, entry, study, context.bank);
  session.feedback = { title: unknown ? "Answer revealed" : correct ? "Correct" : "Incorrect", hard };
  setSampleFeedback(session, sampleNumber);
  return { kind: "changed", focus: "feedback-title", sync: true };
}

function applyAnswer(study: StudyState, context: StudyActionContext, selected: number | null): ActionOutcome {
  const { session, entry, canonical } = activeEntry(study, context);
  if (!entry || !canonical || questionFormat(canonical).kind === "free-response" || session.feedback) return ignored;
  const { sampleNumber, question } = resolveQuestionSample(study, context, { canonical, session, entry });
  if (!isValidSelection(selected, question.options.length)) return ignored;
  session.selected = selected;
  const assisted = finishAssistedAttempt(study, context, { question, session, entry, sampleNumber });
  if (assisted) return assisted;
  if (isUnscored(question)) return applyUnscoredAnswer(study, context, { question, session, entry });
  return applyGradedAnswer(study, context, { question, session, entry, sampleNumber, selected });
}

function applyPeekSlide(study: StudyState, context: StudyActionContext): ActionOutcome {
  const { session, entry, canonical } = activeEntry(study, context);
  if (!entry || !canonical || session.feedback) return ignored;
  const citations = resolveCitations(canonical, context.bank.bank, context.course, false);
  if (primarySlide(citations) === null) return applyAnswer(study, context, null);
  study.pendingPeeks[entry.id] = true;
  session.openPeekId = entry.id;
  return { kind: "changed", focus: "hide-slide", sync: false };
}

function applyHideSlide(study: StudyState, context: StudyActionContext): ActionOutcome {
  currentSession(study, context.bank, context.env.random).openPeekId = null;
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
    setRecord(
      study.records,
      canonical.id,
      markAttemptSeen(study.records[canonical.id], seenOptions(study, context, entry.retry))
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
  if (next) setRecord(study.records, canonical.id, next);
  if (hard) addRetry(session, entry, study, context.bank);
  advance(session, study, context.bank, context.env);
  return { kind: "changed", focus: "question-title", sync: true };
}

function applyReviewAgain(study: StudyState, context: StudyActionContext, expectedId?: string): ActionOutcome {
  if (study.mode !== "practice") return ignored;
  const { session, entry, canonical } = activeEntry(study, context);
  if (!entry || !canonical || (expectedId !== undefined && entry.id !== expectedId)) return ignored;
  const { question } = resolveQuestionSample(study, context, { canonical, session, entry });
  if (!canReviewAgain(question, session, study)) return ignored;
  const existing = study.records[question.id];
  if (!existing) return ignored;
  const scheduled = nextSchedule(existing, true, schedulePlan(study, context.bank));
  scheduled.lastResult = "needs-review";
  scheduled.syncReviewedAt = nextStamp(context.env.now(), scheduled.syncReviewedAt || 0);
  setRecord(study.records, question.id, scheduled);
  const announce = addRetry(session, entry, study, context.bank)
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
  setRecord(study.records, entry.id, {
    ...existing,
    parked,
    syncParkedAt: nextStamp(context.env.now(), existing?.syncParkedAt || 0)
  });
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
  const session = currentSession(study, context.bank, context.env.random);
  if (!session.feedback || session.feedback.awaitingSelfRating) return ignored;
  advance(session, study, context.bank, context.env);
  return { kind: "changed", focus: "question-title", sync: false };
}

function applyQueueTomorrow(study: StudyState, context: StudyActionContext): ActionOutcome {
  if (study.mode !== "practice") return ignored;
  const early = tomorrowReviews(scopedQuestions(context.bank.questions, study), study.records, study.day);
  if (!early.length) return ignored;
  const now = context.env.now();
  for (const question of early) {
    const record = study.records[question.id];
    if (!record) continue;
    setRecord(study.records, question.id, { ...record, reviewRequestedAt: nextStamp(now, record.syncReviewedAt || 0) });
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
  return { kind: "draft-saved" };
}

type ResponseAction = Extract<
  StudyAction,
  { readonly type: "answer" | "peek-slide" | "hide-slide" | "reveal-response" | "self-rate" }
>;

function isResponseAction(action: StudyAction): action is ResponseAction {
  return (
    action.type === "answer" ||
    action.type === "peek-slide" ||
    action.type === "hide-slide" ||
    action.type === "reveal-response" ||
    action.type === "self-rate"
  );
}

function applyResponseAction(study: StudyState, context: StudyActionContext, action: ResponseAction): ActionOutcome {
  switch (action.type) {
    case "answer":
      return applyAnswer(study, context, action.selected);
    case "peek-slide":
      return applyPeekSlide(study, context);
    case "hide-slide":
      return applyHideSlide(study, context);
    case "reveal-response":
      return applyRevealResponse(study, context, action.response);
    case "self-rate":
      return applySelfRate(study, context, action.rating);
  }
}

export function applyStudyAction(study: StudyState, context: StudyActionContext, action: StudyAction): ActionOutcome {
  if (isResponseAction(action)) return applyResponseAction(study, context, action);
  switch (action.type) {
    case "review-again":
      return applyReviewAgain(study, context, action.expectedId);
    case "park-toggle":
      return applyParkToggle(study, context);
    case "next":
      return applyNext(study, context);
    case "queue-tomorrow":
      return applyQueueTomorrow(study, context);
    case "update-draft":
      return applyUpdateDraft(study, context, action.text);
  }
}
