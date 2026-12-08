import { excludesStudyGroups, type BankIndex } from "../core/bank.ts";
import { sampleCountFor, samplingEnabledFor, startingSampleFor } from "../core/card.ts";
import { localDay } from "../core/dates.ts";
import type { CourseLabels } from "../core/labels.ts";
import { currentKey } from "../core/queue.ts";
import {
  changeDay,
  parkedQuestionWasUnparked,
  preparePreviewStudy,
  prepareStudy,
  type ActiveCard
} from "../core/session.ts";
import {
  applyStudyAction,
  type ActionOutcome,
  type StudyAction,
  type StudyActionContext,
  type StudyEnv
} from "../core/study-actions.ts";
import type {
  DeepReadonly,
  FocusTarget,
  Mode,
  QuestionOrder,
  Random,
  SamplingPreferences,
  StudyState
} from "../core/types.ts";
import { applyViewAction, clearParkedSession, type ViewAction } from "../core/view-actions.ts";
import type { Clock } from "./ports.ts";
import type { ProgressStore, StudySessionStore } from "./progress-store.ts";
import type { SyncClient } from "./sync.ts";

export interface StudyProgressView {
  readonly bank: BankIndex;
  readonly study: DeepReadonly<StudyState>;
}

export interface StudyFrame extends StudyProgressView {
  readonly sampling: SamplingPreferences;
  readonly questionOrder: QuestionOrder;
  readonly reviewsPaused: boolean;
  readonly card: ActiveCard | null;
  readonly preview: boolean;
}

export interface StudyControllerHooks {
  isSuspended(): boolean;
  previewMode(): Mode | null;
  render(frame: StudyFrame, focus?: FocusTarget): void;
  updateProgress(progress: StudyProgressView): boolean;
  announce(message: string): void;
  focusParkedRow(id: string): void;
  leaveScreen(mode: Mode): void;
}

export interface StudyControllerDeps {
  readonly store: Pick<ProgressStore, "bank" | "study" | "sampling" | "reconcile" | "isStale">;
  readonly studySession: StudySessionStore;
  readonly sync: Pick<SyncClient, "queue">;
  readonly questionOrder: () => QuestionOrder;
  readonly reviewsPaused: () => boolean;
  readonly course: CourseLabels;
  readonly clock: Clock;
  readonly random: Random;
  readonly writerId: string;
  readonly hooks: StudyControllerHooks;
}

type StorageRefreshReason = "storage-event" | "tab-return";

export interface StudyController {
  dispatch(action: StudyAction): void;
  readonly dispatchView: (action: ViewAction) => void;
  readonly refreshStudy: (focus?: FocusTarget) => void;
  refreshProgress(): void;
  refreshFromStorage(reason: StorageRefreshReason): void;
}

interface Controller {
  readonly deps: StudyControllerDeps;
  readonly env: StudyEnv;
  displayed: StudyFrame | null;
}

type StudyFrameInputs = Pick<StudyFrame, "bank" | "sampling" | "questionOrder" | "reviewsPaused">;

function previewFrame(study: StudyState, data: StudyFrameInputs, mode: Mode): StudyFrame {
  const preview: StudyState = { ...study, mode, sessions: {}, drafts: { ...study.drafts } };
  if (mode !== "practice") return { ...data, study: preview, card: null, preview: true };
  const { card, session } = preparePreviewStudy(preview, data.bank);
  preview.sessions[currentKey(preview, data.bank)] = session;
  return { ...data, study: preview, card, preview: true };
}

function applyStudyScope(study: StudyState, bank: BankIndex): void {
  if (!excludesStudyGroups(bank)) return;
  study.papers = study.papers.filter(paper => bank.paperValues.includes(paper));
  study.lectures = study.lectures.filter(lecture => bank.lectureValues.includes(lecture));
  study.origins = study.origins.filter(origin => bank.originValues.includes(origin));
  if (study.sessions["parked"]?.items.some(item => !bank.byId.has(item.id))) clearParkedSession(study);
}

function refreshStudy(controller: Controller, focus?: FocusTarget, day?: string): void {
  const { deps, env } = controller;
  const { store, studySession, hooks, clock } = deps;
  const bank = store.bank();
  if (!bank || hooks.isSuspended()) return;
  const mode = hooks.previewMode();
  const sampling = store.sampling();
  const questionOrder = deps.questionOrder();
  const reviewsPaused = deps.reviewsPaused();
  const data = { bank, sampling, questionOrder, reviewsPaused };
  const frame = studySession.edit(study => {
    applyStudyScope(study, bank);
    changeDay(study, day ?? localDay(clock.date()), bank);
    if (mode !== null) return previewFrame(study, data, mode);
    const card = prepareStudy(study, bank, { sampling, questionOrder, reviewsPaused, env, preview: false });
    return { ...data, study, card, preview: false };
  });
  if (!frame) return;
  controller.displayed = null;
  try {
    hooks.render(frame, frame.preview ? undefined : focus);
    if (!frame.preview) controller.displayed = frame;
  } finally {
    if (!frame.preview) studySession.save();
  }
}

function closeParked(controller: Controller, focusId?: string): void {
  controller.deps.studySession.edit(clearParkedSession);
  refreshStudy(controller, focusId ? undefined : "parked-title");
  if (focusId) controller.deps.hooks.focusParkedRow(focusId);
}

function displayedCardChanged(controller: Controller, bank: BankIndex | null): boolean {
  const { displayed, deps } = controller;
  if (!displayed) return false;
  if (displayed.bank !== bank) return true;
  const card = displayed.card;
  if (card?.context.kind !== "session" || card.context.mode !== "practice") {
    return false;
  }
  const count = sampleCountFor(card.canonical.id, bank.variants);
  if (count < 2) return false;
  const sampling = deps.store.sampling();
  if (samplingEnabledFor(card.canonical, displayed.sampling) !== samplingEnabledFor(card.canonical, sampling))
    return true;
  return (
    card.sampleNumber > 0 &&
    !card.context.session.feedback &&
    startingSampleFor(count, displayed.sampling) !== startingSampleFor(count, sampling)
  );
}

function refreshProgress(controller: Controller): void {
  const { deps } = controller;
  const { store, studySession, hooks, clock } = deps;
  const bank = store.bank();
  const study = store.study();
  if (!study || !bank || hooks.isSuspended()) return;
  if (hooks.previewMode() !== null) {
    refreshStudy(controller);
    return;
  }
  if (parkedQuestionWasUnparked(study)) {
    closeParked(controller);
    return;
  }
  if (store.isStale() || displayedCardChanged(controller, bank)) {
    refreshStudy(controller);
    return;
  }
  const today = localDay(clock.date());
  studySession.edit(editable => {
    changeDay(editable, today, bank);
  });
  if (hooks.updateProgress({ bank, study })) studySession.save();
  else refreshStudy(controller, undefined, today);
}

function refreshFromStorage(controller: Controller, reason: StorageRefreshReason): void {
  const { store, clock } = controller.deps;
  const outcome = store.reconcile();
  if (outcome === "reconfigured") refreshStudy(controller);
  else if (outcome !== "same" || (reason === "tab-return" && store.study()?.day !== localDay(clock.date()))) {
    refreshProgress(controller);
  }
}

function refreshBeforeAction(controller: Controller): boolean {
  const { store, studySession, clock, hooks } = controller.deps;
  if (hooks.isSuspended() || hooks.previewMode() !== null) return true;
  const outcome = store.reconcile();
  const study = store.study();
  if (outcome === "reconfigured" || outcome === "stale" || displayedCardChanged(controller, store.bank())) {
    refreshStudy(controller);
    return true;
  }
  if (!study || store.isStale()) return true;
  if (parkedQuestionWasUnparked(study)) {
    closeParked(controller);
    return true;
  }
  studySession.edit(editable => {
    changeDay(editable, localDay(clock.date()), store.bank() ?? undefined);
  });
  return false;
}

function finishOutcome(controller: Controller, outcome: ActionOutcome): void {
  const { studySession, sync, hooks } = controller.deps;
  if (outcome.kind === "ignored") return;
  if (outcome.kind === "view-saved") {
    studySession.save();
    return;
  }
  try {
    if (outcome.closeParked) closeParked(controller, outcome.closeParked.focusId);
    else refreshStudy(controller, outcome.focus);
    if (outcome.announce !== undefined) hooks.announce(outcome.announce);
  } finally {
    if (outcome.sync) sync.queue();
  }
}

function dispatchStudy(controller: Controller, action: StudyAction): void {
  if (refreshBeforeAction(controller)) return;
  const { deps, env } = controller;
  const bank = deps.store.bank();
  if (!bank) return;
  const context: StudyActionContext = {
    bank,
    sampling: deps.store.sampling(),
    questionOrder: deps.questionOrder(),
    reviewsPaused: deps.reviewsPaused(),
    course: deps.course,
    env,
    displayedCard: controller.displayed?.card ?? null
  };
  const outcome = deps.studySession.edit(study => applyStudyAction(study, context, action));
  if (outcome) finishOutcome(controller, outcome);
}

function dispatchView(controller: Controller, action: ViewAction): void {
  if (refreshBeforeAction(controller)) return;
  const { store, studySession, hooks, course, clock, random } = controller.deps;
  const bank = store.bank();
  const previousMode = store.study()?.mode;
  if (!bank || !previousMode) return;
  const context = { bank, course, now: () => clock.now(), random };
  const outcome = studySession.edit(study => applyViewAction(study, context, action));
  if (!outcome) return;
  if (store.study()?.mode !== previousMode) hooks.leaveScreen(previousMode);
  finishOutcome(controller, outcome);
}

export function createStudyController(deps: StudyControllerDeps): StudyController {
  let attemptSequence = 0;
  const env: StudyEnv = {
    now: () => deps.clock.now(),
    random: deps.random,
    preciseNow: () => deps.clock.preciseNow(),
    writerId: deps.writerId,
    nextAttemptId: () => `${deps.writerId}-${(++attemptSequence).toString(36)}`
  };
  const controller: Controller = { deps, env, displayed: null };
  return {
    dispatch: action => {
      dispatchStudy(controller, action);
    },
    dispatchView: action => {
      dispatchView(controller, action);
    },
    refreshStudy: focus => {
      refreshStudy(controller, focus);
    },
    refreshProgress: () => {
      refreshProgress(controller);
    },
    refreshFromStorage: reason => {
      refreshFromStorage(controller, reason);
    }
  };
}
