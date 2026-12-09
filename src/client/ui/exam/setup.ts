import { isOneOf } from "../../../shared/decode.ts";
import type { BankIndex } from "../../core/bank.ts";
import {
  defaultExamConfig,
  examMinutes,
  examPool,
  type ExamScope,
  examQuestionCount,
  examVariantModes,
  isExamQuestion,
  type ExamConfig
} from "../../core/exam/selection.ts";
import {
  lectureFilterLabel,
  originFilterLabels,
  paperFilterLabel,
  plural,
  type CourseLabels
} from "../../core/labels.ts";
import { questionKinds, type ReadonlyRecords } from "../../core/types.ts";
import type { Dom } from "../dom.ts";
import { bindDropdownBehavior, createFilterGroup } from "../filter-group.ts";
import type { PastExamConfig } from "../../core/exam/past.ts";
import { createPastExamSetup } from "./past-setup.ts";

export interface SetupState {
  readonly bank: BankIndex;
  readonly records: ReadonlyRecords;
  readonly stale: boolean;
  readonly needsReload: boolean;
}

export interface ExamSetup {
  render(state: SetupState): void;
}

interface SetupDeps {
  readonly dom: Dom;
  readonly course: CourseLabels;
  readonly examScope: (bank: BankIndex) => ExamScope;
  start(config: ExamConfig): void;
  startPast(config: PastExamConfig): void;
  changed(): void;
}

function presetButton(doc: Document, minutes: number): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "sources-toggle";
  button.dataset["minutes"] = String(minutes);
  const count = examQuestionCount(minutes);
  button.textContent = `${String(minutes)} min · ${String(count)} ${plural(count, "question")}`;
  return button;
}

const showAll: ExamScope = { hidden: () => false, historical: () => false, historicalIncluded: true };

function poolStatus(available: number, required: number, minutes: number, hiding: boolean): string {
  const eligible = `${String(available)} eligible ${plural(available, "question")}`;
  const hint = hiding ? " Questions hidden in Settings are left out." : "";
  return available >= required
    ? `${eligible} · ${String(required)} will be sampled.`
    : `Only ${eligible}; ${String(minutes)} min needs ${String(required)}. Widen the filters or pick a shorter exam.${hint}`;
}

export function createExamSetup(deps: SetupDeps): ExamSetup {
  const { dom, course } = deps;
  let config = defaultExamConfig;
  let shownBank: BankIndex | null = null;
  let mode: "build" | "past" = "build";
  const past = createPastExamSetup({
    dom,
    course,
    examScope: deps.examScope,
    start: config => {
      deps.startPast(config);
    },
    changed: () => {
      deps.changed();
    }
  });
  const lectures = createFilterGroup(dom["exam-lecture-filter"], "All lectures");
  const origins = createFilterGroup(dom["exam-origin-filter"], "All question origins");
  const papers = createFilterGroup(dom["exam-paper-filter"], "All exam papers");
  const update = (patch: Partial<ExamConfig>) => {
    config = { ...config, ...patch };
    deps.changed();
  };

  bindDropdownBehavior([dom["exam-lecture-filter"], dom["exam-origin-filter"], dom["exam-paper-filter"]]);
  dom["exam-presets"].replaceChildren(
    ...examMinutes.map(minutes => presetButton(dom["exam-presets"].ownerDocument, minutes))
  );
  dom["exam-presets"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-minutes]") : null;
    if (button instanceof HTMLButtonElement) update({ minutes: Number(button.dataset["minutes"]) });
  });
  lectures.onSelectionChange(selected => {
    update({ lectures: selected });
  });
  origins.onSelectionChange(selected => {
    update({ origins: selected.filter(kind => isOneOf(questionKinds, kind)) });
  });
  papers.onSelectionChange(selected => {
    update({ papers: selected });
  });
  dom["exam-include-parked"].addEventListener("change", () => {
    update({ includeParked: dom["exam-include-parked"].checked });
  });
  dom["exam-variant-mode"].addEventListener("change", () => {
    const { value } = dom["exam-variant-mode"];
    if (isOneOf(examVariantModes, value)) update({ variantMode: value });
  });
  dom["exam-start"].addEventListener("click", () => {
    deps.start(config);
  });
  dom["exam-mode"].addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest("button[data-exam-mode]") : null;
    const chosen = button instanceof HTMLButtonElement ? button.dataset["examMode"] : undefined;
    if (chosen === "build" || chosen === "past") {
      mode = chosen;
      deps.changed();
    }
  });

  function showBank(bank: BankIndex): void {
    config = defaultExamConfig;
    shownBank = bank;
    const eligible = bank.questions.filter(isExamQuestion);
    const inLectures = new Set(eligible.map(question => String(question.lecture)));
    const inOrigins = new Set(eligible.map(question => question.kind));
    const inPapers = new Set(eligible.map(question => question.paper));
    lectures.showOptions(
      bank.lectureValues
        .filter(value => inLectures.has(value))
        .map(value => ({ value, label: lectureFilterLabel(course, value) }))
    );
    origins.showOptions(
      questionKinds.filter(value => inOrigins.has(value)).map(value => ({ value, label: originFilterLabels[value] }))
    );
    papers.showOptions(
      bank.paperValues
        .filter(value => inPapers.has(value))
        .map(value => ({ value, label: paperFilterLabel(course, value) }))
    );
    dom["exam-variant-field"].hidden = bank.variants.size === 0;
  }

  function showMode(): void {
    dom["exam-build"].hidden = mode !== "build";
    dom["exam-past"].hidden = mode !== "past";
    for (const button of dom["exam-mode"].querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset["examMode"] === mode));
    }
  }

  function renderBuilder({ bank, records, stale, needsReload }: SetupState): void {
    if (bank !== shownBank) showBank(bank);
    for (const button of dom["exam-presets"].querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset["minutes"] === String(config.minutes)));
    }
    lectures.showSelection(config.lectures);
    origins.showSelection(config.origins);
    papers.showSelection(config.papers);
    dom["exam-include-parked"].checked = config.includeParked;
    dom["exam-variant-mode"].value = config.variantMode;
    const scope = deps.examScope(bank);
    const available = examPool(bank, records, config, scope).length;
    const required = examQuestionCount(config.minutes);
    const status = dom["exam-pool-status"];
    status.textContent = needsReload
      ? "Reload to continue your saved exam."
      : poolStatus(available, required, config.minutes, examPool(bank, records, config, showAll).length > available);
    status.dataset["blocked"] = String(needsReload || available < required);
    dom["exam-start"].disabled = stale || needsReload || available < required;
  }

  return {
    render: state => {
      showMode();
      if (mode === "past") past.render(state);
      else renderBuilder(state);
    }
  };
}
