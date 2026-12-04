import { createBankIndex, noVariants, type BankIndex, type BankSource, type CourseBank } from "../core/bank.ts";
import { bankIdentity } from "../core/fingerprint.ts";
import {
  decodeProgressFile,
  mergeProgressData,
  progressSnapshot,
  snapshotToIncoming,
  storedProgressText,
  storedToIncoming,
  type IncomingProgress,
  type MergeResult,
  type ProgressFile,
  type ProgressSnapshot,
  type RemoteProgress,
  type StoredProgress
} from "../core/progress-data.ts";
import {
  decodeSavedReviewSettings,
  defaultSamplingPreferences,
  mergeSamplingPreferences,
  nextStamp
} from "../core/records.ts";
import type {
  Bank,
  DeepReadonly,
  Mode,
  ReviewSettings,
  SamplingPreference,
  SamplingPreferences,
  StudyState
} from "../core/types.ts";
import { tabViewText } from "../core/view-state.ts";
import { beginCorruptRecovery, type CorruptRecovery, type RecoveryTarget } from "./corrupt-recovery.ts";
import {
  loadProgress,
  readProgress,
  readSampling,
  writeSampling,
  writeTabState,
  type LoadReport,
  type PersistState,
  type PersistStatus,
  type StoredRead
} from "./local-progress.ts";
import type { BrowserStorage, Clock } from "./ports.ts";
import { createSaveQueue, type SaveQueue } from "./save-queue.ts";
import type { StorageKeys } from "./storage-keys.ts";

export interface StoreHooks {
  bankConfigured(bank: BankIndex, report: LoadReport): void;
  staleTab(): void;
  storageSaved(saved: boolean): void;
  corruptStorage?(message: string): void;
  corruptStorageCleared?(): void;
}

export interface ProgressStoreDeps {
  readonly storage: BrowserStorage;
  readonly keys: StorageKeys;
  readonly device: { key(): string };
  readonly course: CourseBank;
  readonly clock: Pick<Clock, "now">;
  storedCustomBank(): Bank | null;
  readonly report: (error: unknown) => void;
  readonly hooks: StoreHooks;
}

export type ReconcileResult = "same" | "merged" | "reconfigured" | "stale";

export interface MergeSummary {
  readonly changed: boolean;
  readonly matched: number;
  readonly settingsChanged: boolean;
}

export type ImportResult =
  { readonly kind: "wrong-file" } | { readonly kind: "stale" } | ({ readonly kind: "merged" } & MergeSummary);

export type ReviewSettingsResult = "saved" | "stale" | "invalid";
export type SamplingResult = "saved" | "stale" | "unavailable";

export interface ProgressStore {
  bank(): BankIndex | null;
  study(): DeepReadonly<StudyState> | null;
  sampling(): SamplingPreferences;
  persistStatus(): PersistStatus;
  isStale(): boolean;
  configure(source: BankSource, initialMode?: Mode): void;
  reconcile(): ReconcileResult;
  requireBankRecovery(): void;
  mergeRemote(remote: RemoteProgress): MergeSummary;
  beginCorruptRecovery(): CorruptRecovery | null;
  snapshot(): ProgressSnapshot;
  exportProgress(): ProgressFile | null;
  importProgress(value: unknown): ImportResult;
  saveReviewSettings(choice: Omit<ReviewSettings, "updatedAt">): ReviewSettingsResult;
  setSampling(name: keyof SamplingPreferences, enabled: boolean): SamplingResult;
}

export interface StudySessionStore {
  edit<T>(update: (study: StudyState) => T): T | undefined;
  save(): void;
}

interface Active extends RecoveryTarget {
  readonly queue: SaveQueue;
}

const unchanged: MergeSummary = { changed: false, matched: 0, settingsChanged: false };

function commit(target: Active, incoming: IncomingProgress): MergeResult {
  const { study } = target;
  const local = { records: study.records, reviewSettings: study.reviewSettings, sampling: target.sampling };
  const result = mergeProgressData(local, incoming);
  study.records = result.data.records;
  study.reviewSettings = result.data.reviewSettings;
  target.sampling = result.data.sampling;
  return result;
}

const summary = ({ changed, matched, settingsChanged }: MergeResult): MergeSummary => ({
  changed,
  matched,
  settingsChanged
});

interface Store {
  readonly deps: ProgressStoreDeps;
  active: Active | null;
}

function reportCorrupt({ deps }: Store, target: Active, text: string, message: string): void {
  const alreadyReported = target.persist.kind === "corrupt-storage" && target.persist.text === text;
  target.persist = { kind: "corrupt-storage", text, message };
  if (!alreadyReported) deps.hooks.corruptStorage?.(message);
}

function mergeLocalSampling({ deps }: Store, target: Active): boolean {
  const stored = readSampling(deps.storage.local, target.bank, target.keys);
  const merged = mergeSamplingPreferences(target.sampling, stored);
  target.sampling = merged.value;
  return merged.changed;
}

function storeSampling(store: Store, target: Active): void {
  mergeLocalSampling(store, target);
  writeSampling(store.deps.storage.local, target.bank, target.keys, target.sampling);
}

function matchesStoredText(persist: PersistState, text: string | null): boolean {
  return persist.kind === "ok" && persist.text === text;
}

function writeLocked(store: Store, target: Active): PersistStatus | null {
  const { local, session } = store.deps.storage;
  const read = readProgress(local, target.keys.progress);
  if (read.kind === "unreadable") {
    target.persist = { kind: "storage-unavailable" };
    return "storage-unavailable";
  }
  if (read.kind === "corrupt") {
    reportCorrupt(store, target, read.text, read.message);
    return "corrupt-storage";
  }
  const text = read.kind === "absent" ? null : read.text;
  if (!matchesStoredText(target.persist, text) && read.kind === "progress") {
    const revision = read.progress.bankRevision;
    if (revision !== null && revision !== target.bank.revision) return null;
    commit(target, storedToIncoming(read.progress, target.bank));
  }
  const serialized = storedProgressText(target.study, target.bank);
  if (text !== serialized && !local.write(target.keys.progress, serialized).ok) {
    target.persist = { kind: "storage-unavailable" };
    return "storage-unavailable";
  }
  target.persist = { kind: "ok", text: serialized };
  session.remove(target.keys.pending);
  return "ok";
}

function saveLocked(store: Store, target: Active): void {
  if (target !== store.active || target.stale) return;
  const status = writeLocked(store, target);
  if (status === null) return;
  store.deps.hooks.storageSaved(status !== "storage-unavailable");
}

function save({ deps, active: target }: Store, scope: "progress" | "study"): void {
  if (!target || target.stale) return;
  const text = storedProgressText(target.study, target.bank);
  const needsSave = !matchesStoredText(target.persist, text);
  const view = scope === "study" ? tabViewText(target.study, target.bank) : null;
  writeTabState(deps.storage.session, target.keys, view, needsSave ? text : null);
  if (needsSave) target.queue.request();
}

function configure(store: Store, source: BankSource, initialMode?: Mode): void {
  const { deps } = store;
  const bank = createBankIndex(source, deps.course);
  const keys = deps.keys.profile(deps.device.key(), bank.bank.id);
  const loaded = loadProgress(deps.storage, bank, keys);
  if (initialMode) loaded.study.mode = initialMode;
  const next: Active = {
    bank,
    keys,
    study: loaded.study,
    queue: createSaveQueue(
      deps.storage.exclusive,
      keys.progress,
      () => {
        saveLocked(store, next);
      },
      deps.report
    ),
    sampling: loaded.sampling,
    persist: loaded.persist,
    stale: null
  };
  store.active = next;
  if (loaded.persist.kind === "corrupt-storage") deps.hooks.corruptStorage?.(loaded.persist.message);
  else deps.hooks.corruptStorageCleared?.();
  deps.hooks.bankConfigured(bank, loaded.report);
}

function followRevision(store: Store, target: Active, revision: string): "reconfigured" | "stale" {
  const custom = store.deps.storedCustomBank();
  if (custom && custom.id === target.bank.bank.id && bankIdentity(custom) === revision) {
    configure(store, { bank: custom, custom: true, variants: noVariants });
    return "reconfigured";
  }
  target.stale = "revision";
  store.deps.hooks.staleTab();
  return "stale";
}

function mergeStored(store: Store, target: Active, stored: StoredProgress | null): ReconcileResult {
  if (stored?.bankRevision && stored.bankRevision !== target.bank.revision)
    return followRevision(store, target, stored.bankRevision);
  target.stale = null;
  return stored && commit(target, storedToIncoming(stored, target.bank)).changed ? "merged" : "same";
}

function reconcileProgressRead(store: Store, target: Active, read: StoredRead): ReconcileResult {
  if (read.kind === "unreadable") return "same";
  if (read.kind === "corrupt") {
    reportCorrupt(store, target, read.text, read.message);
    return "same";
  }
  const text = read.kind === "absent" ? null : read.text;
  if (matchesStoredText(target.persist, text)) return "same";
  const wasCorrupt = target.persist.kind === "corrupt-storage";
  const outcome = mergeStored(store, target, read.kind === "progress" ? read.progress : null);
  if (outcome !== "reconfigured" && target.persist.kind !== "storage-unavailable") {
    target.persist = { kind: "ok", text };
    if (wasCorrupt) store.deps.hooks.corruptStorageCleared?.();
  }
  return outcome;
}

function reconcile(store: Store): ReconcileResult {
  const target = store.active;
  if (!target) return "same";
  if (target.stale === "bank-recovery") return "stale";
  const samplingChanged = mergeLocalSampling(store, target);
  const read = readProgress(store.deps.storage.local, target.keys.progress);
  const outcome = reconcileProgressRead(store, target, read);
  if (outcome === "reconfigured" || outcome === "stale") return outcome;
  return outcome === "merged" || samplingChanged ? "merged" : "same";
}

function mergeRemote(store: Store, remote: RemoteProgress): MergeSummary {
  const target = store.active;
  if (!target || target.stale === "bank-recovery") return unchanged;
  const result = commit(target, snapshotToIncoming(remote, target.bank));
  if (result.samplingChanged) storeSampling(store, target);
  if (result.changed) save(store, "progress");
  return summary(result);
}

function snapshot({ active }: Store): ProgressSnapshot {
  if (!active) return { records: {} };
  const { study, sampling, bank } = active;
  return progressSnapshot({ records: study.records, reviewSettings: study.reviewSettings, sampling }, bank);
}

function reconcileActive(store: Store): Active | null {
  reconcile(store);
  return store.active;
}

function importProgress(store: Store, value: unknown): ImportResult {
  const bankId = store.active?.bank.bank.id;
  const file = bankId === undefined ? null : decodeProgressFile(value, bankId);
  if (!file?.ok) return { kind: "wrong-file" };
  const target = reconcileActive(store);
  if (!target || target.stale || target.bank.bank.id !== file.value.bank) return { kind: "stale" };
  return { kind: "merged", ...mergeRemote(store, file.value) };
}

function saveReviewSettings(store: Store, choice: Omit<ReviewSettings, "updatedAt">): ReviewSettingsResult {
  const target = reconcileActive(store);
  if (!target || target.stale) return "stale";
  const updatedAt = nextStamp(store.deps.clock.now(), target.study.reviewSettings.updatedAt);
  const settings = decodeSavedReviewSettings({ ...choice, updatedAt });
  if (!settings) return "invalid";
  target.study.reviewSettings = settings;
  save(store, "progress");
  return "saved";
}

function setSampling(store: Store, name: keyof SamplingPreferences, enabled: boolean): SamplingResult {
  const target = reconcileActive(store);
  if (!target?.bank.variants.size) return "unavailable";
  if (target.stale) return "stale";
  const updatedAt = nextStamp(store.deps.clock.now(), target.sampling[name].updatedAt);
  const preference: SamplingPreference = { enabled, updatedAt };
  target.sampling = mergeSamplingPreferences(target.sampling, { [name]: preference }).value;
  storeSampling(store, target);
  return "saved";
}

function createProgressOperations(store: Store): ProgressStore {
  const { deps } = store;
  return {
    bank: () => store.active?.bank ?? null,
    study: () => store.active?.study ?? null,
    sampling: () => store.active?.sampling ?? defaultSamplingPreferences(),
    persistStatus: () => store.active?.persist.kind ?? "ok",
    isStale: () => Boolean(store.active?.stale),
    configure: (source, initialMode) => {
      configure(store, source, initialMode);
    },
    reconcile: () => reconcile(store),
    requireBankRecovery() {
      if (store.active) store.active.stale = "bank-recovery";
    },
    mergeRemote: remote => mergeRemote(store, remote),
    beginCorruptRecovery() {
      const target = store.active;
      if (!target || target.stale === "bank-recovery") return null;
      const key = deps.device.key();
      return beginCorruptRecovery(target, {
        storage: deps.storage,
        report: deps.report,
        isActive: () => store.active === target && deps.device.key() === key,
        reconcile: read => (reconcileProgressRead(store, target, read) === "stale" ? "stale" : "changed"),
        recovered: () => deps.hooks.corruptStorageCleared?.()
      });
    },
    snapshot: () => snapshot(store),
    exportProgress() {
      const target = reconcileActive(store);
      if (!target || target.stale === "bank-recovery") return null;
      return { schemaVersion: 1, bank: target.bank.bank.id, ...snapshot(store) };
    },
    importProgress: value => importProgress(store, value),
    saveReviewSettings: choice => saveReviewSettings(store, choice),
    setSampling: (name, enabled) => setSampling(store, name, enabled)
  };
}

export function createProgressStore(deps: ProgressStoreDeps): {
  readonly store: ProgressStore;
  readonly studySession: StudySessionStore;
} {
  const state: Store = { deps, active: null };
  return {
    store: createProgressOperations(state),
    studySession: {
      edit: update => (state.active ? update(state.active.study) : undefined),
      save: () => {
        save(state, "study");
      }
    }
  };
}
