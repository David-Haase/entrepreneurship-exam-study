import { localDay } from "../core/dates.ts";
import {
  changeDay,
  parkedQuestionWasUnparked,
  prepareStudy,
  type ActiveCard,
  type PrepareEnv
} from "../core/session.ts";
import type { FocusTarget, Mode, StudyState } from "../core/types.ts";
import { clearParkedSession } from "../core/view-actions.ts";
import type { Clock } from "../state/ports.ts";
import type { Preferences, PreferenceValues } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import type { RenderView, Screens } from "./screen.ts";

export interface PreviewOverride {
  readonly mode: Mode;
}

export interface RenderLoopHooks {
  isSuspended(): boolean;
  previewOverride(): PreviewOverride | null;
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
  leave(mode: Mode): void;
}

const allModes: readonly Mode[] = ["practice", "parked", "history", "settings"];

function readPreferences(preferences: Preferences): Readonly<PreferenceValues> {
  return {
    sidebarCollapsed: preferences.get("sidebarCollapsed"),
    sourcesOpen: preferences.get("sourcesOpen"),
    slidePreview: preferences.get("slidePreview"),
    shortcuts: preferences.get("shortcuts"),
    chartView: preferences.get("chartView"),
    tourSeen: preferences.get("tourSeen")
  };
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
    prefs: readPreferences(deps.preferences),
    autoSlidePreview: deps.hooks.autoSlidePreview(),
    card: target.card,
    preview: target.preview,
    blocked: deps.store.isStale()
  };
}

function renderFrame(deps: RenderLoopDeps, view: RenderView, focus?: FocusTarget): void {
  const mode = view.study.mode;
  deps.hooks.renderChrome(view);
  for (const other of allModes) {
    if (other !== mode) deps.screens[other].hide();
  }
  deps.screens[mode].render(view, focus);
}

function render(deps: RenderLoopDeps, focus?: FocusTarget): void {
  const study = deps.store.study();
  const bank = deps.store.bank();
  if (!study || !bank || deps.hooks.isSuspended()) return;
  changeDay(study, localDay(deps.clock.date()));
  const override = deps.hooks.previewOverride();
  const targetStudy: StudyState = override
    ? { ...study, mode: override.mode, sessions: {}, drafts: { ...study.drafts } }
    : study;
  const preview = override !== null;
  const card = prepareStudy(targetStudy, bank, {
    sampling: deps.store.sampling(),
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
  const preview = deps.hooks.previewOverride() !== null;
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
    leave: mode => {
      deps.screens[mode].leave?.();
    }
  };
}
