import { isOneOf } from "../../../shared/decode.ts";
import { maxExamItems } from "../../../shared/exams.ts";
import type { BankIndex } from "../../core/bank.ts";
import { defaultPastExamConfig, pastExamPapers, planPastExam, type PastExamConfig } from "../../core/exam/past.ts";
import { optionOrders } from "../../core/exam/selection.ts";
import { paperDisplayName, plural } from "../../core/labels.ts";
import type { SetupDeps, SetupState } from "./setup.ts";

function historicalNote(count: number, excluded: boolean, historicalIncluded: boolean): string {
  const questions = `${String(count)} ${plural(count, "question")} on material the course no longer covers`;
  if (excluded) return `Leaves out ${questions}.`;
  return historicalIncluded ? "" : `Keeps ${questions} unscored while historical questions are off in Settings.`;
}

function pastExamStatus(plan: ReturnType<typeof planPastExam>, needsReload: boolean): string {
  if (needsReload) return "Reload to continue your saved exam.";
  if (plan.blocked === "empty") return "No eligible questions.";
  if (plan.blocked === "too-long") return `Past exams support up to ${String(maxExamItems)} questions.`;
  const count = plan.questions.length;
  return `${String(count)} ${plural(count, "question")} · ${String(plan.minutes)} min`;
}

export function createPastExamSetup(deps: Pick<SetupDeps, "dom" | "course" | "examScope" | "startPast" | "changed">) {
  const { dom, course } = deps;
  const paperSelect = dom["exam-past-paper"];
  let config = defaultPastExamConfig;
  let shownBank: BankIndex | null = null;
  const update = (patch: Partial<PastExamConfig>) => {
    config = { ...config, ...patch };
    deps.changed();
  };

  paperSelect.addEventListener("change", () => {
    update({ paper: paperSelect.value || null });
  });
  dom["exam-past-option-order"].addEventListener("change", () => {
    const { value } = dom["exam-past-option-order"];
    if (isOneOf(optionOrders, value)) update({ optionOrder: value });
  });
  dom["exam-past-exclude"].addEventListener("change", () => {
    update({ excludeHistorical: dom["exam-past-exclude"].checked });
  });
  dom["exam-past-start"].addEventListener("click", () => {
    void deps.startPast(config).then(started => {
      if (started) config = { ...config, excludeHistorical: null };
    });
  });

  return {
    render: ({ bank, stale, needsReload }: Pick<SetupState, "bank" | "stale" | "needsReload">) => {
      if (bank !== shownBank) {
        const papers = pastExamPapers(bank);
        config = { ...defaultPastExamConfig, paper: papers[0] ?? null };
        shownBank = bank;
        paperSelect.replaceChildren(...papers.map(paper => new Option(paperDisplayName(course, paper), paper)));
        paperSelect.disabled = papers.length === 0;
      }
      const scope = deps.examScope(bank);
      const plan = planPastExam(bank, config, scope);
      const { historicalCount, excludeHistorical } = plan;
      dom["exam-past-option-order"].value = config.optionOrder;
      dom["exam-past-historical"].hidden = historicalCount === 0;
      dom["exam-past-exclude"].checked = excludeHistorical;
      dom["exam-past-exclude-note"].textContent = historicalNote(
        historicalCount,
        excludeHistorical,
        scope.historicalIncluded
      );
      dom["exam-past-status"].textContent = pastExamStatus(plan, needsReload);
      dom["exam-past-status"].dataset["blocked"] = String(needsReload || plan.blocked !== null);
      dom["exam-past-start"].disabled = stale || needsReload || plan.blocked !== null;
    }
  };
}
