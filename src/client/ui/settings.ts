import { isOneOf, type Result } from "../../shared/decode.ts";
import type { SamplingToggle } from "../../shared/progress.ts";
import { noVariants, type StudyScopeGroup } from "../core/bank.ts";
import { maximumSampleCount, startingSampleFor } from "../core/card.ts";
import { reviewIntervalSummary } from "../core/labels.ts";
import { defaultReviewSettings, intervals, reviewDaysLimit } from "../core/records.ts";
import type { FocusTarget, ReviewSettings } from "../core/types.ts";
import type { BankLoader } from "../state/bank-loader.ts";
import type { Preferences, StudyScopePreference } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import type { SyncClient } from "../state/sync.ts";
import type { Dom } from "./dom.ts";
import { bindFileImport, downloadJson, downloadJsonText } from "./io.ts";
import type { RenderView, Screen } from "./screen.ts";
import type { StudyCardHost } from "./study/screen.ts";

export interface SettingsScreenDeps {
  readonly dom: Dom;
  readonly store: Pick<
    ProgressStore,
    "bank" | "study" | "configure" | "reconcile" | "saveReviewSettings" | "setSampling"
  >;
  readonly loader: Pick<
    BankLoader,
    "decodeCustomBank" | "saveCustomBank" | "removeCustomBank" | "readUnreadableBankText"
  >;
  readonly sync: Pick<SyncClient, "queue">;
  readonly preferences: Pick<Preferences, "set">;
  readonly cardHost: Pick<StudyCardHost, "hideCard">;
  readonly reloadPage: () => void;
  readonly refreshStudy: (focus?: FocusTarget) => void;
}

export interface SettingsScreenUi {
  readonly screen: Screen;
  resetOnBankChange(): void;
  bindEvents(): void;
}

interface SettingsState {
  readonly deps: SettingsScreenDeps;
  reviewFormDirty: boolean;
}

interface StudyScopeToggle {
  readonly group: StudyScopeGroup;
  readonly preference: StudyScopePreference;
  readonly section: "optional-paper-settings" | "historical-settings" | "lecture-question-settings";
  readonly checkbox: "include-optional-papers" | "include-historical" | "exclude-lecture-questions";
  readonly checkedWhenIncluded: boolean;
}

const studyScopeToggles: readonly StudyScopeToggle[] = [
  {
    group: "optionalPapers",
    preference: "includeOptionalPapers",
    section: "optional-paper-settings",
    checkbox: "include-optional-papers",
    checkedWhenIncluded: true
  },
  {
    group: "historical",
    preference: "includeHistorical",
    section: "historical-settings",
    checkbox: "include-historical",
    checkedWhenIncluded: true
  },
  {
    group: "lectureQuestions",
    preference: "excludeLectureQuestions",
    section: "lecture-question-settings",
    checkbox: "exclude-lecture-questions",
    checkedWhenIncluded: false
  }
];

const reviewModes: readonly ReviewSettings["mode"][] = ["growing", "fixed"];

function readReviewMode(dom: Dom): ReviewSettings["mode"] {
  const { value } = dom["review-mode"];
  return isOneOf(reviewModes, value) ? value : "growing";
}

function updateReviewIntervalPreview(dom: Dom): void {
  const mode = readReviewMode(dom);
  const input = dom["review-days"];
  input.max = String(reviewDaysLimit(mode));
  dom["review-days-label"].textContent = mode === "fixed" ? "Repeat every (days)" : "Maximum interval (days)";
  dom["review-intervals"].textContent = reviewIntervalSummary(mode, input.valueAsNumber, input.validity.valid);
}

function renderSamplingSettings(dom: Dom, view: RenderView): void {
  const count = maximumSampleCount(view.bank.variants);
  const { sampling, examSamples } = view.sampling;
  const start = dom["sample-start"];
  dom["sample-settings"].hidden = count < 2;
  dom["sample-exam-questions"].disabled = !sampling.enabled;
  dom["sample-questions"].checked = sampling.enabled;
  dom["sample-exam-questions"].checked = examSamples.enabled;
  start.disabled = !sampling.enabled || count < 2;
  if (start.options.length !== count) {
    const options = document.createDocumentFragment();
    for (let sample = 1; sample <= count; sample += 1) {
      const number = String(sample);
      options.append(new Option(`Sample ${number}`, number));
    }
    start.replaceChildren(options);
  }
  start.value = String(startingSampleFor(count, view.sampling));
}

function renderScreen(state: SettingsState, view: RenderView, focus?: FocusTarget): void {
  const { dom, cardHost } = state.deps;
  cardHost.hideCard();
  dom["settings-view"].hidden = false;
  for (const toggle of studyScopeToggles) {
    const included = view.bank.studyScope?.[toggle.group];
    dom[toggle.section].hidden = included === undefined;
    dom[toggle.checkbox].checked = included === toggle.checkedWhenIncluded;
  }
  renderSamplingSettings(dom, view);
  if (!state.reviewFormDirty) {
    const { mode, days, retry } = view.study.reviewSettings;
    dom["review-mode"].value = mode;
    dom["review-days"].value = String(days);
    dom["same-session-retries"].checked = retry;
    updateReviewIntervalPreview(dom);
  }
  if (focus) dom["settings-title"].focus();
}

function bindReviewFormEvents(state: SettingsState): void {
  const { dom, store, sync, refreshStudy } = state.deps;
  dom["review-mode"].addEventListener("change", () => {
    const study = store.study();
    if (!study) return;
    const mode = readReviewMode(dom);
    const nextDays =
      study.reviewSettings.mode === mode
        ? study.reviewSettings.days
        : mode === "fixed"
          ? intervals[0]
          : defaultReviewSettings.days;
    dom["review-days"].value = String(nextDays);
    updateReviewIntervalPreview(dom);
  });
  dom["review-settings"].addEventListener("input", () => {
    state.reviewFormDirty = true;
    dom["review-settings-status"].textContent = "";
    updateReviewIntervalPreview(dom);
  });
  dom["review-settings"].addEventListener("submit", event => {
    event.preventDefault();
    if (!store.study() || !dom["review-settings"].reportValidity()) return;
    const result = store.saveReviewSettings({
      mode: readReviewMode(dom),
      days: dom["review-days"].valueAsNumber,
      retry: dom["same-session-retries"].checked
    });
    const status = dom["review-settings-status"];
    if (result === "stale") {
      status.textContent = "Reload to use the current question bank before saving.";
      return;
    }
    if (result !== "saved") return;
    state.reviewFormDirty = false;
    status.textContent = "Review schedule saved.";
    refreshStudy();
    sync.queue();
  });
}

function handleImportedBank(deps: SettingsScreenDeps, file: Result<string, string>): void {
  const { dom, loader, store, sync, refreshStudy } = deps;
  if (!file.ok) {
    dom["bank-status"].textContent = `Bank not loaded: ${file.error}`;
    return;
  }
  const candidate = loader.decodeCustomBank(file.value);
  if (!candidate.ok) {
    dom["bank-status"].textContent = `Bank not loaded: ${candidate.error.message || "invalid JSON"}`;
    return;
  }
  const saved = loader.saveCustomBank(candidate.value);
  if (!saved && !dom["download-saved-bank"].hidden) {
    dom["bank-status"].textContent =
      "The browser could not save the replacement bank. Download the original to keep a copy.";
    return;
  }
  dom["download-saved-bank"].hidden = true;
  dom["download-bank"].hidden = false;
  store.configure({ bank: candidate.value, custom: true, variants: noVariants }, "settings");
  if (!saved) {
    dom["bank-status"].textContent +=
      " This browser could not persist the imported bank; it remains available in this tab.";
  }
  refreshStudy();
  sync.queue();
}

function bindSamplingEvents({ dom, store, sync, refreshStudy }: SettingsScreenDeps): void {
  const samplingBindings: readonly [HTMLInputElement, SamplingToggle][] = [
    [dom["sample-questions"], "sampling"],
    [dom["sample-exam-questions"], "examSamples"]
  ];
  for (const [checkbox, key] of samplingBindings) {
    checkbox.addEventListener("change", () => {
      if (store.setSampling(key, checkbox.checked) !== "saved") return;
      refreshStudy();
      sync.queue();
    });
  }
  const start = dom["sample-start"];
  start.addEventListener("change", () => {
    if (store.setSampling("startSample", Number(start.value)) !== "saved") return;
    refreshStudy();
    sync.queue();
  });
}

function bindBankEvents(deps: SettingsScreenDeps): void {
  const { dom, store, loader } = deps;
  dom["download-bank"].addEventListener("click", () => {
    if (!store.study()) return;
    store.reconcile();
    const bank = store.bank();
    if (!bank) return;
    downloadJson("questions.json", bank.bank);
  });
  dom["download-saved-bank"].addEventListener("click", () => {
    const text = loader.readUnreadableBankText();
    if (text !== null) downloadJsonText("saved-questions.json", text);
  });
  bindFileImport(dom["import-bank"], dom["bank-file"], result => {
    handleImportedBank(deps, result);
  });
  dom["restore-bank"].addEventListener("click", () => {
    if (loader.removeCustomBank()) deps.reloadPage();
    else dom["bank-status"].textContent = "The browser could not restore the default bank.";
  });
}

function bindStudyScopeEvents({ dom, preferences, refreshStudy }: SettingsScreenDeps): void {
  for (const toggle of studyScopeToggles) {
    const checkbox = dom[toggle.checkbox];
    checkbox.addEventListener("change", () => {
      preferences.set(toggle.preference, checkbox.checked);
      refreshStudy();
    });
  }
}

export function createSettingsScreen(deps: SettingsScreenDeps): SettingsScreenUi {
  const state: SettingsState = { deps, reviewFormDirty: false };
  const reset = () => {
    state.reviewFormDirty = false;
    deps.dom["review-settings-status"].textContent = "";
  };
  return {
    screen: {
      render: (view, focus) => {
        renderScreen(state, view, focus);
      },
      hide: () => {
        deps.dom["settings-view"].hidden = true;
      },
      focusTarget: () => deps.dom["settings-title"],
      leave: reset
    },
    resetOnBankChange: reset,
    bindEvents: () => {
      bindReviewFormEvents(state);
      bindSamplingEvents(deps);
      bindBankEvents(deps);
      bindStudyScopeEvents(deps);
    }
  };
}
