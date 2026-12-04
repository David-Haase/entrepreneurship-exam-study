import { localDay } from "../core/dates.ts";
import {
  changeDay,
  parkedQuestionWasUnparked,
  prepareStudy,
  type ActiveCard,
  type PrepareEnv
} from "../core/session.ts";
import { modes, type FocusTarget, type Mode, type StudyState } from "../core/types.ts";
import { clearParkedSession } from "../core/view-actions.ts";
import type { Clock } from "../state/ports.ts";
import type { Preferences } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import type { RenderView, Screens } from "./screen.ts";

export interface RenderLoopHooks {
  isSuspended(): boolean;
  previewMode(): Mode | null;
  autoSlidePreview(): boolean;
  renderChrome(view: RenderView): void;
  updateTotals(view: RenderView): void;
  closeParked(): void;
}

export interface RenderLoopDeps {
  readonly store: Pick<ProgressStore, "bank" | "study" | "sampling" | "isStale" | "save">;
  readonly preferences: Preferences;
  readonly clock: Pick<Clock, "date">;
  readonly prepareEnv: () => PrepareEnv;
  readonly screens: Screens;
  readonly hooks: RenderLoopHooks;
}

export interface RenderLoop {
  render(focus?: FocusTarget): void;
  refreshProgressDisplay(): void;
  focusTarget(): HTMLElement | null;
  leave(mode: Mode): void;
}

function buildView(
  deps: RenderLoopDeps,
  target: { readonly study: StudyState; readonly card: ActiveCard | null; readonly preview: boolean }
): RenderView | null {
  const bank = deps.store.bank();
  if (!bank) return null;
  return {
    bank,
    study: target.study,
    sampling: deps.store.sampling(),
    questionOrder: deps.preferences.get("questionOrder"),
    shortcuts: deps.preferences.get("shortcuts"),
    autoSlidePreview: deps.hooks.autoSlidePreview(),
    card: target.card,
    preview: target.preview
  };
}

function renderFrame(deps: RenderLoopDeps, view: RenderView, focus?: FocusTarget): void {
  const mode = view.study.mode;
  deps.hooks.renderChrome(view);
  for (const other of modes) {
    if (other !== mode) deps.screens[other].hide();
  }
  deps.screens[mode].render(view, focus);
}

function render(deps: RenderLoopDeps, focus?: FocusTarget): void {
  const study = deps.store.study();
  const bank = deps.store.bank();
  if (!study || !bank || deps.hooks.isSuspended()) return;
  changeDay(study, localDay(deps.clock.date()));
  const previewMode = deps.hooks.previewMode();
  const targetStudy: StudyState =
    previewMode !== null ? { ...study, mode: previewMode, sessions: {}, drafts: { ...study.drafts } } : study;
  const preview = previewMode !== null;
  const card = prepareStudy(targetStudy, bank, {
    sampling: deps.store.sampling(),
    questionOrder: deps.preferences.get("questionOrder"),
    env: deps.prepareEnv(),
    preview
  });
  const view = buildView(deps, { study: targetStudy, card, preview });
  if (view) renderFrame(deps, view, preview ? undefined : focus);
  deps.store.save();
}

function refreshProgressDisplay(deps: RenderLoopDeps): void {
  const study = deps.store.study();
  if (!study || deps.hooks.isSuspended()) return;
  const preview = deps.hooks.previewMode() !== null;
  if (!preview && parkedQuestionWasUnparked(study)) {
    clearParkedSession(study);
    deps.hooks.closeParked();
    return;
  }
  const screen = deps.screens[study.mode];
  if (!preview && !deps.store.isStale() && screen.update) {
    changeDay(study, localDay(deps.clock.date()));
    const view = buildView(deps, { study, card: null, preview: false });
    if (view && screen.update(view)) {
      deps.hooks.updateTotals(view);
      deps.store.save();
      return;
    }
  }
  render(deps);
}

export function createRenderLoop(deps: RenderLoopDeps): RenderLoop {
  return {
    render: focus => {
      render(deps, focus);
    },
    refreshProgressDisplay: () => {
      refreshProgressDisplay(deps);
    },
    focusTarget: () => {
      const study = deps.store.study();
      return study ? (deps.screens[study.mode].focusTarget?.() ?? null) : null;
    },
    leave: mode => {
      deps.screens[mode].leave?.();
    }
  };
}
