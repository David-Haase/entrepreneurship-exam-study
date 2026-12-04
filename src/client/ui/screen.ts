import type { FocusTarget, Mode } from "../core/types.ts";
import type { StudyFrame, StudyProgressView } from "../state/study-controller.ts";

export interface RenderView extends StudyFrame {
  readonly shortcuts: boolean;
  readonly autoSlidePreview: boolean;
}

export interface Screen {
  render(view: RenderView, focus?: FocusTarget): void;
  hide(): void;
  focusTarget?(): HTMLElement | null;
  leave?(): void;
  // Returns false to request a full render when an in-place update is not possible.
  updateProgress?(view: StudyProgressView): boolean;
}

export type Screens = { readonly [M in Mode]: Screen };
