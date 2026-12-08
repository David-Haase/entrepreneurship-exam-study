import type { BankIndex } from "./bank.ts";
import {
  ensureOptionOrder,
  sampleCountFor,
  sampleQuestion,
  samplingEnabledFor,
  selectedOption,
  studySampleNumber
} from "./card.ts";
import { calendarDate, dayFormatter } from "./dates.ts";
import { bankIdentity } from "./fingerprint.ts";
import { historyResultLabel, type CourseLabels } from "./labels.ts";
import {
  availableInSession,
  createSessionItem,
  currentKey,
  minimumRetryDelay,
  orderNewQuestions,
  prioritizeRequestedReviews,
  restoreMixedPracticeOrder,
  retryDelay,
  scopedQuestions,
  startPracticeSession,
  updateSavedStudyOrder,
  type OrderOptions
} from "./queue.ts";
import { isDue, readyForStudy } from "./scheduling.ts";
import { assistedSourceFor } from "./sources.ts";
import type {
  CardContext,
  DeepReadonly,
  ProgressRecord,
  Question,
  QuestionOrder,
  Random,
  SamplingPreferences,
  Session,
  SessionItem,
  StudyState
} from "./types.ts";

export interface DraftEnv {
  readonly preciseNow: () => number;
  readonly writerId: string;
}

export interface PrepareEnv extends DraftEnv {
  readonly random: Random;
}

export interface ActiveCard {
  readonly canonical: Question;
  readonly question: Question;
  readonly sampleNumber: number;
  readonly optionOrder: readonly number[];
  readonly context: CardContext;
}

export interface PrepareOptions {
  readonly sampling: SamplingPreferences;
  readonly questionOrder: QuestionOrder;
  readonly reviewsPaused: boolean;
  readonly env: PrepareEnv;
  readonly preview: boolean;
}

export interface RetryContext {
  readonly study: StudyState;
  readonly bank: BankIndex;
  readonly random: Random;
  readonly sampling?: SamplingPreferences;
  readonly reviewsPaused?: boolean;
}

export function changeDay(study: StudyState, today: string, bank?: BankIndex): void {
  if (study.day === today) return;
  const current = study.sessions[currentKey(study, bank)];
  study.day = today;
  study.sessions = Object.fromEntries(
    Object.entries(study.sessions).filter(
      ([, session]) => session.feedback !== null || (session === current && session.items[session.index] !== undefined)
    )
  );
}

export function clearQuestionDraft(
  study: StudyState,
  bank: Pick<BankIndex, "byId">,
  questionId: string,
  options: { readonly env: DraftEnv; readonly session?: Session }
): void {
  const existing = study.drafts[questionId];
  if (questionId && (!existing?.cleared || Boolean(options.session?.response))) {
    const question = bank.byId.get(questionId);
    study.drafts[questionId] = {
      text: "",
      cleared: true,
      updatedAt: options.env.preciseNow(),
      writer: options.env.writerId,
      signature: question ? bankIdentity({ id: question.id, question }) : (existing?.signature ?? "")
    };
  }
  if (options.session) options.session.response = "";
}

export function advance(session: Session, study: StudyState, bank: Pick<BankIndex, "byId">, env: DraftEnv): void {
  const entry = session.items[session.index];
  if (entry) clearQuestionDraft(study, bank, entry.id, { env, session });
  session.index += 1;
  session.selected = null;
  session.feedback = null;
  session.openPeekId = null;
  session.response = "";
}

export function skipUnavailable(session: Session, study: StudyState, bank: BankIndex, env: DraftEnv): void {
  if (session.feedback) {
    // Feedback for a card the study bank no longer holds, e.g. one hidden in Settings, cannot be shown.
    const shown = session.items[session.index];
    if (!shown || bank.byId.has(shown.id)) return;
    advance(session, study, bank, env);
  }
  while (session.index < session.items.length) {
    const item = session.items[session.index];
    if (!item || availableInSession(item, study, bank)) return;
    advance(session, study, bank, env);
  }
}

export function addRetry(session: Session, entry: SessionItem, context: RetryContext): boolean {
  const { study, bank, random, sampling } = context;
  if (entry.retry || !study.reviewSettings.retry) return false;
  let intervening = 0;
  let index = session.index + 1;
  for (; index < session.items.length && intervening < retryDelay; index += 1) {
    const candidate = session.items[index];
    if (candidate && availableInSession(candidate, study, bank, context.reviewsPaused)) intervening += 1;
  }
  if (intervening < minimumRetryDelay) return false;
  const question = bank.byId.get(entry.id);
  const retryItem = question
    ? createSessionItem(question, {
        retry: true,
        study,
        bank,
        random,
        ...(sampling !== undefined && { sampling })
      })
    : { id: entry.id, retry: true };
  session.items.splice(index, 0, retryItem);
  return true;
}

export function canReviewAgain(
  question: Question,
  session: DeepReadonly<Session>,
  study: DeepReadonly<Pick<StudyState, "mode" | "records">>
): boolean {
  const record = study.records[question.id];
  const selected = selectedOption(session);
  return Boolean(
    study.mode === "practice" &&
    session.feedback &&
    !session.feedback.assisted &&
    selected !== null &&
    selected === question.answer &&
    record &&
    !record.parked
  );
}

export function parkedQuestionWasUnparked(
  study: DeepReadonly<Pick<StudyState, "mode" | "sessions" | "records">>
): boolean {
  if (study.mode !== "parked") return false;
  const session = study.sessions["parked"];
  const id = session?.items[session.index]?.id;
  return Boolean(id && !study.records[id]?.parked);
}

function stripPendingRetries(session: Session): void {
  const firstPending = session.index + Number(Boolean(session.feedback));
  if (session.items.slice(firstPending).some(item => item.retry)) {
    session.items = session.items.filter((item, index) => index < firstPending || !item.retry);
  }
}

function sessionForMode(study: StudyState, bank: BankIndex, order: OrderOptions, reviewsPaused: boolean): Session {
  const session = study.sessions[currentKey(study, bank)];
  if (!session) return startPracticeSession(study, bank, order);
  if (!study.reviewSettings.retry) stripPendingRetries(session);
  if (study.mode === "parked") return session;
  if (session.index < session.items.length) {
    updateSavedStudyOrder(session, study, bank, order);
    if (!reviewsPaused) {
      if (session.reviewsWerePaused) {
        restoreMixedPracticeOrder(session, study, bank);
        delete session.reviewsWerePaused;
      }
      prioritizeRequestedReviews(session, study, bank, order);
    }
    return session;
  }
  const hasReady =
    session.items.length > 0 ||
    scopedQuestions(bank.questions, study).some(q => readyForStudy(study.records[q.id], study.day));
  return hasReady ? startPracticeSession(study, bank, order) : session;
}

export function currentSession(study: StudyState, bank: BankIndex, order: OrderOptions): Session {
  return study.sessions[currentKey(study, bank)] ?? sessionForMode(study, bank, order, false);
}

function dropStaleSampleFeedback(
  session: Session,
  study: StudyState,
  bank: BankIndex,
  options: Pick<PrepareOptions, "sampling" | "env">
): void {
  const sample = session.feedback?.sample ?? 0;
  if (sample <= 1) return;
  const entryId = session.items[session.index]?.id;
  const answered = entryId ? bank.byId.get(entryId) : undefined;
  if (
    !answered ||
    sample > sampleCountFor(answered.id, bank.variants) ||
    !samplingEnabledFor(answered, options.sampling)
  ) {
    advance(session, study, bank, options.env);
  }
}

function activeSession(study: StudyState, bank: BankIndex, options: PrepareOptions): Session | null {
  const parkedMode = study.mode === "parked";
  if (parkedMode && !study.sessions["parked"]) return null;
  const order: OrderOptions = {
    questionOrder: options.questionOrder,
    random: options.env.random,
    sampling: options.sampling
  };
  const reviewsPaused = options.reviewsPaused && !parkedMode;
  let session = sessionForMode(study, bank, order, reviewsPaused);
  dropStaleSampleFeedback(session, study, bank, options);
  skipUnavailable(session, study, bank, options.env);
  if (!parkedMode && session.items.length > 0 && session.index >= session.items.length) {
    session = sessionForMode(study, bank, order, reviewsPaused);
  }
  if (!reviewsPaused || session.feedback) return session;
  return sessionWithoutScheduledReviews(session, study, bank, order);
}

function sessionWithoutScheduledReviews(
  session: Session,
  study: StudyState,
  bank: BankIndex,
  order: OrderOptions
): Session | null {
  if (showNextWhenReviewsPaused(session, study, bank)) return session;
  const hasNewQuestions = scopedQuestions(bank.questions, study).some(q =>
    readyForStudy(study.records[q.id], study.day, true)
  );
  if (!hasNewQuestions) return null;
  const fresh = startPracticeSession(study, bank, order);
  return showNextWhenReviewsPaused(fresh, study, bank) ? fresh : null;
}

function showNextWhenReviewsPaused(session: Session, study: StudyState, bank: BankIndex): boolean {
  for (let index = session.index; index < session.items.length; index += 1) {
    const item = session.items[index];
    if (!item || !availableInSession(item, study, bank, true)) continue;
    if (index !== session.index) {
      // Move the next playable card forward so the deferred reviews keep their relative order.
      session.items.splice(index, 1);
      session.items.splice(session.index, 0, item);
      session.reviewsWerePaused = true;
      session.selected = null;
      session.openPeekId = null;
      session.response = "";
    }
    return true;
  }
  return false;
}

export function prepareStudy(study: StudyState, bank: BankIndex, options: PrepareOptions): ActiveCard | null {
  if (study.mode !== "practice" && study.mode !== "parked") return null;
  const session = activeSession(study, bank, options);
  const entry = session?.items[session.index];
  const canonical = entry ? bank.byId.get(entry.id) : undefined;
  if (!session || !entry || !canonical) {
    if (study.mode === "parked") delete study.sessions["parked"];
    return null;
  }
  const sampleNumber = studySampleNumber(canonical, {
    mode: study.mode,
    session,
    entry,
    record: study.records[canonical.id],
    variants: bank.variants,
    sampling: options.sampling,
    preview: options.preview
  });
  const question = sampleQuestion(canonical, bank.variants, sampleNumber);
  const optionOrder = ensureOptionOrder(question, entry, options.env.random);
  return {
    canonical,
    question,
    sampleNumber,
    optionOrder,
    context: { kind: "session", mode: study.mode, session, entry }
  };
}

export function preparePreviewStudy(
  study: DeepReadonly<Pick<StudyState, "day" | "lectures" | "origins" | "papers" | "records">>,
  bank: BankIndex
): { readonly session: Session; readonly card: ActiveCard | null } {
  const ordered = orderNewQuestions(scopedQuestions(bank.questions, study), "slide", () => 0);
  const candidate =
    ordered.find(question => readyForStudy(study.records[question.id], study.day)) ?? ordered[0] ?? bank.questions[0];
  if (!candidate) {
    return { session: { questionOrder: "slide", items: [], index: 0, selected: null, feedback: null }, card: null };
  }
  const optionOrder = candidate.options.map((_, index) => index);
  const entry: SessionItem = { id: candidate.id, retry: false, optionOrder };
  const session: Session = { questionOrder: "slide", items: [entry], index: 0, selected: null, feedback: null };
  return {
    session,
    card: {
      canonical: candidate,
      question: candidate,
      sampleNumber: 0,
      optionOrder,
      context: { kind: "session", mode: "practice", session, entry }
    }
  };
}

export function createHistoryCard(
  question: Question,
  record: DeepReadonly<ProgressRecord>,
  day: string,
  course?: Pick<CourseLabels, "sourceFiles">
): ActiveCard {
  const title = historyResultLabel(record, course ? assistedSourceFor(question, course) : "slide");
  const schedule =
    !record.parked && record.due
      ? isDue(record, day)
        ? "Due now."
        : `Next review on ${dayFormatter.format(calendarDate(record.due))}.`
      : "";
  return {
    canonical: question,
    question,
    sampleNumber: 0,
    optionOrder: question.options.map((_, index) => index),
    context: { kind: "history", record, feedback: { title, schedule } }
  };
}
