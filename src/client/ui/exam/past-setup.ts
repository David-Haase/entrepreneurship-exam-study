import { isOneOf } from "../../../shared/decode.ts";
import type { BankIndex } from "../../core/bank.ts";
import {
  defaultPastExamConfig,
  excludesHistorical,
  pastExamPapers,
  pastExamQuestions,
  type PastExamConfig
} from "../../core/exam/past.ts";
import { examMinutesFor, optionOrders, paperQuestions, type ExamScope } from "../../core/exam/selection.ts";
import { paperFilterLabel, plural } from "../../core/labels.ts";
import type { SetupDeps, SetupState } from "./setup.ts";

export interface PastExamSetup {
  render(state: SetupState): void;
}

function historicalNote(count: number, excluded: boolean, scope: ExamScope): string {
  const questions = `${String(count)} ${plural(count, "question")} on material the course no longer covers`;
  if (excluded) return `Leaves out ${questions}.`;
  return scope.historicalIncluded
    ? ""
    : `Keeps ${questions}. They are not scored, because historical questions are off in Settings.`;
}

export function createPastExamSetup(deps: SetupDeps): PastExamSetup {
  const { dom, course } = deps;
  let config = defaultPastExamConfig;
  let shownBank: BankIndex | null = null;
  const update = (patch: Partial<PastExamConfig>) => {
    config = { ...config, ...patch };
    deps.changed();
  };

  dom["exam-past-paper"].addEventListener("change", () => {
    update({ paper: dom["exam-past-paper"].value });
  });
  dom["exam-past-option-order"].addEventListener("change", () => {
    const { value } = dom["exam-past-option-order"];
    if (isOneOf(optionOrders, value)) update({ optionOrder: value });
  });
  dom["exam-past-exclude"].addEventListener("change", () => {
    update({ excludeHistorical: dom["exam-past-exclude"].checked });
  });
  dom["exam-past-start"].addEventListener("click", () => {
    deps.startPast(config);
  });

  return {
    render: ({ bank, stale, needsReload }) => {
      const papers = pastExamPapers(bank);
      if (bank !== shownBank) {
        config = defaultPastExamConfig;
        shownBank = bank;
        dom["exam-past-paper"].replaceChildren(
          ...papers.map(paper => new Option(paperFilterLabel(course, paper), paper))
        );
      }
      if (config.paper === null || !papers.includes(config.paper)) config = { ...config, paper: papers[0] ?? null };
      const scope = deps.examScope(bank);
      const { paper } = config;
      const historical = paper === null ? 0 : paperQuestions(bank, paper).filter(scope.historical).length;
      const excluded = excludesHistorical(config, scope);
      const count = pastExamQuestions(bank, config, scope).length;
      dom["exam-past-paper"].value = paper ?? "";
      dom["exam-past-option-order"].value = config.optionOrder;
      dom["exam-past-historical"].hidden = historical === 0;
      dom["exam-past-exclude"].checked = excluded;
      dom["exam-past-exclude-note"].textContent = historicalNote(historical, excluded, scope);
      dom["exam-past-status"].textContent = needsReload
        ? "Reload to continue your saved exam."
        : `${String(count)} ${plural(count, "question")} · ${String(examMinutesFor(count))} min`;
      dom["exam-past-status"].dataset["blocked"] = String(needsReload);
      dom["exam-past-start"].disabled = stale || needsReload || count === 0;
    }
  };
}
