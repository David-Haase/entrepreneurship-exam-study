import type { BankIndex } from "../../core/bank.ts";
import { choiceItem, selectFigure, type CardView } from "../../core/card-view.ts";
import {
  answeredCount,
  examQuestion,
  examRemainingSec,
  formatClock,
  goToQuestion,
  pauseExam,
  resumeExam,
  selectAnswer,
  toggleFlag,
  type ActiveExam,
  type ExamTransition
} from "../../core/exam/session.ts";
import { plural } from "../../core/labels.ts";
import { resolveExamKey, type ExamKeyCommand } from "../../core/shortcuts.ts";
import type { Question } from "../../core/types.ts";
import { queryAll, type Dom } from "../dom.ts";
import { buildChoiceRow } from "../study/feedback.ts";

export interface RunnerCommands {
  update(transition: ExamTransition, focus?: boolean): void;
  discard(): void;
  submit(examId: string): void;
}

export interface ExamRunner {
  render(exam: ActiveExam, bank: BankIndex, now: number, shortcuts: boolean): void;
  showTime(exam: ActiveExam, now: number): void;
  /** Keeps an open submit dialog about the exam it was opened for. */
  syncDialog(exam: ActiveExam | null): void;
  handleKey(event: KeyboardEvent, exam: ActiveExam | null, shortcuts: boolean): void;
  focusTarget(exam: ActiveExam): HTMLElement;
}

interface Runner {
  readonly dom: Dom;
  readonly commands: RunnerCommands;
  shown: ActiveExam | null;
  choicesKey: string;
  dialogExamId: string | null;
  discardArmed: boolean;
}

const lowTimeSec = 300;
const timerSuffix = { paused: " · Paused", overtime: " overtime", low: "", normal: "" } as const;

function showTime({ dom }: Runner, exam: ActiveExam, now: number): void {
  const remaining = examRemainingSec(exam, now);
  const paused = exam.runningSince === null;
  const state = paused ? "paused" : remaining < 0 ? "overtime" : remaining <= lowTimeSec ? "low" : "normal";
  dom["exam-timer"].dataset["state"] = state;
  dom["exam-timer"].textContent = `${formatClock(remaining)}${timerSuffix[state]}`;
  dom["exam-pause"].textContent = paused ? "Resume" : "Pause";
  dom["exam-paused-detail"].textContent =
    `${formatClock(remaining)} ${remaining < 0 ? "overtime" : "remaining"}. The question stays hidden while paused.`;
}

function dialogMessage(exam: ActiveExam): string {
  const total = exam.items.length;
  const unanswered = total - answeredCount(exam);
  return unanswered
    ? `You have answered ${String(total - unanswered)} of ${String(total)} questions (${String(unanswered)} ${plural(unanswered, "question")} still unanswered). Submit anyway?`
    : `You have answered all ${String(total)} questions. Submit and see your results?`;
}

function openDialog(runner: Runner, exam: ActiveExam): void {
  runner.dialogExamId = exam.id;
  runner.dom["exam-submit-message"].textContent = dialogMessage(exam);
  if (!runner.dom["exam-submit-dialog"].open) runner.dom["exam-submit-dialog"].showModal();
}

function syncDialog({ dom, dialogExamId }: Runner, exam: ActiveExam | null): void {
  if (!dom["exam-submit-dialog"].open) return;
  if (exam?.id === dialogExamId) dom["exam-submit-message"].textContent = dialogMessage(exam);
  else dom["exam-submit-dialog"].close();
}

function next(runner: Runner, exam: ActiveExam, option?: number): void {
  const select = (stored: ActiveExam) => (option === undefined ? stored : selectAnswer(stored, option));
  if (exam.index < exam.items.length - 1)
    runner.commands.update(stored => goToQuestion(select(stored), stored.index + 1), true);
  else {
    if (option !== undefined) runner.commands.update(select);
    openDialog(runner, select(exam));
  }
}

function renderChoices(runner: Runner, exam: ActiveExam, question: Question, shortcuts: boolean): void {
  const { dom } = runner;
  const item = exam.items[exam.index];
  if (!item) return;
  const key = `${exam.id}:${String(exam.index)}:${String(shortcuts)}`;
  if (runner.choicesKey !== key) {
    runner.choicesKey = key;
    const doc = dom["exam-choices"].ownerDocument;
    const state = { answered: false, selected: null, shortcuts };
    const rows = item.optionOrder.map((index, position) =>
      buildChoiceRow(doc, choiceItem(question, { index, position }, state), false)
    );
    dom["exam-choices"].replaceChildren(dom["exam-choices-legend"], ...rows);
  }
  for (const button of queryAll(dom["exam-choices"], "button[data-answer]", HTMLButtonElement)) {
    button.setAttribute("aria-pressed", String(Number(button.dataset["answer"]) === item.selected));
  }
}

function navigatorDot(doc: Document, exam: ActiveExam, index: number): HTMLButtonElement {
  const item = exam.items[index];
  const dot = doc.createElement("button");
  dot.type = "button";
  dot.dataset["index"] = String(index);
  dot.dataset["answered"] = String(item?.selected !== null);
  dot.dataset["flagged"] = String(item?.flagged);
  dot.textContent = String(index + 1);
  const states = [item?.selected === null ? "unanswered" : "answered", ...(item?.flagged ? ["flagged"] : [])];
  dot.setAttribute("aria-label", `Question ${String(index + 1)}, ${states.join(", ")}`);
  if (index === exam.index) dot.setAttribute("aria-current", "step");
  return dot;
}

function showFigure(dom: Dom, figure: CardView["figure"]): void {
  dom["exam-figure-wrap"].hidden = figure === null;
  if (!figure) return;
  dom["exam-figure"].src = figure.src;
  dom["exam-figure"].alt = figure.alt;
  dom["exam-figure-caption"].textContent = figure.caption;
}

function renderQuestion(runner: Runner, exam: ActiveExam, bank: BankIndex, shortcuts: boolean): void {
  const { dom } = runner;
  const item = exam.items[exam.index];
  const question = item ? examQuestion(item, bank) : null;
  if (!item || !question) return;
  dom["exam-question-title"].textContent = question.stem;
  showFigure(dom, selectFigure(question));
  renderChoices(runner, exam, question, shortcuts);
  dom["exam-prev"].disabled = exam.index === 0;
  dom["exam-flag"].setAttribute("aria-pressed", String(item.flagged));
  dom["exam-flag"].textContent = item.flagged ? "Flagged for review" : "Flag for review";
  dom["exam-next"].textContent = exam.index === exam.items.length - 1 ? "Review & submit" : "Next question";
  const doc = dom["exam-navigator"].ownerDocument;
  dom["exam-navigator"].replaceChildren(...exam.items.map((_, index) => navigatorDot(doc, exam, index)));
}

function render(runner: Runner, exam: ActiveExam, bank: BankIndex, now: number, shortcuts: boolean): void {
  const { dom } = runner;
  const paused = exam.runningSince === null;
  if (runner.shown?.id !== exam.id || !paused) {
    runner.discardArmed = false;
    dom["exam-discard"].textContent = "Discard exam";
  }
  runner.shown = exam;
  const total = String(exam.items.length);
  dom["exam-label"].textContent = exam.label;
  dom["exam-progress-counter"].textContent =
    `Question ${String(exam.index + 1)} of ${total} · ${String(answeredCount(exam))}/${total} answered`;
  showTime(runner, exam, now);
  dom["exam-paused"].hidden = !paused;
  dom["exam-question"].hidden = paused;
  if (!paused) renderQuestion(runner, exam, bank, shortcuts);
}

function runKey(runner: Runner, exam: ActiveExam, command: ExamKeyCommand): void {
  switch (command.kind) {
    case "answer": {
      const option = exam.items[exam.index]?.optionOrder[command.position - 1];
      if (option !== undefined) runner.commands.update(stored => selectAnswer(stored, option));
      return;
    }
    case "submit": {
      const option = exam.items[exam.index]?.optionOrder[command.position - 1];
      if (option !== undefined) next(runner, exam, option);
      return;
    }
    case "go":
      runner.commands.update(stored => goToQuestion(stored, command.index), true);
      return;
    case "next":
      next(runner, exam);
  }
}

function focusedChoice({ dom }: Runner, target: Element | null): number | null {
  const choice = target?.closest("button[data-answer]");
  return choice instanceof HTMLButtonElement && dom["exam-choices"].contains(choice)
    ? Number(choice.dataset["position"])
    : null;
}

function handleKey(runner: Runner, event: KeyboardEvent, exam: ActiveExam | null, shortcuts: boolean): void {
  if (!exam) return;
  const target = event.target instanceof Element ? event.target : null;
  const command = resolveExamKey(event, {
    enabled: shortcuts && exam.runningSince !== null,
    dialogOpen: Boolean(runner.dom["exam-view"].ownerDocument.querySelector("dialog[open]")),
    editableTarget: Boolean(target?.closest("input, textarea, select, [contenteditable]")),
    interactiveTarget: Boolean(target?.closest("button, a[href], summary")),
    focusedChoice: focusedChoice(runner, target),
    index: exam.index,
    count: exam.items.length,
    optionCount: exam.items[exam.index]?.optionOrder.length ?? 0
  });
  if (!command) return;
  event.preventDefault();
  runKey(runner, exam, command);
}

function bindEvents(runner: Runner): void {
  const { dom, commands } = runner;
  const current = () => runner.shown;
  dom["exam-choices"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-answer]") : null;
    const option = button instanceof HTMLButtonElement ? Number(button.dataset["answer"]) : null;
    if (option !== null) commands.update(exam => selectAnswer(exam, option));
  });
  dom["exam-navigator"].addEventListener("click", event => {
    const dot = event.target instanceof HTMLElement ? event.target.dataset["index"] : undefined;
    if (dot !== undefined) commands.update(exam => goToQuestion(exam, Number(dot)), true);
  });
  dom["exam-prev"].addEventListener("click", () => {
    commands.update(exam => goToQuestion(exam, exam.index - 1), true);
  });
  dom["exam-next"].addEventListener("click", () => {
    const exam = current();
    if (exam) next(runner, exam);
  });
  dom["exam-flag"].addEventListener("click", () => {
    commands.update(toggleFlag);
  });
  dom["exam-pause"].addEventListener("click", () => {
    commands.update(current()?.runningSince === null ? resumeExam : pauseExam, true);
  });
  dom["exam-resume"].addEventListener("click", () => {
    commands.update(resumeExam, true);
  });
  dom["exam-discard"].addEventListener("click", () => {
    if (runner.discardArmed) {
      commands.discard();
      return;
    }
    runner.discardArmed = true;
    dom["exam-discard"].textContent = "Confirm discard";
  });
  dom["exam-submit"].addEventListener("click", () => {
    const exam = current();
    if (exam) openDialog(runner, exam);
  });
  dom["exam-confirm-submit"].addEventListener("click", () => {
    dom["exam-submit-dialog"].close();
    if (runner.dialogExamId !== null) commands.submit(runner.dialogExamId);
  });
}

export function createExamRunner(dom: Dom, commands: RunnerCommands): ExamRunner {
  const runner: Runner = { dom, commands, shown: null, choicesKey: "", dialogExamId: null, discardArmed: false };
  bindEvents(runner);
  return {
    render: (exam, bank, now, shortcuts) => {
      render(runner, exam, bank, now, shortcuts);
    },
    showTime: (exam, now) => {
      showTime(runner, exam, now);
    },
    syncDialog: exam => {
      syncDialog(runner, exam);
    },
    handleKey: (event, exam, shortcuts) => {
      handleKey(runner, event, exam, shortcuts);
    },
    focusTarget: exam => (exam.runningSince === null ? dom["exam-paused-title"] : dom["exam-question-title"])
  };
}
