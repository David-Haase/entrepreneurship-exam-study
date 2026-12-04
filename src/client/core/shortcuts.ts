import type { CardView } from "./card-view.ts";
import type { StudyAction } from "./study-actions.ts";

export interface KeyInput {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly defaultPrevented: boolean;
}

export interface StudyKeyContext {
  readonly enabled: boolean;
  readonly slideViewerOpen: boolean;
  readonly dialogOpen: boolean;
  readonly editableTarget: boolean;
  readonly interactiveTarget: boolean;
  readonly card: CardView | null;
  readonly slideExpandable: boolean;
}

export type StudyKeyCommand =
  | { readonly kind: "action"; readonly action: StudyAction }
  | { readonly kind: "reveal-response" }
  | { readonly kind: "expand-slide" }
  | { readonly kind: "close-viewer" };

export function ignoredKey(input: KeyInput): boolean {
  return (
    input.defaultPrevented ||
    input.repeat ||
    input.isComposing ||
    input.altKey ||
    input.ctrlKey ||
    input.metaKey ||
    input.shiftKey
  );
}

function resolveDigitKey(key: string, card: CardView): StudyKeyCommand | null {
  if (!card.choicesHidden) {
    const choice = card.choices.find(item => String(item.position) === key);
    if (choice) return { kind: "action", action: { type: "answer", selected: choice.index } };
  }
  if (key !== card.controls.helpKey) return null;
  if (!card.controls.unknownHidden) return { kind: "action", action: { type: "peek-slide" } };
  if (!card.controls.assistedRevealHidden) return { kind: "action", action: { type: "answer", selected: null } };
  if (!card.controls.revealResponseHidden) return { kind: "reveal-response" };
  return null;
}

function resolveContinueKey(context: StudyKeyContext, card: CardView): StudyKeyCommand | null {
  return !context.interactiveTarget && !card.controls.nextHidden ? { kind: "action", action: { type: "next" } } : null;
}

function resolveCardKey(key: string, context: StudyKeyContext, card: CardView): StudyKeyCommand | null {
  if (key === "Enter" || key === " ") return resolveContinueKey(context, card);
  if (/^[1-6]$/.test(key) && !card.answered) return resolveDigitKey(key, card);
  if (key === "r" && !card.controls.reviewAgainHidden) return { kind: "action", action: { type: "review-again" } };
  if (key.toLowerCase() === "f" && context.slideExpandable) return { kind: "expand-slide" };
  return null;
}

export function resolveStudyKey(input: KeyInput, context: StudyKeyContext): StudyKeyCommand | null {
  if (!context.enabled || ignoredKey(input)) return null;
  if (context.slideViewerOpen && input.key.toLowerCase() === "f") return { kind: "close-viewer" };
  const { card } = context;
  if (!card || card.isHistory || context.editableTarget || context.dialogOpen) return null;
  return resolveCardKey(input.key, context, card);
}
