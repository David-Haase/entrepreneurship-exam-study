import { parseJson, type Result } from "../../shared/decode.ts";
import { plural } from "../core/labels.ts";
import type { ViewAction } from "../core/view-actions.ts";
import type { DeviceKey } from "../state/device-key.ts";
import type { ProgressStore } from "../state/progress-store.ts";
import type { SyncClient, SyncStatus } from "../state/sync.ts";
import type { Dom } from "./dom.ts";
import { bindFileImport, copyText, downloadJson } from "./io.ts";

export interface DevicesDeps {
  readonly dom: Dom;
  readonly device: DeviceKey;
  readonly store: Pick<ProgressStore, "study" | "exportProgress" | "importProgress">;
  readonly sync: Pick<SyncClient, "queue">;
  readonly pageUrl: () => string;
  readonly render: () => void;
  readonly dispatchView: (action: ViewAction) => void;
}

export interface DevicesUi {
  connect(): void;
  isResumePending(): boolean;
  finishResume(): void;
  hasInvalidResumeLink(): boolean;
  renderSyncStatus(status: SyncStatus): void;
  showCopyResumeButton(): void;
  bindEvents(): void;
}

interface DevicesState {
  readonly deps: DevicesDeps;
  resumePending: boolean;
  invalidResumeLink: boolean;
}

const syncStatusText = {
  syncing: "Syncing…",
  synced: "Progress synced.",
  reload: "Saved on this device. Reload to sync with the updated question bank.",
  retry: "Saved on this device. Sync will retry when you return."
} as const;

function syncStatusMessage(status: SyncStatus): string {
  switch (status.kind) {
    case "syncing":
      return syncStatusText.syncing;
    case "synced":
      return syncStatusText.synced;
    case "reload-required":
      return status.request === "PUT" ? syncStatusText.reload : syncStatusText.retry;
    case "failed":
      return syncStatusText.retry;
  }
}

function renderSyncStatus(dom: Dom, status: SyncStatus): void {
  dom["sync-status"].textContent = syncStatusMessage(status);
}

function connect(state: DevicesState): void {
  const { dom, device, pageUrl } = state.deps;
  const connection = device.connect(pageUrl());
  if (connection.cleanUrl !== null) {
    window.history.replaceState(null, "", connection.cleanUrl);
    if (connection.link === "invalid") {
      state.invalidResumeLink = true;
      dom["progress-tools"].open = true;
      dom["progress-status"].textContent = "This resume link is incomplete.";
    }
  }
  dom["online-progress"].hidden = false;
  renderSyncStatus(dom, { kind: "syncing" });
  state.resumePending = connection.link === "valid";
}

function openDeviceSettings(deps: DevicesDeps): void {
  if (!deps.store.study()) return;
  deps.dispatchView({ type: "open-settings" });
  const panel = deps.dom["progress-tools"];
  panel.open = true;
  const summary = panel.querySelector("summary");
  if (summary instanceof HTMLElement) summary.focus();
}

async function copyResumeLink(deps: DevicesDeps, button: HTMLButtonElement): Promise<void> {
  if (!deps.device.key()) return;
  const url = deps.device.resumeUrl(deps.pageUrl());
  if (await copyText(url)) {
    button.textContent = "Resume link copied";
    deps.dom.announcement.textContent = "Resume link copied. Keep it private.";
    setTimeout(() => {
      button.textContent = "Copy resume link";
    }, 2000);
  } else {
    openDeviceSettings(deps);
    const input = deps.dom["pair-url"];
    input.value = url;
    deps.dom["pair-panel"].hidden = false;
    input.focus();
    input.select();
  }
  deps.sync.queue();
}

async function copyOldResumeLink(dom: Dom): Promise<void> {
  const link = dom["old-resume-link"];
  if (await copyText(link.value)) {
    dom["copy-old-resume"].textContent = "Current link copied";
  } else {
    link.focus();
    link.select();
  }
}

function handleProgressImport(deps: DevicesDeps, file: Result<string, string>): void {
  const { dom, store, sync, render } = deps;
  if (!store.study()) return;
  if (!file.ok) {
    dom["progress-status"].textContent = file.error;
    return;
  }
  const parsed = parseJson(file.value);
  if (!parsed.ok) {
    dom["progress-status"].textContent = "Choose a valid progress JSON file.";
    return;
  }
  const result = store.importProgress(parsed.value);
  switch (result.kind) {
    case "wrong-file":
      dom["progress-status"].textContent = "Choose a progress file for the current question bank.";
      return;
    case "stale":
      dom["progress-status"].textContent = "Reload this question bank and try again.";
      return;
    case "merged":
      if (result.changed) render();
      dom["progress-status"].textContent = result.matched
        ? `Merged progress for ${String(result.matched)} ${plural(result.matched, "question")}.`
        : result.settingsChanged
          ? "Review schedule imported."
          : "No question records in this file match the current bank.";
      sync.queue();
  }
}

function bindResetEvents(deps: DevicesDeps): void {
  const { dom, device, store, pageUrl } = deps;
  dom["open-reset"].addEventListener("click", () => {
    if (!device.key() || !store.study()) return;
    dom["old-resume-link"].value = device.resumeUrl(pageUrl());
    dom["copy-old-resume"].textContent = "Copy current link";
    dom["reset-status"].hidden = true;
    dom["reset-dialog"].showModal();
  });
  dom["copy-old-resume"].addEventListener("click", () => {
    void copyOldResumeLink(dom);
  });
  dom["confirm-reset"].addEventListener("click", () => {
    if (!device.key() || !store.study()) return;
    if (!device.replace()) {
      dom["reset-status"].textContent = "Your browser is blocking storage. Allow site storage and try again.";
      dom["reset-status"].hidden = false;
      return;
    }
    window.location.reload();
  });
}

function bindEvents(deps: DevicesDeps): void {
  const { dom, store } = deps;
  dom["progress-link"].addEventListener("click", () => {
    openDeviceSettings(deps);
  });
  for (const button of [dom["copy-resume"], dom["settings-copy-resume"]]) {
    button.addEventListener("click", () => {
      void copyResumeLink(deps, button);
    });
  }
  bindResetEvents(deps);
  dom["export-progress"].addEventListener("click", () => {
    if (!store.study()) return;
    const exported = store.exportProgress();
    if (!exported) return;
    downloadJson("study-progress.json", exported);
    dom["progress-status"].textContent = "Progress file downloaded.";
  });
  bindFileImport(dom["import-progress"], dom["progress-file"], result => {
    handleProgressImport(deps, result);
  });
}

export function createDevicesUi(deps: DevicesDeps): DevicesUi {
  const state: DevicesState = { deps, resumePending: false, invalidResumeLink: false };
  return {
    connect: () => {
      connect(state);
    },
    isResumePending: () => state.resumePending,
    finishResume: () => {
      state.resumePending = false;
    },
    hasInvalidResumeLink: () => state.invalidResumeLink,
    renderSyncStatus: status => {
      renderSyncStatus(deps.dom, status);
    },
    showCopyResumeButton: () => {
      deps.dom["copy-resume"].hidden = !deps.device.key();
    },
    bindEvents: () => {
      bindEvents(deps);
    }
  };
}
