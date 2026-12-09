import { isCount } from "../../shared/decode.ts";
import type { ExamAttempt } from "../../shared/exams.ts";
import type { SamplingToggle } from "../../shared/progress.ts";
import { createBankIndex, noVariants, type BankIndex, type BankSource, type CourseBank } from "../core/bank.ts";
import { maximumSampleCount } from "../core/card.ts";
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
import { decodeSavedReviewSettings, defaultSamplingPreferences, nextStamp } from "../core/records.ts";
import type { Bank, DeepReadonly, Mode, ReviewSettings, SamplingPreferences, StudyState } from "../core/types.ts";
import { tabViewText } from "../core/view-state.ts";
import { beginCorruptRecovery, type CorruptRecovery, type RecoveryTarget } from "./corrupt-recovery.ts";
import {
  loadProgress,
  readProgress,
  readSidecars,
  writeSidecars,
  writeTabState,
  type LoadReport,
  type PersistState,
  type PersistStatus,
  type StoredRead
} from "./local-progress.ts";
import type { BrowserStorage, Clock } from "./ports.ts";
import type { Preferences } from "./preferences.ts";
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
  readonly preferences: Pick<Preferences, "merge" | "reconcile" | "snapshot">;
  readonly clock: Pick<Clock, "now">;
  storedCustomBank(): Bank | null;
  readonly report: (error: unknown) => void;
  readonly hooks: StoreHooks;
}

export type ReconcileResult = "same" | "merged" | "reconfigured" | "stale";

export type MergeSummary = Pick<MergeResult, "changed" | "matched" | "settingsChanged" | "examsAdded">;

export type ImportResult =
  { readonly kind: "wrong-file" } | { readonly kind: "stale" } | ({ readonly kind: "merged" } & MergeSummary);

export type ReviewSettingsResult = "saved" | "stale" | "invalid";
export type SamplingResult = "saved" | "stale" | "unavailable" | "invalid";
type SamplingChoice = [name: SamplingToggle, enabled: boolean] | [name: "startSample", sample: number];

export interface ProgressStore {
  bank(): BankIndex | null;
  study(): DeepReadonly<StudyState> | null;
  sampling(): SamplingPreferences;
  exams(): readonly ExamAttempt[];
  activeExamKey(): string | null;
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
  setSampling(...choice: SamplingChoice): SamplingResult;
  /** Saves a completed exam and returns whether this browser stored it. */
  recordExam(attempt: ExamAttempt): boolean;
}

export interface StudySessionStore {
  edit<T>(update: (study: StudyState) => T): T | undefined;
  save(): void;
}

interface Active extends RecoveryTarget {
  readonly queue: SaveQueue;
}

const unchanged: MergeSummary = { changed: false, matched: 0, settingsChanged: false, examsAdded: 0 };

function commit(target: Active, incoming: IncomingProgress): MergeResult {
  const { study, sampling, exams } = target;
  const local = { records: study.records, reviewSettings: study.reviewSettings, sampling, exams };
  const result = mergeProgressData(local, incoming);
  study.records = result.data.records;
  study.reviewSettings = result.data.reviewSettings;
  target.sampling = result.data.sampling;
  target.exams = result.data.exams;
  return result;
}

interface Store {
  readonly deps: ProgressStoreDeps;
  active: Active | null;
}

function reportCorrupt({ deps }: Store, target: Active, text: string, message: string): void {
  const alreadyReported = target.persist.kind === "corrupt-storage" && target.persist.text === text;
  target.persist = { kind: "corrupt-storage", text, message };
  if (!alreadyReported) deps.hooks.corruptStorage?.(message);
}

function mergeLocalSidecars({ deps }: Store, target: Active): boolean {
  const stored = readSidecars(deps.storage.local, target.bank, target.keys);
  return commit(target, { records: [], reviewSettings: null, ...stored }).changed;
}

/** Writes the sidecars with `change` and what other tabs stored in the meantime. */
function storeSidecars(store: Store, target: Active, change?: Pick<IncomingProgress, "sampling" | "exams">): boolean {
  if (change) commit(target, { records: [], reviewSettings: null, ...change });
  mergeLocalSidecars(store, target);
  return writeSidecars(store.deps.storage.local, target.bank, target.keys, target).ok;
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
    exams: loaded.exams,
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
  const sidecarsChanged = mergeLocalSidecars(store, target);
  const read = readProgress(store.deps.storage.local, target.keys.progress);
  const outcome = reconcileProgressRead(store, target, read);
  if (outcome === "reconfigured" || outcome === "stale") return outcome;
  return outcome === "merged" || sidecarsChanged ? "merged" : "same";
}

function mergeRemote(store: Store, remote: RemoteProgress, preferences?: RemoteProgress["preferences"]): MergeSummary {
  const target = store.active;
  if (!target || target.stale === "bank-recovery") return unchanged;
  const { samplingChanged, examsAdded, changed, matched, settingsChanged } = commit(
    target,
    snapshotToIncoming(remote, target.bank)
  );
  if (samplingChanged || examsAdded > 0) storeSidecars(store, target);
  if (changed) save(store, "progress");
  const importedPreferences = preferences !== undefined && store.deps.preferences.merge(preferences);
  const settings = settingsChanged || samplingChanged || importedPreferences;
  return { changed: changed || settings, matched, examsAdded, settingsChanged: settings };
}

function snapshot({ active }: Store): ProgressSnapshot {
  if (!active) return { records: {} };
  const { study, sampling, exams, bank } = active;
  return progressSnapshot({ records: study.records, reviewSettings: study.reviewSettings, sampling, exams }, bank);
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
  return { kind: "merged", ...mergeRemote(store, file.value, file.value.preferences) };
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

function setSampling(store: Store, [name, value]: SamplingChoice): SamplingResult {
  const target = reconcileActive(store);
  if (!target?.bank.variants.size) return "unavailable";
  if (target.stale) return "stale";
  const updatedAt = nextStamp(store.deps.clock.now(), target.sampling[name]?.updatedAt);
  if (name === "startSample" && (!isCount(value) || value < 1 || value > maximumSampleCount(target.bank.variants))) {
    return "invalid";
  }
  const sampling =
    name === "startSample" ? { startSample: { number: value, updatedAt } } : { [name]: { enabled: value, updatedAt } };
  storeSidecars(store, target, { sampling, exams: [] });
  return "saved";
}

function recordExam(store: Store, attempt: ExamAttempt): boolean {
  const target = store.active;
  if (!target) return false;
  return storeSidecars(store, target, { sampling: {}, exams: [attempt] });
}

function createProgressOperations(store: Store): ProgressStore {
  const { deps } = store;
  return {
    bank: () => store.active?.bank ?? null,
    study: () => store.active?.study ?? null,
    sampling: () => store.active?.sampling ?? defaultSamplingPreferences(),
    exams: () => store.active?.exams ?? [],
    activeExamKey: () => store.active?.keys.activeExam ?? null,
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
      deps.preferences.reconcile();
      const preferences = deps.preferences.snapshot();
      return { schemaVersion: 1, bank: target.bank.bank.id, ...snapshot(store), ...(preferences && { preferences }) };
    },
    importProgress: value => importProgress(store, value),
    saveReviewSettings: choice => saveReviewSettings(store, choice),
    setSampling: (...choice) => setSampling(store, choice),
    recordExam: attempt => recordExam(store, attempt)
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
