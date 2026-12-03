import type { BankIndex } from "./bank.ts";
import type { CourseLabels } from "./labels.ts";
import { selectParked, type ParkedFilter } from "./parked-view.ts";
import { nextStamp } from "./records.ts";
import { reviewRequested } from "./scheduling.ts";
import type { ActionOutcome } from "./study-actions.ts";
import type { HistorySort, Mode, ParkedSort, ProgressRecord, QuestionOrder, StudyState, TabView } from "./types.ts";

export type ViewAction =
  | { readonly type: "set-lecture"; readonly lecture: string }
  | { readonly type: "set-origin"; readonly origin: TabView["origin"] }
  | { readonly type: "set-paper"; readonly paper: string }
  | { readonly type: "set-question-order"; readonly order: QuestionOrder }
  | { readonly type: "set-mode"; readonly mode: Mode }
  | { readonly type: "open-settings" }
  | { readonly type: "set-history-sort"; readonly sort: HistorySort }
  | { readonly type: "set-parked-sort"; readonly sort: ParkedSort }
  | { readonly type: "open-parked"; readonly questionId: string; readonly filter: ParkedFilter }
  | { readonly type: "close-parked" }
  | { readonly type: "queue-history"; readonly questionId: string };

export interface ViewActionContext {
  readonly bank: Pick<BankIndex, "bank" | "questions" | "lectureValues" | "paperValues">;
  readonly course: CourseLabels;
  readonly now: () => number;
}

const changed: ActionOutcome = { kind: "changed", sync: false };
const ignored: ActionOutcome = { kind: "ignored" };
const savedView: ActionOutcome = { kind: "draft-saved" };

const validChoice = (value: string, allowed: readonly string[]) => value === "all" || allowed.includes(value);

export function clearParkedSession(study: StudyState): void {
  Reflect.deleteProperty(study.sessions, "parked");
}

function applyOpenParked(
  study: StudyState,
  context: ViewActionContext,
  questionId: string,
  filter: ParkedFilter
): ActionOutcome {
  if (study.mode !== "parked") return ignored;
  const { rows } = selectParked(context.bank, study.records, { course: context.course, filter });
  const index = rows.findIndex(row => row.id === questionId);
  if (index < 0) return changed;
  const items = rows.slice(index).map(row => ({ id: row.id, retry: false }));
  study.sessions["parked"] = { items, index: 0, selected: null, feedback: null };
  return { kind: "changed", focus: "question-title", sync: false };
}

function applyCloseParked(study: StudyState): ActionOutcome {
  const session = study.sessions["parked"];
  const focusId = session?.items[session.index]?.id;
  clearParkedSession(study);
  return { kind: "changed", sync: false, closeParked: { focusId } };
}

function applyQueueHistory(study: StudyState, context: ViewActionContext, questionId: string): ActionOutcome {
  if (study.mode !== "history") return ignored;
  const existing = study.records[questionId];
  if (!existing?.firstSeen || (reviewRequested(existing) && !existing.parked)) return ignored;
  const now = context.now();
  const next: ProgressRecord = {
    ...existing,
    reviewRequestedAt: nextStamp(now, existing.syncReviewedAt || 0)
  };
  if (next.parked) {
    next.parked = false;
    next.syncParkedAt = nextStamp(now, existing.syncParkedAt || 0);
  }
  Object.defineProperty(study.records, questionId, {
    value: next,
    enumerable: true,
    writable: true,
    configurable: true
  });
  return { kind: "changed", announce: "Question added to Study.", sync: true };
}

type FilterViewAction = Extract<
  ViewAction,
  { readonly type: "set-lecture" | "set-origin" | "set-paper" | "set-question-order" }
>;

function isFilterViewAction(action: ViewAction): action is FilterViewAction {
  return (
    action.type === "set-lecture" ||
    action.type === "set-origin" ||
    action.type === "set-paper" ||
    action.type === "set-question-order"
  );
}

function applyFilterViewAction(
  study: StudyState,
  bank: Pick<BankIndex, "lectureValues" | "paperValues">,
  action: FilterViewAction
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
  }
}

export function applyViewAction(study: StudyState, context: ViewActionContext, action: ViewAction): ActionOutcome {
  if (isFilterViewAction(action)) return applyFilterViewAction(study, context.bank, action);
  switch (action.type) {
    case "set-mode":
      study.mode = action.mode;
      return action.mode === "settings" ? { kind: "changed", focus: "settings-title", sync: false } : changed;
    case "open-settings":
      study.mode = "settings";
      return changed;
    case "set-history-sort":
      study.historySort = action.sort;
      return savedView;
    case "set-parked-sort":
      study.parkedSort = action.sort;
      return savedView;
    case "open-parked":
      return applyOpenParked(study, context, action.questionId, action.filter);
    case "close-parked":
      return applyCloseParked(study);
    case "queue-history":
      return applyQueueHistory(study, context, action.questionId);
  }
}
