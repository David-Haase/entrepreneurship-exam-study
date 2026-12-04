import { modes, type FocusTarget, type Mode } from "../core/types.ts";
import type { StudyFrame, StudyProgressView } from "../state/study-controller.ts";
import type { RenderView, Screens } from "./screen.ts";

interface ScreenRendererDeps {
  readonly screens: Screens;
  shortcuts(): boolean;
  autoSlidePreview(): boolean;
  renderChrome(view: RenderView): void;
  updateTotals(view: StudyProgressView): void;
}

interface ScreenRenderer {
  render(frame: StudyFrame, focus?: FocusTarget): void;
  updateProgress(view: StudyProgressView): boolean;
  focusTarget(mode: Mode): HTMLElement | null;
  leave(mode: Mode): void;
}

function renderView(deps: ScreenRendererDeps, frame: StudyFrame): RenderView {
  return { ...frame, shortcuts: deps.shortcuts(), autoSlidePreview: deps.autoSlidePreview() };
}

function renderFrame(deps: ScreenRendererDeps, view: RenderView, focus?: FocusTarget): void {
  const mode = view.study.mode;
  deps.renderChrome(view);
  for (const other of modes) {
    if (other !== mode) deps.screens[other].hide();
  }
  deps.screens[mode].render(view, focus);
}

export function createScreenRenderer(deps: ScreenRendererDeps): ScreenRenderer {
  return {
    render: (frame, focus) => {
      renderFrame(deps, renderView(deps, frame), focus);
    },
    updateProgress: view => {
      if (!deps.screens[view.study.mode].updateProgress?.(view)) return false;
      deps.updateTotals(view);
      return true;
    },
    focusTarget: mode => deps.screens[mode].focusTarget?.() ?? null,
    leave: mode => {
      deps.screens[mode].leave?.();
    }
  };
}
