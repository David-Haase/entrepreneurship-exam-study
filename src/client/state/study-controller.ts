import { localDay } from "../core/dates.ts";
import type { CourseLabels } from "../core/labels.ts";
import { currentKey } from "../core/queue.ts";
import { changeDay, parkedQuestionWasUnparked, type PrepareEnv } from "../core/session.ts";
import {
  applyStudyAction,
  type ActionOutcome,
  type StudyAction,
  type StudyActionContext,
  type StudyEnv
} from "../core/study-actions.ts";
import type { FocusTarget, Mode, Random } from "../core/types.ts";
import { applyViewAction, type ViewAction } from "../core/view-actions.ts";
import type { Clock } from "./ports.ts";
import type { ProgressStore } from "./progress-store.ts";
import type { SyncClient } from "./sync.ts";

export interface StudyControllerHooks {
  render(focus?: FocusTarget): void;
  announce(message: string): void;
  closeParked(focusId?: string): void;
  leaveScreen(mode: Mode): void;
}

export interface StudyControllerDeps {
  readonly store: Pick<ProgressStore, "bank" | "study" | "sampling" | "reconcile" | "isStale" | "save">;
  readonly sync: Pick<SyncClient, "queue">;
  readonly course: CourseLabels;
  readonly clock: Clock;
  readonly random: Random;
  readonly writerId: string;
  readonly hooks: StudyControllerHooks;
}

export interface StudyController {
  dispatch(action: StudyAction): void;
  dispatchView(action: ViewAction): void;
  refreshBeforeAction(): boolean;
  prepareEnv(): PrepareEnv;
}

interface Controller {
  readonly deps: StudyControllerDeps;
  attemptSequence: number;
}

function makeEnv(controller: Controller): StudyEnv {
  const { clock, random, writerId } = controller.deps;
  return {
    now: () => clock.now(),
    preciseNow: () => clock.preciseNow(),
    random,
    writerId,
    nextAttemptId: () => `${writerId}-${(++controller.attemptSequence).toString(36)}`
  };
}

function makeContext(controller: Controller): StudyActionContext | null {
  const bank = controller.deps.store.bank();
  if (!bank) return null;
  return {
    bank,
    sampling: controller.deps.store.sampling(),
    course: controller.deps.course,
    env: makeEnv(controller)
  };
}

function samplingChanged(
  before: ReturnType<ProgressStore["sampling"]>,
  after: ReturnType<ProgressStore["sampling"]>
): boolean {
  return before.sampling.enabled !== after.sampling.enabled || before.examSamples.enabled !== after.examSamples.enabled;
}

function refreshBeforeAction(controller: Controller): boolean {
  const { store, clock, hooks } = controller.deps;
  const before = store.sampling();
  const outcome = store.reconcile();
  const study = store.study();
  const blocked =
    !study ||
    outcome === "reconfigured" ||
    outcome === "stale" ||
    store.isStale() ||
    samplingChanged(before, store.sampling());
  if (blocked) {
    if (outcome !== "same") hooks.render();
    return true;
  }
  if (parkedQuestionWasUnparked(study)) {
    hooks.closeParked();
    return true;
  }
  changeDay(study, localDay(clock.date()));
  return false;
}

function reviewAgainDisplayedId(controller: Controller): string | null {
  const study = controller.deps.store.study();
  if (study?.mode !== "practice") return null;
  const session = study.sessions[currentKey(study)];
  const id = session?.items[session.index]?.id;
  return id && session.feedback ? id : null;
}

function finishOutcome(controller: Controller, outcome: ActionOutcome): void {
  const { store, sync, hooks } = controller.deps;
  if (outcome.kind === "ignored") return;
  if (outcome.kind === "draft-saved") {
    store.save();
    return;
  }
  if (outcome.announce !== undefined) hooks.announce(outcome.announce);
  if (outcome.closeParked) hooks.closeParked(outcome.closeParked.focusId);
  else hooks.render(outcome.focus);
  if (outcome.sync) sync.queue();
}

function dispatchStudy(controller: Controller, action: StudyAction): void {
  const { store, clock } = controller.deps;
  if (action.type === "update-draft") {
    const study = store.study();
    const context = makeContext(controller);
    if (!study || !context) return;
    changeDay(study, localDay(clock.date()));
    finishOutcome(controller, applyStudyAction(study, context, action));
    return;
  }
  let resolvedAction: StudyAction = action;
  if (action.type === "review-again") {
    const displayedId = reviewAgainDisplayedId(controller);
    if (displayedId === null) return;
    resolvedAction = { type: "review-again", expectedId: displayedId };
  }
  if (refreshBeforeAction(controller)) return;
  const study = store.study();
  const context = makeContext(controller);
  if (!study || !context) return;
  finishOutcome(controller, applyStudyAction(study, context, resolvedAction));
}

function canDispatchView(controller: Controller, action: ViewAction): boolean {
  const { store } = controller.deps;
  if (action.type === "set-lecture" || action.type === "set-origin" || action.type === "set-paper") {
    return !refreshBeforeAction(controller);
  }
  store.reconcile();
  return Boolean(store.study()) && !store.isStale();
}

function dispatchView(controller: Controller, action: ViewAction): void {
  if (!canDispatchView(controller, action)) return;
  const { store, hooks } = controller.deps;
  const study = store.study();
  const bank = store.bank();
  if (!study || !bank) return;
  if (action.type === "set-mode" && study.mode !== action.mode) hooks.leaveScreen(study.mode);
  const outcome = applyViewAction(study, bank, action);
  if (action.type === "set-mode" && action.mode === "parked") {
    hooks.closeParked();
    return;
  }
  finishOutcome(controller, outcome);
}

export function createStudyController(deps: StudyControllerDeps): StudyController {
  const controller: Controller = { deps, attemptSequence: 0 };
  const env: PrepareEnv = {
    random: deps.random,
    preciseNow: () => deps.clock.preciseNow(),
    writerId: deps.writerId
  };
  return {
    dispatch: action => {
      dispatchStudy(controller, action);
    },
    dispatchView: action => {
      dispatchView(controller, action);
    },
    refreshBeforeAction: () => refreshBeforeAction(controller),
    prepareEnv: () => env
  };
}
