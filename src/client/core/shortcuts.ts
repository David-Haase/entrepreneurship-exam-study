import type { CardView } from "./card-view.ts";
import type { StudyAction } from "./study-actions.ts";

export const controlShortcuts = {
  expand: { key: "F", title: "Expand slide (F)" },
  reviewAgain: { key: "R", title: "Press R to review again" },
  next: { key: "Enter Space", title: "Enter or Space" }
} as const;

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

export interface TourKeyContext {
  readonly enabled: boolean;
  readonly step: number;
  readonly answered: boolean;
  readonly optionCount: number;
  readonly interactiveTarget: boolean;
}

export type TourKeyCommand =
  | { readonly kind: "answer"; readonly position: number }
  | { readonly kind: "peek" }
  | { readonly kind: "review-again" }
  | { readonly kind: "expand-slide" }
  | { readonly kind: "advance" };

export interface ExamKeyContext {
  readonly enabled: boolean;
  readonly dialogOpen: boolean;
  readonly editableTarget: boolean;
  readonly interactiveTarget: boolean;
  /** Position of the answer option holding focus, e.g. after a pointer click selected it. */
  readonly focusedChoice: number | null;
  readonly index: number;
  readonly count: number;
  readonly optionCount: number;
}

export type ExamKeyCommand =
  | { readonly kind: "answer"; readonly position: number }
  | { readonly kind: "submit"; readonly position: number }
  | { readonly kind: "go"; readonly index: number }
  | { readonly kind: "next" };

const maxChoiceShortcut = 9;

export function choiceShortcutKey(position: number): string | null {
  return position >= 1 && position <= maxChoiceShortcut ? String(position) : null;
}

export function helpKeyForOptionCount(optionCount: number): string {
  const next = Math.max(5, optionCount + 1);
  return next <= maxChoiceShortcut ? String(next) : "0";
}

export function ignoredKey(input: KeyInput): boolean {
  const shiftedLetter = input.shiftKey && /^[A-Z]$/.test(input.key);
  return (
    input.defaultPrevented ||
    input.repeat ||
    input.isComposing ||
    input.altKey ||
    input.ctrlKey ||
    input.metaKey ||
    (input.shiftKey && !shiftedLetter)
  );
}

const isContinueKey = (key: string) => key === "Enter" || key === " ";
const isReviewAgainKey = (key: string) => key.toLowerCase() === "r";
const isExpandSlideKey = (key: string) => key.toLowerCase() === "f";
const isDigitKey = (key: string) => /^[0-9]$/.test(key);

function resolveStudyDigit(key: string, card: CardView): StudyKeyCommand | null {
  if (!card.choicesHidden) {
    const choice = card.choices.find(item => choiceShortcutKey(item.position) === key);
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
  if (isContinueKey(key)) return resolveContinueKey(context, card);
  if (isDigitKey(key) && !card.answered) return resolveStudyDigit(key, card);
  if (isReviewAgainKey(key) && !card.controls.reviewAgainHidden)
    return { kind: "action", action: { type: "review-again" } };
  if (isExpandSlideKey(key) && context.slideExpandable) return { kind: "expand-slide" };
  return null;
}

export function resolveStudyKey(input: KeyInput, context: StudyKeyContext): StudyKeyCommand | null {
  if (!context.enabled || ignoredKey(input)) return null;
  if (context.slideViewerOpen && isExpandSlideKey(input.key)) return { kind: "close-viewer" };
  const { card } = context;
  if (!card || card.isHistory || context.editableTarget || context.dialogOpen) return null;
  return resolveCardKey(input.key, context, card);
}

function resolveTourStepZero(key: string, optionCount: number): TourKeyCommand | null {
  if (!isDigitKey(key)) return null;
  const digit = Number(key);
  if (digit >= 1 && digit <= Math.min(optionCount, maxChoiceShortcut)) return { kind: "answer", position: digit };
  return key === helpKeyForOptionCount(optionCount) ? { kind: "peek" } : null;
}

function resolveTourStepOne(key: string): TourKeyCommand | null {
  if (isReviewAgainKey(key)) return { kind: "review-again" };
  if (isExpandSlideKey(key)) return { kind: "expand-slide" };
  return null;
}

export function resolveTourKey(input: KeyInput, context: TourKeyContext): TourKeyCommand | null {
  if (!context.enabled || ignoredKey(input)) return null;
  if (context.step === 0 && !context.answered) {
    const command = resolveTourStepZero(input.key, context.optionCount);
    if (command) return command;
  }
  if (context.step === 1) {
    const command = resolveTourStepOne(input.key);
    if (command) return command;
  }
  if (isContinueKey(input.key) && !context.interactiveTarget) return { kind: "advance" };
  return null;
}

const examKeysOff = (context: ExamKeyContext) => !context.enabled || context.dialogOpen || context.editableTarget;

function resolveExamArrow(key: "ArrowLeft" | "ArrowRight", context: ExamKeyContext): ExamKeyCommand | null {
  const index = key === "ArrowRight" ? context.index + 1 : context.index - 1;
  return index >= 0 && index < context.count ? { kind: "go", index } : null;
}

function resolveExamContinue({ focusedChoice, interactiveTarget }: ExamKeyContext): ExamKeyCommand | null {
  if (focusedChoice !== null) return { kind: "submit", position: focusedChoice };
  return interactiveTarget ? null : { kind: "next" };
}

export function resolveExamKey(input: KeyInput, context: ExamKeyContext): ExamKeyCommand | null {
  if (examKeysOff(context) || ignoredKey(input)) return null;
  const { key } = input;
  if (isContinueKey(key)) return resolveExamContinue(context);
  if (key === "ArrowLeft" || key === "ArrowRight") return resolveExamArrow(key, context);
  const position = Number(key);
  return choiceShortcutKey(position) === key && position <= context.optionCount ? { kind: "answer", position } : null;
}
