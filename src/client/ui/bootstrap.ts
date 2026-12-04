import { noVariants } from "../core/bank.ts";
import { localDay } from "../core/dates.ts";
import { shouldOpenFirstRunTour } from "../core/view-state.ts";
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
import type { NoticeUi } from "./notice.ts";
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
  readonly notice: Pick<
    NoticeUi,
    "showReloadRequired" | "clearReloadRequired" | "showVariantsNotice" | "clearVariantsNotice"
  >;
  readonly tour: Pick<TourUi, "open" | "wasOpened">;
  readonly renderLoop: Pick<RenderLoop, "render" | "refreshProgressDisplay">;
  readonly reloadPage: () => void;
}

interface BootstrapState {
  readonly deps: BootstrapDeps;
  loadToken: number;
}

export function reloadPage(): void {
  window.location.reload();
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

function showLoadFailure(dom: Dom): void {
  dom["empty-view"].hidden = false;
  dom["empty-title"].textContent = "Question bank could not load";
  dom["empty-message"].textContent = "Check your connection and reload to continue studying.";
}

function reportVariantsNotice(deps: BootstrapDeps, problem: string | null): void {
  if (problem) {
    console.warn(`Scenario samples are off: ${problem}`);
    deps.notice.showVariantsNotice(
      "Practice question variations could not be loaded. Studying with original questions."
    );
  } else {
    deps.notice.clearVariantsNotice();
  }
}

async function finishInitialSync(state: BootstrapState, token: number, configuredBank: unknown): Promise<boolean> {
  const { deps } = state;
  if (!deps.devices.isResumePending()) {
    deps.sync.queue();
    return true;
  }
  deps.dom["empty-view"].hidden = false;
  deps.dom["empty-title"].textContent = "Opening your study progress";
  deps.dom["empty-message"].textContent = "";
  await deps.sync.run();
  if (token !== state.loadToken || deps.store.bank() !== configuredBank) return false;
  deps.devices.finishResume();
  return true;
}

async function initializeBank(state: BootstrapState, token: number): Promise<void> {
  const { deps } = state;
  const bankBefore = deps.store.bank();
  const initial = await deps.loader.loadInitial();
  if (token !== state.loadToken || deps.store.bank() !== bankBefore) return;
  reportVariantsNotice(deps, initial.variantsProblem);
  const status = bankProblemText(initial.problem);
  if (status && !initial.bank.questions.length) {
    showLoadFailure(deps.dom);
    return;
  }
  deps.store.configure(initial, deps.devices.hasInvalidResumeLink() ? "settings" : undefined);
  if (status) deps.dom["bank-status"].textContent += ` ${status}`;
  if (!(await finishInitialSync(state, token, deps.store.bank()))) return;
  deps.renderLoop.render();
  deps.devices.showCopyResumeButton();
  if (
    shouldOpenFirstRunTour({
      hasQuestions: initial.bank.questions.length > 0,
      tourWasOpened: deps.tour.wasOpened(),
      tourSeen: deps.preferences.get("tourSeen"),
      hasInvalidResumeLink: deps.devices.hasInvalidResumeLink()
    })
  ) {
    deps.tour.open();
  }
}

function runInitializeBank(state: BootstrapState): void {
  const token = ++state.loadToken;
  void initializeBank(state, token).catch((error: unknown) => {
    console.error("Failed to initialize question bank.", error);
  });
}

function switchBankFromOtherTab(state: BootstrapState, text: string | null): void {
  const { deps } = state;
  if (!text && !deps.loader.servedDefault()) {
    runInitializeBank(state);
    return;
  }
  state.loadToken += 1;
  const imported = text ? deps.loader.decodeCustomBank(text) : null;
  if (imported && !imported.ok) {
    deps.store.markStale();
    const message = `Question bank changed in another tab and could not be loaded (${imported.error.message || "invalid JSON"}). Reload this page to continue.`;
    deps.dom["bank-status"].textContent = message;
    deps.notice.showReloadRequired(message);
    return;
  }
  deps.notice.clearReloadRequired();
  if (imported) deps.notice.clearVariantsNotice();
  deps.store.configure(
    imported ? { bank: imported.value, custom: true, variants: noVariants } : deps.loader.defaults()
  );
  deps.renderLoop.render();
  deps.sync.queue();
}

function handleClearedStorage(state: BootstrapState): void {
  const { deps } = state;
  deps.preferences.resetFromStorage();
  deps.layout.applyPreferences();
  deps.store.reconcile();
  switchBankFromOtherTab(state, null);
}

function handleProgressStorageEvent(deps: BootstrapDeps): void {
  const outcome = deps.store.reconcile();
  if (outcome === "reconfigured") deps.renderLoop.render();
  else if (outcome !== "same") deps.renderLoop.refreshProgressDisplay();
}

function handleStorageEvent(state: BootstrapState, event: StorageEvent): void {
  const { deps } = state;
  const bank = deps.store.bank();
  const profile = bank ? deps.keys.profile(deps.device.key(), bank.bank.id) : null;
  const change = classifyStorageChange(deps.keys, event.key, profile);
  switch (change.kind) {
    case "cleared":
      handleClearedStorage(state);
      return;
    case "preference":
      deps.preferences.receive(change.name, event.newValue);
      deps.layout.applyExternalPreference(change.name);
      return;
    case "device":
      if (deps.device.isOtherKey(event.newValue)) deps.reloadPage();
      return;
    case "custom-bank":
      switchBankFromOtherTab(state, event.newValue);
      return;
    case "progress":
      handleProgressStorageEvent(deps);
      return;
    case "other":
      return;
  }
}

function bindGlobalEvents(state: BootstrapState): void {
  const { deps } = state;
  const doc = deps.dom.quiz.ownerDocument;
  window.addEventListener("online", () => {
    deps.sync.queue();
  });
  window.addEventListener("hashchange", () => {
    if (new URLSearchParams(window.location.hash.slice(1)).has("pair")) deps.reloadPage();
  });
  window.addEventListener("focus", () => {
    refreshStudyView(deps);
  });
  doc.addEventListener("visibilitychange", () => {
    if (!doc.hidden) refreshStudyView(deps);
  });
  window.addEventListener("storage", event => {
    handleStorageEvent(state, event);
  });
}

export function startApp(deps: BootstrapDeps): void {
  const state: BootstrapState = { deps, loadToken: 0 };
  bindGlobalEvents(state);
  deps.layout.bindMediaEvents();
  deps.layout.adaptFilters();
  deps.layout.applyPreferences();
  deps.devices.connect();
  runInitializeBank(state);
}
