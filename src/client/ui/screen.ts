import type { BankIndex } from "../core/bank.ts";
import type { ActiveCard } from "../core/session.ts";
import type { DeepReadonly, FocusTarget, Mode, SamplingPreferences, StudyState } from "../core/types.ts";
import type { PreferenceValues } from "../state/preferences.ts";

export interface RenderView {
  readonly bank: BankIndex;
  readonly study: DeepReadonly<StudyState>;
  readonly sampling: SamplingPreferences;
  readonly prefs: Readonly<PreferenceValues>;
  readonly autoSlidePreview: boolean;
  readonly card: ActiveCard | null;
  readonly preview: boolean;
  readonly blocked: boolean;
}

export interface Screen {
  render(view: RenderView, focus?: FocusTarget): void;
  hide(): void;
  leave?(): void;
  /** Light update when shared progress arrives while this screen is mounted; returns false to request a full render. */
  update?(view: RenderView): boolean;
}

export type Screens = { readonly [M in Mode]: Screen };
