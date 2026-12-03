import { noVariants } from "../core/bank.ts";
import { localDay } from "../core/dates.ts";
import type { BankLoader, BankProblem } from "../state/bank-loader.ts";
import type { DeviceKey } from "../state/device-key.ts";
import type { Clock } from "../state/ports.ts";
import type { Preferences } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import { classifyStorageChange, type StorageKeys } from "../state/storage-keys.ts";
import type { SyncClient } from "../state/sync.ts";
import type { DevicesUi } from "./devices.ts";
import type { Dom } from "./dom.ts";
import type { LayoutUi } from "./layout.ts";
import type { RenderLoop } from "./render-loop.ts";
import type { TourUi } from "./tour.ts";

export interface BootstrapDeps {
  readonly dom: Dom;
  readonly keys: StorageKeys;
  readonly clock: Pick<Clock, "date">;
  readonly preferences: Preferences;
  readonly device: Pick<DeviceKey, "key" | "isOtherKey">;
  readonly loader: Pick<BankLoader, "loadInitial" | "servedDefault" | "decodeCustomBank" | "defaults">;
  readonly store: Pick<ProgressStore, "bank" | "study" | "configure" | "reconcile" | "markStale">;
  readonly sync: SyncClient;
  readonly layout: Pick<LayoutUi, "applyExternalPreference" | "bindMediaEvents" | "adaptFilters" | "applyPreferences">;
  readonly devices: Pick<
    DevicesUi,
    "connect" | "isResumePending" | "finishResume" | "hasInvalidResumeLink" | "showCopyResumeButton"
  >;
  readonly tour: Pick<TourUi, "open" | "wasOpened">;
  readonly renderLoop: Pick<RenderLoop, "render" | "refreshProgressDisplay">;
}

function bankProblemText(problem: BankProblem | null): string {
  if (!problem) return "";
  switch (problem.kind) {
    case "saved-bank-invalid":
      return `Saved bank could not be loaded (${problem.message || "invalid JSON"}); using the default bank.`;
    case "served-bank-unavailable":
      return "Adjacent questions.json was unavailable; using the embedded default bank.";
    case "served-bank-failed":
      return `Adjacent questions.json could not be loaded (${problem.message || "network error"}); using the embedded default bank.`;
  }
}

function refreshStudyView(deps: BootstrapDeps): void {
  const outcome = deps.store.reconcile();
  const study = deps.store.study();
  if (outcome === "reconfigured") deps.renderLoop.render();
  else if (outcome !== "same" || (study && study.day !== localDay(deps.clock.date()))) {
    deps.renderLoop.refreshProgressDisplay();
  }
  deps.sync.queue();
}

async function initializeBank(deps: BootstrapDeps): Promise<void> {
  const initial = await deps.loader.loadInitial();
  if (initial.variantsProblem) console.warn(`Scenario samples are off: ${initial.variantsProblem}`);
  const status = bankProblemText(initial.problem);
  if (status && !initial.bank.questions.length) {
    deps.dom["empty-view"].hidden = false;
    deps.dom["empty-title"].textContent = "Question bank could not load";
    deps.dom["empty-message"].textContent = "Check your connection and reload to continue studying.";
    return;
  }
  deps.store.configure(initial, deps.devices.hasInvalidResumeLink() ? "settings" : undefined);
  if (status) deps.dom["bank-status"].textContent += ` ${status}`;
  if (deps.devices.isResumePending()) {
    deps.dom["empty-view"].hidden = false;
    deps.dom["empty-title"].textContent = "Opening your study progress";
    deps.dom["empty-message"].textContent = "";
    await deps.sync.run();
    deps.devices.finishResume();
  } else {
    deps.sync.queue();
  }
  deps.renderLoop.render();
  deps.devices.showCopyResumeButton();
  if (initial.bank.questions.length && !deps.tour.wasOpened() && !deps.preferences.get("tourSeen")) {
    deps.tour.open();
  }
}

function runInitializeBank(deps: BootstrapDeps): void {
  void initializeBank(deps).catch((error: unknown) => {
    console.error("Failed to initialize question bank.", error);
  });
}

function switchBankFromOtherTab(deps: BootstrapDeps, text: string | null): void {
  if (!text && !deps.loader.servedDefault()) {
    runInitializeBank(deps);
    return;
  }
  const imported = text ? deps.loader.decodeCustomBank(text) : null;
  if (imported && !imported.ok) {
    deps.store.markStale();
    deps.dom["bank-status"].textContent =
      `Question bank changed in another tab and could not be loaded (${imported.error.message || "invalid JSON"}). Reload this page to continue.`;
    return;
  }
  deps.store.configure(
    imported ? { bank: imported.value, custom: true, variants: noVariants } : deps.loader.defaults()
  );
  deps.renderLoop.render();
  deps.sync.queue();
}

function handleStorageEvent(deps: BootstrapDeps, event: StorageEvent): void {
  const bank = deps.store.bank();
  const profile = bank ? deps.keys.profile(deps.device.key(), bank.bank.id) : null;
  const change = classifyStorageChange(deps.keys, event.key, profile);
  switch (change.kind) {
    case "preference":
      deps.preferences.receive(change.name, event.newValue);
      deps.layout.applyExternalPreference(change.name);
      return;
    case "device":
      if (deps.device.isOtherKey(event.newValue)) window.location.reload();
      return;
    case "custom-bank":
      switchBankFromOtherTab(deps, event.newValue);
      return;
    case "progress": {
      const outcome = deps.store.reconcile();
      if (outcome === "reconfigured") deps.renderLoop.render();
      else if (outcome !== "same") deps.renderLoop.refreshProgressDisplay();
      return;
    }
    case "other":
      return;
  }
}

function bindGlobalEvents(deps: BootstrapDeps): void {
  const doc = deps.dom.quiz.ownerDocument;
  window.addEventListener("online", () => {
    deps.sync.queue();
  });
  window.addEventListener("hashchange", () => {
    if (new URLSearchParams(window.location.hash.slice(1)).has("pair")) window.location.reload();
  });
  window.addEventListener("focus", () => {
    refreshStudyView(deps);
  });
  doc.addEventListener("visibilitychange", () => {
    if (!doc.hidden) refreshStudyView(deps);
  });
  window.addEventListener("storage", event => {
    handleStorageEvent(deps, event);
  });
}

export function startApp(deps: BootstrapDeps): void {
  bindGlobalEvents(deps);
  deps.layout.bindMediaEvents();
  deps.layout.adaptFilters();
  deps.layout.applyPreferences();
  deps.devices.connect();
  runInitializeBank(deps);
}
