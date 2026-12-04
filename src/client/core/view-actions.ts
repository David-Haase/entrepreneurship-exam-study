import type { BankIndex } from "./bank.ts";
import { shuffleOptionOrder } from "./card.ts";
import type { CourseLabels } from "./labels.ts";
import { selectParked, type ParkedFilter } from "./parked-view.ts";
import { nextStamp } from "./records.ts";
import { reviewRequested } from "./scheduling.ts";
import type { ActionOutcome } from "./study-actions.ts";
import type {
  FocusTarget,
  HistorySort,
  Mode,
  ParkedSort,
  ProgressRecord,
  Random,
  StudyState,
  TabView
} from "./types.ts";

export type ViewAction =
  | { readonly type: "set-lecture"; readonly lecture: string }
  | { readonly type: "set-origin"; readonly origin: TabView["origin"] }
  | { readonly type: "set-paper"; readonly paper: string }
  | { readonly type: "set-mode"; readonly mode: Mode }
  | { readonly type: "open-settings" }
  | { readonly type: "set-history-sort"; readonly sort: HistorySort }
  | { readonly type: "set-parked-sort"; readonly sort: ParkedSort }
  | { readonly type: "open-parked"; readonly questionId: string; readonly filter: ParkedFilter }
  | { readonly type: "close-parked" }
  | { readonly type: "queue-history"; readonly questionId: string };

export interface ViewActionContext {
  readonly bank: Pick<BankIndex, "questions" | "byId" | "lectureValues" | "paperValues">;
  readonly course: Pick<CourseLabels, "lectureNames" | "paperNames">;
  readonly now: () => number;
  readonly random: Random;
}

const changed: ActionOutcome = { kind: "changed", sync: false };
const ignored: ActionOutcome = { kind: "ignored" };
const savedView: ActionOutcome = { kind: "view-saved" };

const modeFocusTarget: Readonly<Record<Mode, FocusTarget>> = {
  practice: "question-title",
  parked: "parked-title",
  history: "history-title",
  settings: "settings-title"
};

const validChoice = (value: string, allowed: readonly string[]) => value === "all" || allowed.includes(value);

export function clearParkedSession(study: StudyState): void {
  Reflect.deleteProperty(study.sessions, "parked");
}

function applySetLecture(study: StudyState, lectureValues: readonly string[], lecture: string): ActionOutcome {
  if (!validChoice(lecture, lectureValues)) return ignored;
  study.lecture = lecture;
  return changed;
}

function applySetPaper(study: StudyState, paperValues: readonly string[], paper: string): ActionOutcome {
  if (!validChoice(paper, paperValues)) return ignored;
  study.paper = paper;
  return changed;
}

function applySetMode(study: StudyState, mode: Mode): ActionOutcome {
  if (study.mode === "parked" || mode === "parked") clearParkedSession(study);
  study.mode = mode;
  return { kind: "changed", focus: modeFocusTarget[mode], sync: false };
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
  const items = rows.slice(index).map(row => {
    const question = context.bank.byId.get(row.id);
    const optionOrder = question ? shuffleOptionOrder(question.options, context.random) : undefined;
    return { id: row.id, retry: false, ...(optionOrder !== undefined && { optionOrder }) };
  });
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
  study.records[questionId] = next;
  return { kind: "changed", announce: "Question added to Study.", sync: true };
}

type ViewHandler = (study: StudyState, context: ViewActionContext, action: ViewAction) => ActionOutcome;

const viewHandlers: Readonly<Record<ViewAction["type"], ViewHandler>> = {
  "set-lecture": (study, context, action) =>
    action.type === "set-lecture" ? applySetLecture(study, context.bank.lectureValues, action.lecture) : ignored,
  "set-origin": (study, _context, action) => {
    if (action.type !== "set-origin") return ignored;
    study.origin = action.origin;
    return changed;
  },
  "set-paper": (study, context, action) =>
    action.type === "set-paper" ? applySetPaper(study, context.bank.paperValues, action.paper) : ignored,
  "set-mode": (study, _context, action) => (action.type === "set-mode" ? applySetMode(study, action.mode) : ignored),
  "open-settings": study => {
    if (study.mode === "parked") clearParkedSession(study);
    study.mode = "settings";
    return changed;
  },
  "set-history-sort": (study, _context, action) => {
    if (action.type !== "set-history-sort") return ignored;
    study.historySort = action.sort;
    return savedView;
  },
  "set-parked-sort": (study, _context, action) => {
    if (action.type !== "set-parked-sort") return ignored;
    study.parkedSort = action.sort;
    return savedView;
  },
  "open-parked": (study, context, action) =>
    action.type === "open-parked" ? applyOpenParked(study, context, action.questionId, action.filter) : ignored,
  "close-parked": applyCloseParked,
  "queue-history": (study, context, action) =>
    action.type === "queue-history" ? applyQueueHistory(study, context, action.questionId) : ignored
};

export function applyViewAction(study: StudyState, context: ViewActionContext, action: ViewAction): ActionOutcome {
  return viewHandlers[action.type](study, context, action);
}
