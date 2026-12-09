import type { ExamAttempt } from "../../../shared/exams.ts";
import { examRemainingSec, formatClock, pauseExam, type ActiveExam } from "../../core/exam/session.ts";
import { attemptStats, examDateLabel, examScoreLabel, type ExamScoring } from "../../core/exam/stats.ts";
import type { ExamScope } from "../../core/exam/selection.ts";
import type { BankIndex } from "../../core/bank.ts";
import { plural, type CourseLabels } from "../../core/labels.ts";
import type { ViewAction } from "../../core/view-actions.ts";
import type { ExamStore } from "../../state/exam-store.ts";
import type { Clock } from "../../state/ports.ts";
import type { ProgressStore } from "../../state/progress-store.ts";
import type { Dom } from "../dom.ts";
import type { Screen } from "../screen.ts";
import type { StudyCardHost } from "../study/screen.ts";
import { createExamReview, type ExamReview } from "./review.ts";
import { createExamRunner, type ExamRunner } from "./runner.ts";
import { createExamSetup, type ExamSetup } from "./setup.ts";

export interface ExamScreenDeps {
  readonly dom: Dom;
  readonly course: CourseLabels;
  readonly examScope: (bank: BankIndex) => ExamScope;
  readonly examScoring: ExamScoring;
  readonly store: Pick<ProgressStore, "bank" | "study" | "exams" | "isStale">;
  readonly examStore: ExamStore;
  readonly clock: Pick<Clock, "now">;
  readonly cardHost: Pick<StudyCardHost, "hideCard">;
  readonly dispatchView: (action: ViewAction) => void;
  shortcutsEnabled(): boolean;
}

export interface ExamScreenUi {
  readonly screen: Screen;
  /** Shows the saved exam again after storage changed, e.g. in another tab. */
  refresh(): void;
  /** Switches to the Exam tab and shows the review of a completed exam. */
  openReview(examId: string): void;
}

interface ExamUi {
  readonly deps: ExamScreenDeps;
  readonly setup: ExamSetup;
  readonly runner: ExamRunner;
  readonly review: ExamReview;
  visible: boolean;
  reviewId: string | null;
  ticker: ReturnType<typeof setInterval> | null;
}

function showBadge(dom: Dom, exam: ActiveExam | null, now: number): void {
  const badge = dom["exam-timer-badge"];
  badge.hidden = exam === null;
  if (exam) badge.textContent = exam.runningSince === null ? "Paused" : formatClock(examRemainingSec(exam, now));
}

function tick(ui: ExamUi): void {
  const exam = ui.deps.examStore.active();
  const now = ui.deps.clock.now();
  showBadge(ui.deps.dom, exam, now);
  if (exam && ui.visible) ui.runner.showTime(exam, now);
  keepTicking(ui, exam);
}

function keepTicking(ui: ExamUi, exam: ActiveExam | null): void {
  const running = exam !== null && exam.runningSince !== null;
  if (running && ui.ticker === null) {
    ui.ticker = setInterval(() => {
      tick(ui);
    }, 1000);
  } else if (!running && ui.ticker !== null) {
    clearInterval(ui.ticker);
    ui.ticker = null;
  }
}

function focusTarget(ui: ExamUi): HTMLElement {
  const { dom, examStore } = ui.deps;
  const exam = examStore.active();
  if (exam) return ui.runner.focusTarget(exam);
  return dom["exam-review"].hidden ? dom["exam-title"] : dom["exam-review-title"];
}

function showLastResult(dom: Dom, latest: ExamAttempt | undefined, scoring: ExamScoring): void {
  dom["exam-last-result"].hidden = !latest;
  if (latest) {
    dom["exam-last-result-text"].textContent =
      `Last result: ${examScoreLabel(latest, scoring)} · ${examDateLabel(latest)}`;
  }
}

function render(ui: ExamUi, focus = false): void {
  const { dom, examStore, store, clock } = ui.deps;
  const exam = examStore.active();
  ui.runner.syncDialog(exam);
  showBadge(dom, exam, clock.now());
  keepTicking(ui, exam);
  const bank = store.bank();
  const study = store.study();
  if (!ui.visible || !bank || !study) return;
  const attempt = exam ? undefined : store.exams().find(({ id }) => id === ui.reviewId);
  dom["exam-runner"].hidden = !exam;
  dom["exam-review"].hidden = !attempt;
  dom["exam-setup"].hidden = Boolean(exam || attempt);
  if (exam) ui.runner.render(exam, bank, clock.now(), ui.deps.shortcutsEnabled());
  else if (attempt) ui.review.render(attempt, bank);
  else {
    ui.setup.render({ bank, records: study.records, stale: store.isStale(), needsReload: examStore.needsReload() });
    showLastResult(dom, store.exams()[0], ui.deps.examScoring);
  }
  if (focus) focusTarget(ui).focus();
}

function after(ui: ExamUi, task: Promise<unknown>, focus = false): void {
  void task.then(() => {
    render(ui, focus);
  });
}

function submit(ui: ExamUi, examId: string): void {
  void ui.deps.examStore.submit(examId).then(attempt => {
    if (attempt) {
      const { correct, total, unscored } = attemptStats(attempt, ui.deps.examScoring);
      ui.reviewId = attempt.id;
      const note = unscored ? ` ${String(unscored)} hidden ${plural(unscored, "question")} not scored.` : "";
      const score = total ? `Score: ${String(correct)} of ${String(total)}.` : "No scored questions.";
      ui.deps.dom.announcement.textContent = `Exam submitted. ${score}${note}`;
    }
    render(ui, true);
  });
}

function createViews(deps: ExamScreenDeps, ui: () => ExamUi) {
  const { dom, course, store, examStore, examScope, examScoring } = deps;
  const showReview = (examId: string | null) => {
    ui().reviewId = examId;
    render(ui(), true);
  };
  dom["exam-last-review"].addEventListener("click", () => {
    showReview(store.exams()[0]?.id ?? null);
  });
  return {
    setup: createExamSetup({
      dom,
      course,
      examScope,
      start: config => {
        after(ui(), examStore.start(config), true);
      },
      startPast: async config => {
        await examStore.startPast(config);
        render(ui(), true);
        return examStore.active() !== null;
      },
      changed: () => {
        render(ui());
      }
    }),
    runner: createExamRunner(dom, {
      update: (transition, focus) => {
        after(ui(), examStore.update(transition), focus);
      },
      discard: () => {
        after(ui(), examStore.discard(), true);
      },
      submit: examId => {
        submit(ui(), examId);
      }
    }),
    review: createExamReview(dom, { course, scoring: examScoring }, () => {
      showReview(null);
    })
  };
}

export function createExamScreen(deps: ExamScreenDeps): ExamScreenUi {
  const { dom, examStore } = deps;
  const ui: ExamUi = { deps, ...createViews(deps, () => ui), visible: false, reviewId: null, ticker: null };
  const screen: Screen = {
    render: (_view, focus) => {
      deps.cardHost.hideCard();
      ui.visible = true;
      dom["exam-view"].hidden = false;
      render(ui, focus === "exam-title");
    },
    hide: () => {
      ui.visible = false;
      dom["exam-view"].hidden = true;
    },
    leave: () => {
      const exam = examStore.active();
      if (exam && exam.runningSince !== null) after(ui, examStore.update(pauseExam));
    },
    focusTarget: () => focusTarget(ui),
    updateProgress: () => {
      render(ui);
      return true;
    }
  };
  dom["exam-view"].ownerDocument.addEventListener("keydown", event => {
    if (ui.visible) ui.runner.handleKey(event, examStore.active(), deps.shortcutsEnabled());
  });
  return {
    screen,
    refresh: () => {
      examStore.refresh();
      render(ui);
    },
    openReview: examId => {
      ui.reviewId = examId;
      deps.dispatchView({ type: "set-mode", mode: "exam" });
    }
  };
}
