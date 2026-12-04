import type { BankIndex } from "../core/bank.ts";
import type { ActiveCard } from "../core/session.ts";
import type { DeepReadonly, FocusTarget, Mode, QuestionOrder, SamplingPreferences, StudyState } from "../core/types.ts";

export interface RenderView {
  readonly bank: BankIndex;
  readonly study: DeepReadonly<StudyState>;
  readonly sampling: SamplingPreferences;
  readonly questionOrder: QuestionOrder;
  readonly shortcuts: boolean;
  readonly autoSlidePreview: boolean;
  readonly card: ActiveCard | null;
  readonly preview: boolean;
}

export interface Screen {
  render(view: RenderView, focus?: FocusTarget): void;
  hide(): void;
  focusTarget?(): HTMLElement | null;
  leave?(): void;
  // Returns false to request a full render when an in-place update is not possible.
  update?(view: RenderView): boolean;
}

export type Screens = { readonly [M in Mode]: Screen };
