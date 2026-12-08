import { noVariants } from "../core/bank.ts";
import { shouldOpenFirstRunTour } from "../core/view-state.ts";
import type { BankLoader, BankProblem, InitialBank } from "../state/bank-loader.ts";
import type { DeviceKey } from "../state/device-key.ts";
import { isStudyScopePreference, type Preferences } from "../state/preferences.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import { classifyStorageChange, type StorageChange, type StorageKeys } from "../state/storage-keys.ts";
import type { StudyController } from "../state/study-controller.ts";
import type { SyncClient } from "../state/sync.ts";
import type { DevicesUi } from "./devices.ts";
import type { Dom } from "./dom.ts";
import type { ExamScreenUi } from "./exam/screen.ts";
import type { LayoutUi } from "./layout.ts";
import type { NoticeUi } from "./notice.ts";
import type { TourUi } from "./tour.ts";

export interface BootstrapDeps {
  readonly dom: Dom;
  readonly keys: StorageKeys;
  readonly preferences: Preferences;
  readonly device: Pick<DeviceKey, "key" | "isOtherKey">;
  readonly loader: Pick<BankLoader, "loadInitial" | "servedDefault" | "decodeCustomBank" | "defaults">;
  readonly store: Pick<ProgressStore, "bank" | "configure" | "reconcile" | "requireBankRecovery" | "isStale">;
  readonly sync: SyncClient;
  readonly layout: Pick<LayoutUi, "applyExternalPreference" | "bindMediaEvents" | "adaptFilters" | "applyPreferences">;
  readonly devices: Pick<DevicesUi, "connect" | "showCopyResumeButton">;
  readonly notice: Pick<
    NoticeUi,
    "showReloadRequired" | "clearReloadRequired" | "showVariantsNotice" | "clearVariantsNotice"
  >;
  readonly tour: Pick<TourUi, "open" | "wasOpened">;
  readonly study: Pick<StudyController, "refreshStudy" | "refreshFromStorage">;
  readonly exam: Pick<ExamScreenUi, "refresh">;
  readonly reloadPage: () => void;
}

interface BootstrapState {
  readonly deps: BootstrapDeps;
  readonly invalidResumeLink: boolean;
  resumePending: boolean;
  ready: boolean;
  loadToken: number;
}

export function reloadPage(): void {
  window.location.reload();
}

function bankProblemText(problem: BankProblem | null): string {
  if (!problem) return "";
  switch (problem.kind) {
    case "saved-bank-invalid":
      return `The saved bank could not be loaded (${problem.message}). Download the original, then import a valid bank or restore the default to resume studying. Your progress is unchanged.`;
    case "saved-bank-unavailable":
      return `Browser storage could not be read (${problem.message}); using the default bank.`;
    case "served-bank-unavailable":
      return "Adjacent questions.json was unavailable; using the embedded default bank.";
    case "served-bank-failed":
      return `Adjacent questions.json could not be loaded (${problem.message || "network error"}); using the embedded default bank.`;
  }
}

function refreshOnTabReturn({ deps, resumePending }: BootstrapState): void {
  deps.study.refreshFromStorage("tab-return");
  deps.exam.refresh();
  if (!resumePending && !deps.store.isStale()) deps.sync.queue();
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

function showOpeningProgress(dom: Dom): void {
  dom["empty-view"].hidden = false;
  dom["empty-title"].textContent = "Opening your study progress";
  dom["empty-message"].textContent = "";
}

async function finishBankActivation(state: BootstrapState, token: number): Promise<void> {
  const { deps } = state;
  const bank = deps.store.bank();
  if (!bank) return;
  if (state.resumePending && !deps.store.isStale()) {
    showOpeningProgress(deps.dom);
    await deps.sync.run().catch((error: unknown) => {
      console.error("Failed to open synced study progress.", error);
    });
    if (token !== state.loadToken) return;
    // Reconciliation can reconfigure the store before the custom-bank storage event arrives.
    if (deps.store.bank() !== bank) return finishBankActivation(state, token);
  } else if (!deps.store.isStale()) {
    deps.sync.queue();
  }
  state.resumePending = false;
  deps.study.refreshStudy();
  deps.devices.showCopyResumeButton();
  if (state.ready) return;
  state.ready = true;
  if (
    !deps.store.isStale() &&
    shouldOpenFirstRunTour({
      hasQuestions: bank.questions.length > 0,
      tourWasOpened: deps.tour.wasOpened(),
      tourSeen: deps.preferences.get("tourSeen"),
      hasInvalidResumeLink: state.invalidResumeLink
    })
  ) {
    deps.tour.open();
  }
}

async function initializeBank(state: BootstrapState, token: number): Promise<void> {
  const { deps } = state;
  const bankBefore = deps.store.bank();
  const initial = await deps.loader.loadInitial();
  if (token !== state.loadToken || deps.store.bank() !== bankBefore) return;
  reportVariantsNotice(deps, initial.variantsProblem);
  if (!configureInitialBank(state, initial)) return;
  await finishBankActivation(state, token);
  if (token === state.loadToken && initial.problem?.kind === "saved-bank-invalid") {
    deps.dom["download-saved-bank"].focus();
  }
}

function configureInitialBank(state: BootstrapState, initial: InitialBank): boolean {
  const { deps } = state;
  const status = bankProblemText(initial.problem);
  if (initial.problem?.kind === "saved-bank-invalid") {
    // The unreadable upload may share the course ID. Do not write to that progress slot.
    deps.store.configure(initial, "settings");
    deps.store.requireBankRecovery();
    showBankRecovery(deps.dom, status);
  } else if (status && !initial.bank.questions.length) {
    state.resumePending = false;
    showLoadFailure(deps.dom);
    return false;
  } else {
    deps.store.configure(initial, state.invalidResumeLink ? "settings" : undefined);
    showBankRecovery(deps.dom, "");
    if (status) deps.dom["bank-status"].textContent += ` ${status}`;
  }
  return true;
}

function showBankRecovery(dom: Dom, message: string): void {
  dom["download-bank"].hidden = Boolean(message);
  dom["download-saved-bank"].hidden = !message;
  if (message) {
    dom["restore-bank"].disabled = false;
    dom["bank-status"].textContent = message;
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
  if (text === null && !deps.loader.servedDefault()) {
    runInitializeBank(state);
    return;
  }
  const imported = text === null ? null : deps.loader.decodeCustomBank(text);
  if (imported && !imported.ok) {
    deps.store.requireBankRecovery();
    runInitializeBank(state);
    return;
  }
  const token = ++state.loadToken;
  deps.notice.clearReloadRequired();
  if (imported) deps.notice.clearVariantsNotice();
  deps.store.configure(
    imported ? { bank: imported.value, custom: true, variants: noVariants } : deps.loader.defaults()
  );
  showBankRecovery(deps.dom, "");
  void finishBankActivation(state, token);
}

function handleClearedStorage(state: BootstrapState): void {
  const { deps } = state;
  deps.preferences.resetFromStorage();
  deps.layout.applyPreferences();
  deps.store.reconcile();
  switchBankFromOtherTab(state, null);
}

type ChangedPreference = Extract<StorageChange, { kind: "preference" }>["name"];

function receivePreference(deps: BootstrapDeps, name: ChangedPreference, value: string | null): void {
  deps.preferences.receive(name, value);
  if (isStudyScopePreference(name)) deps.study.refreshStudy();
  else deps.layout.applyExternalPreference(name);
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
      receivePreference(deps, change.name, event.newValue);
      return;
    case "device":
      if (deps.device.isOtherKey(event.newValue)) deps.reloadPage();
      return;
    case "custom-bank":
      switchBankFromOtherTab(state, event.newValue);
      return;
    case "progress":
      deps.study.refreshFromStorage("storage-event");
      return;
    case "active-exam":
      deps.exam.refresh();
      return;
    case "other":
      return;
  }
}

function bindGlobalEvents(state: BootstrapState): void {
  const { deps } = state;
  const doc = deps.dom.quiz.ownerDocument;
  window.addEventListener("online", () => {
    if (!state.resumePending) deps.sync.queue();
  });
  window.addEventListener("hashchange", () => {
    if (new URLSearchParams(window.location.hash.slice(1)).has("pair")) deps.reloadPage();
  });
  window.addEventListener("focus", () => {
    refreshOnTabReturn(state);
  });
  doc.addEventListener("visibilitychange", () => {
    if (!doc.hidden) refreshOnTabReturn(state);
  });
  window.addEventListener("storage", event => {
    handleStorageEvent(state, event);
  });
}

export function startApp(deps: BootstrapDeps): () => boolean {
  const link = deps.devices.connect();
  const state: BootstrapState = {
    deps,
    loadToken: 0,
    resumePending: link === "valid",
    invalidResumeLink: link === "invalid",
    ready: false
  };
  bindGlobalEvents(state);
  deps.layout.bindMediaEvents();
  deps.layout.adaptFilters();
  deps.layout.applyPreferences();
  runInitializeBank(state);
  return () => state.resumePending;
}
