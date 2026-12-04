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
import type { Bank, Mode, ReviewSettings, SamplingPreference, SamplingPreferences, StudyState } from "../core/types.ts";
import { tabViewText } from "../core/view-state.ts";
import {
  applyProgressData,
  clearProfileProgress,
  emptyProgressData,
  loadProgress,
  readProgress,
  readSampling,
  writeRecoveredProgress,
  writeSampling,
  writeTabState,
  type LoadReport,
  type PersistState,
  type PersistStatus,
  type StoredRead
} from "./local-progress.ts";
import type { BrowserStorage, Clock } from "./ports.ts";
import { createSaveQueue, type SaveQueue } from "./save-queue.ts";
import type { ProfileKeys, StorageKeys } from "./storage-keys.ts";

export interface StoreHooks {
  bankConfigured(bank: BankIndex, report: LoadReport): void;
  staleTab(): void;
  storageSaved(saved: boolean): void;
  corruptStorage?(key: string, message: string): void;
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
export type RecoveryResult = "recovered" | "stale" | "storage-unavailable";

export interface ProgressStore {
  bank(): BankIndex | null;
  study(): StudyState | null;
  sampling(): SamplingPreferences;
  persistStatus(): PersistStatus;
  isStale(): boolean;
  configure(source: BankSource, initialMode?: Mode): void;
  save(): void;
  reconcile(): ReconcileResult;
  markStale(): void;
  mergeRemote(remote: RemoteProgress): MergeSummary;
  recoverFromSynced(remote: RemoteProgress): RecoveryResult;
  resetLocalProgress(): RecoveryResult;
  snapshot(): ProgressSnapshot;
  exportProgress(): ProgressFile | null;
  importProgress(value: unknown): ImportResult;
  saveReviewSettings(choice: Omit<ReviewSettings, "updatedAt">): ReviewSettingsResult;
  setSampling(name: keyof SamplingPreferences, enabled: boolean): SamplingResult;
}

interface Active {
  readonly bank: BankIndex;
  readonly keys: ProfileKeys;
  readonly study: StudyState;
  readonly queue: SaveQueue;
  sampling: SamplingPreferences;
  persist: PersistState;
  stale: boolean;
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
  if (!alreadyReported) deps.hooks.corruptStorage?.(target.keys.progress, message);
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

function save({ deps, active: target }: Store): void {
  if (!target || target.stale) return;
  const text = storedProgressText(target.study, target.bank);
  const needsSave = !matchesStoredText(target.persist, text);
  const view = tabViewText(target.study, target.bank);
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
    stale: false
  };
  store.active = next;
  if (loaded.persist.kind === "corrupt-storage") deps.hooks.corruptStorage?.(keys.progress, loaded.persist.message);
  else deps.hooks.corruptStorageCleared?.();
  deps.hooks.bankConfigured(bank, loaded.report);
}

function followRevision(store: Store, target: Active, revision: string): "reconfigured" | "stale" {
  const custom = store.deps.storedCustomBank();
  if (custom && custom.id === target.bank.bank.id && bankIdentity(custom) === revision) {
    configure(store, { bank: custom, custom: true, variants: noVariants });
    return "reconfigured";
  }
  target.stale = true;
  store.deps.hooks.staleTab();
  return "stale";
}

function mergeStored(store: Store, target: Active, stored: StoredProgress | null): ReconcileResult {
  if (stored?.bankRevision && stored.bankRevision !== target.bank.revision)
    return followRevision(store, target, stored.bankRevision);
  target.stale = false;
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
  const samplingChanged = mergeLocalSampling(store, target);
  const read = readProgress(store.deps.storage.local, target.keys.progress);
  const outcome = reconcileProgressRead(store, target, read);
  if (outcome === "reconfigured" || outcome === "stale") return outcome;
  return outcome === "merged" || samplingChanged ? "merged" : "same";
}

function mergeRemote(store: Store, remote: RemoteProgress): MergeSummary {
  const target = store.active;
  if (!target) return unchanged;
  const result = commit(target, snapshotToIncoming(remote, target.bank));
  if (result.samplingChanged) storeSampling(store, target);
  return summary(result);
}

function recoverProgress(store: Store, remote: RemoteProgress | null): RecoveryResult {
  const target = store.active;
  if (!target || target.stale) return "stale";
  const data = remote
    ? mergeProgressData(emptyProgressData(), snapshotToIncoming(remote, target.bank)).data
    : emptyProgressData();
  const persisted = remote
    ? writeRecoveredProgress(store.deps.storage, target.keys, target.bank, data)
    : clearProfileProgress(store.deps.storage, target.keys);
  if (!persisted.ok) return "storage-unavailable";
  applyProgressData(target.study, data);
  target.sampling = data.sampling;
  target.persist = { kind: "ok", text: persisted.value };
  if (persisted.value !== null) {
    writeTabState(store.deps.storage.session, target.keys, tabViewText(target.study, target.bank), null);
  }
  store.deps.hooks.corruptStorageCleared?.();
  return "recovered";
}

function snapshot({ active }: Store): ProgressSnapshot {
  if (!active) return { records: {} };
  const { study, sampling, bank } = active;
  return progressSnapshot({ records: study.records, reviewSettings: study.reviewSettings, sampling }, bank);
}

function current(store: Store): Active | null {
  reconcile(store);
  return store.active;
}

function importProgress(store: Store, value: unknown): ImportResult {
  const bankId = store.active?.bank.bank.id;
  const file = bankId === undefined ? null : decodeProgressFile(value, bankId);
  if (!file?.ok) return { kind: "wrong-file" };
  const target = current(store);
  if (!target || target.stale || target.bank.bank.id !== file.value.bank) return { kind: "stale" };
  return { kind: "merged", ...mergeRemote(store, file.value) };
}

function saveReviewSettings(store: Store, choice: Omit<ReviewSettings, "updatedAt">): ReviewSettingsResult {
  const target = current(store);
  if (!target || target.stale) return "stale";
  const updatedAt = nextStamp(store.deps.clock.now(), target.study.reviewSettings.updatedAt);
  const settings = decodeSavedReviewSettings({ ...choice, updatedAt });
  if (!settings) return "invalid";
  target.study.reviewSettings = settings;
  return "saved";
}

function setSampling(store: Store, name: keyof SamplingPreferences, enabled: boolean): SamplingResult {
  const target = current(store);
  if (!target?.bank.variants.size) return "unavailable";
  if (target.stale) return "stale";
  const updatedAt = nextStamp(store.deps.clock.now(), target.sampling[name].updatedAt);
  const preference: SamplingPreference = { enabled, updatedAt };
  const incoming = name === "sampling" ? { sampling: preference } : { examSamples: preference };
  target.sampling = mergeSamplingPreferences(target.sampling, incoming).value;
  storeSampling(store, target);
  return "saved";
}

export function createProgressStore(deps: ProgressStoreDeps): ProgressStore {
  const store: Store = { deps, active: null };
  return {
    bank: () => store.active?.bank ?? null,
    study: () => store.active?.study ?? null,
    sampling: () => store.active?.sampling ?? defaultSamplingPreferences(),
    persistStatus: () => store.active?.persist.kind ?? "ok",
    isStale: () => store.active?.stale ?? false,
    configure: (source, initialMode) => {
      configure(store, source, initialMode);
    },
    save: () => {
      save(store);
    },
    reconcile: () => reconcile(store),
    markStale() {
      if (store.active) store.active.stale = true;
    },
    mergeRemote: remote => mergeRemote(store, remote),
    recoverFromSynced: remote => recoverProgress(store, remote),
    resetLocalProgress: () => recoverProgress(store, null),
    snapshot: () => snapshot(store),
    exportProgress() {
      const target = current(store);
      if (!target) return null;
      const snap = snapshot(store);
      return {
        schemaVersion: 1,
        bank: target.bank.bank.id,
        records: snap.records,
        ...(snap.reviewSettings !== undefined && { reviewSettings: snap.reviewSettings }),
        ...(snap.sampling !== undefined && { sampling: snap.sampling })
      };
    },
    importProgress: value => importProgress(store, value),
    saveReviewSettings: choice => saveReviewSettings(store, choice),
    setSampling: (name, enabled) => setSampling(store, name, enabled)
  };
}
