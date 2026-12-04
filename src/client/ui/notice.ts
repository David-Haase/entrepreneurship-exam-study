import type { RecoveryResult } from "../state/corrupt-recovery.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import { hasSyncedCopy, type SyncClient } from "../state/sync.ts";
import type { Dom } from "./dom.ts";

export interface NoticeDeps {
  readonly dom: Dom;
  readonly store: Pick<ProgressStore, "beginCorruptRecovery">;
  readonly sync: Pick<SyncClient, "fetchRemote">;
  readonly refreshStudy: () => void;
  readonly reloadPage: () => void;
}

export interface NoticeUi {
  showReloadRequired(message: string): void;
  clearReloadRequired(): void;
  showCorruptStorage(): void;
  clearCorruptStorage(): void;
  showVariantsNotice(message: string): void;
  clearVariantsNotice(): void;
  bindEvents(): void;
}

interface NoticeState {
  readonly deps: NoticeDeps;
  reloadMessage: string | null;
  corruptStorage: boolean;
  corruptDetail: string | null;
  busy: boolean;
}

const corruptMessage =
  "Saved progress in this browser could not be read and was left untouched. Use your synced copy or start fresh to continue saving locally.";
const reloadFallbackMessage = "Reload this page to continue with the current question bank.";
const storageBlockedMessage = "Your browser is blocking storage. Allow site storage and try again.";

function syncAlertBanner(state: NoticeState): void {
  const { dom } = state.deps;
  const banner = dom["app-notice"];
  if (state.reloadMessage !== null) {
    banner.hidden = false;
    banner.dataset["tone"] = "reload";
    dom["app-notice-message"].textContent = state.reloadMessage;
    dom["app-notice-detail"].hidden = true;
    dom["notice-reload"].hidden = false;
    dom["notice-use-synced"].hidden = true;
    dom["notice-start-fresh"].hidden = true;
    return;
  }
  if (state.corruptStorage) {
    banner.hidden = false;
    banner.dataset["tone"] = "error";
    dom["app-notice-message"].textContent = corruptMessage;
    dom["app-notice-detail"].hidden = state.corruptDetail === null;
    dom["app-notice-detail"].textContent = state.corruptDetail ?? "";
    dom["notice-reload"].hidden = true;
    dom["notice-use-synced"].hidden = false;
    dom["notice-start-fresh"].hidden = false;
    dom["notice-use-synced"].disabled = state.busy;
    dom["notice-start-fresh"].disabled = state.busy;
    return;
  }
  banner.hidden = true;
}

function showReloadRequired(state: NoticeState, message: string): void {
  state.reloadMessage = message;
  syncAlertBanner(state);
}

function applyRecoveryOutcome(state: NoticeState, result: RecoveryResult): void {
  state.busy = false;
  if (result === "stale") {
    showReloadRequired(state, reloadFallbackMessage);
    return;
  }
  state.corruptDetail = result === "storage-unavailable" ? storageBlockedMessage : null;
  syncAlertBanner(state);
  if (result === "recovered") state.deps.refreshStudy();
}

async function handleUseSyncedCopy(state: NoticeState): Promise<void> {
  if (state.busy) return;
  const recovery = state.deps.store.beginCorruptRecovery();
  if (!recovery) return;
  state.busy = true;
  state.corruptDetail = "Checking synced progress…";
  syncAlertBanner(state);
  const fetched = await state.deps.sync.fetchRemote(recovery.isCurrent);
  if (!recovery.isCurrent()) {
    applyRecoveryOutcome(state, "changed");
    return;
  }
  if (fetched.ok && hasSyncedCopy(fetched.value)) {
    applyRecoveryOutcome(state, await recovery.replace(fetched.value));
    return;
  }
  state.busy = false;
  state.corruptDetail = fetched.ok
    ? "No synced copy was found on the server. Choose Start fresh to clear unreadable local data."
    : "Could not load your synced copy right now. Your local data was left untouched.";
  syncAlertBanner(state);
}

async function handleStartFresh(state: NoticeState): Promise<void> {
  if (state.busy) return;
  const recovery = state.deps.store.beginCorruptRecovery();
  if (!recovery) return;
  state.busy = true;
  syncAlertBanner(state);
  applyRecoveryOutcome(state, await recovery.replace(null));
}

export function createNoticeUi(deps: NoticeDeps): NoticeUi {
  const state: NoticeState = {
    deps,
    reloadMessage: null,
    corruptStorage: false,
    corruptDetail: null,
    busy: false
  };
  return {
    showReloadRequired: message => {
      showReloadRequired(state, message);
    },
    clearReloadRequired: () => {
      state.reloadMessage = null;
      syncAlertBanner(state);
    },
    showCorruptStorage: () => {
      state.corruptStorage = true;
      state.corruptDetail = null;
      syncAlertBanner(state);
    },
    clearCorruptStorage: () => {
      state.corruptStorage = false;
      state.corruptDetail = null;
      syncAlertBanner(state);
    },
    showVariantsNotice: message => {
      deps.dom["variants-notice-message"].textContent = message;
      deps.dom["variants-notice"].hidden = false;
    },
    clearVariantsNotice: () => {
      deps.dom["variants-notice"].hidden = true;
    },
    bindEvents: () => {
      deps.dom["notice-reload"].addEventListener("click", () => {
        deps.reloadPage();
      });
      deps.dom["notice-use-synced"].addEventListener("click", () => {
        void handleUseSyncedCopy(state);
      });
      deps.dom["notice-start-fresh"].addEventListener("click", () => {
        void handleStartFresh(state);
      });
      deps.dom["dismiss-variants-notice"].addEventListener("click", () => {
        deps.dom["variants-notice"].hidden = true;
      });
    }
  };
}
