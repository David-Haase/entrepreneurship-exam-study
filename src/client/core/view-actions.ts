import type { BankIndex } from "./bank.ts";
import type { ActionOutcome } from "./study-actions.ts";
import type { Mode, QuestionOrder, StudyState, TabView } from "./types.ts";

export type ViewAction =
  | { readonly type: "set-lecture"; readonly lecture: string }
  | { readonly type: "set-origin"; readonly origin: TabView["origin"] }
  | { readonly type: "set-paper"; readonly paper: string }
  | { readonly type: "set-question-order"; readonly order: QuestionOrder }
  | { readonly type: "set-mode"; readonly mode: Mode };

const changed: ActionOutcome = { kind: "changed", sync: false };
const ignored: ActionOutcome = { kind: "ignored" };

const validChoice = (value: string, allowed: readonly string[]) => value === "all" || allowed.includes(value);

export function applyViewAction(
  study: StudyState,
  bank: Pick<BankIndex, "lectureValues" | "paperValues">,
  action: ViewAction
): ActionOutcome {
  switch (action.type) {
    case "set-lecture":
      if (!validChoice(action.lecture, bank.lectureValues)) return ignored;
      study.lecture = action.lecture;
      return changed;
    case "set-origin":
      study.origin = action.origin;
      return changed;
    case "set-paper":
      if (!validChoice(action.paper, bank.paperValues)) return ignored;
      study.paper = action.paper;
      return changed;
    case "set-question-order":
      study.questionOrder = action.order;
      return changed;
    case "set-mode":
      study.mode = action.mode;
      return action.mode === "settings" ? { kind: "changed", focus: "settings-title", sync: false } : changed;
  }
}
