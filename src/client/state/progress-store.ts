// The owner of the active bank and of this tab's study state. It loads them, saves them under the cross-tab lock,
// takes in other tabs' saves and remote progress through the single merge engine, and notifies the UI through hooks.
import type { Dict } from "../../shared/decode.ts";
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
  type SnapshotEntry,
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
  loadProgress,
  readProgress,
  readSampling,
  storedText,
  writeSampling,
  writeTabState,
  type LoadReport,
  type PersistStatus
} from "./local-progress.ts";
import type { BrowserStorage, Clock } from "./ports.ts";
import { createSaveQueue, type SaveQueue } from "./save-queue.ts";
import type { ProfileKeys, StorageKeys } from "./storage-keys.ts";

export interface StoreHooks {
  /** A bank was configured; `study()` is a new state and the bank's UI needs rebuilding. */
  bankConfigured(bank: BankIndex, report: LoadReport): void;
  /** Another tab saved progress of another bank revision: this tab must reload before it may save. */
  staleTab(): void;
  /** Whether localStorage is accepting writes (false when browser storage is blocked or full). */
  storageSaved(saved: boolean): void;
  /** Stored progress could not be decoded and was left untouched in localStorage. */
  corruptStorage?(key: string, message: string): void;
}

export interface ProgressStoreDeps {
  readonly storage: BrowserStorage;
  readonly keys: StorageKeys;
  readonly device: { key(): string };
  readonly course: CourseBank;
  readonly clock: Pick<Clock, "now">;
  /** The imported bank another tab may have switched to. */
  storedCustomBank(): Bank | null;
  /** Reports a save that failed with a programming error. */
  readonly report: (error: unknown) => void;
  readonly hooks: StoreHooks;
}

/** What `reconcile` found in storage: nothing new, merged progress, a bank switch, or another bank revision. */
export type ReconcileResult = "same" | "merged" | "reconfigured" | "stale";

export interface MergeSummary {
  readonly changed: boolean;
  readonly matched: number;
  readonly settingsChanged: boolean;
}

export type ImportResult =
  { readonly kind: "wrong-file" } | { readonly kind: "stale" } | ({ readonly kind: "merged" } & MergeSummary);

export type ActionResult = "saved" | "stale" | "invalid" | "unavailable";

export interface ProgressStore {
  bank(): BankIndex | null;
  /** The sealed study state of this tab, replaced only by `configure`. */
  study(): StudyState | null;
  sampling(): SamplingPreferences;
  persistStatus(): PersistStatus;
  /** Whether another tab moved to another bank revision; then nothing is saved or synced. */
  isStale(): boolean;
  configure(source: BankSource, initialMode?: Mode): void;
  save(): void;
  reconcile(): ReconcileResult;
  markStale(): void;
  mergeRemote(entries: Readonly<Dict<unknown>>): MergeSummary;
  snapshot(): Dict<SnapshotEntry>;
  exportProgress(): ProgressFile | null;
  importProgress(value: unknown): ImportResult;
  saveReviewSettings(choice: Omit<ReviewSettings, "updatedAt">): ActionResult;
  setSampling(name: keyof SamplingPreferences, enabled: boolean): ActionResult;
}

/** The state of one configured bank; `configure` replaces it whole. */
interface Active {
  readonly bank: BankIndex;
  readonly keys: ProfileKeys;
  readonly study: StudyState;
  readonly queue: SaveQueue;
  sampling: SamplingPreferences;
  lastStored: string | null | undefined;
  status: PersistStatus;
  reportedCorrupt: string | null;
  stale: boolean;
}

const unchanged: MergeSummary = { changed: false, matched: 0, settingsChanged: false };

/** Merges into the active state, updating its records and review settings in place. */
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

/** The mutable state of one store instance; the functions below take it explicitly. */
interface Store {
  readonly deps: ProgressStoreDeps;
  active: Active | null;
}

function reportCorrupt({ deps }: Store, target: Active, text: string, message: string): void {
  if (target.reportedCorrupt === text) return;
  target.reportedCorrupt = text;
  deps.hooks.corruptStorage?.(target.keys.progress, message);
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

/**
 * Writes the progress document; runs under the lock and re-reads first, so a save never overwrites another tab's
 * write or a document it cannot read. Returns the new status, or null when another revision owns the document.
 */
function writeLocked(store: Store, target: Active): PersistStatus | null {
  const { local, session } = store.deps.storage;
  const read = readProgress(local, target.keys.progress);
  if (read.kind === "unreadable") return "storage-unavailable";
  if (read.kind === "corrupt") {
    reportCorrupt(store, target, read.text, read.message);
    return "corrupt-storage";
  }
  const text = storedText(read);
  if (text !== target.lastStored && read.kind === "progress") {
    const revision = read.progress.bankRevision;
    if (revision !== null && revision !== target.bank.revision) return null;
    commit(target, storedToIncoming(read.progress, target.bank));
  }
  const serialized = storedProgressText(target.study, target.bank);
  if (text !== serialized && !local.write(target.keys.progress, serialized).ok) return "storage-unavailable";
  target.lastStored = serialized;
  target.reportedCorrupt = null;
  // The pending copy is redundant now; if it cannot be removed, the next load merges identical progress.
  session.remove(target.keys.pending);
  return "ok";
}

function saveLocked(store: Store, target: Active): void {
  if (target !== store.active || target.stale) return;
  const status = writeLocked(store, target);
  if (status === null) return;
  target.status = status;
  store.deps.hooks.storageSaved(status !== "storage-unavailable");
}

function save({ deps, active: target }: Store): void {
  if (!target || target.stale) return;
  const text = storedProgressText(target.study, target.bank);
  const needsSave = text !== target.lastStored;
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
    lastStored: loaded.lastStored,
    status: loaded.status,
    reportedCorrupt: null,
    stale: false
  };
  store.active = next;
  if (loaded.corrupt) reportCorrupt(store, next, loaded.corrupt.text, loaded.corrupt.message);
  deps.hooks.bankConfigured(bank, loaded.report);
}

/** Another tab saved another revision: follow it if it imported a bank this tab can load, else stop saving. */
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

function mergeStored(store: Store, target: Active, stored: StoredProgress | null): boolean | "reconfigured" | "stale" {
  if (stored?.bankRevision && stored.bankRevision !== target.bank.revision)
    return followRevision(store, target, stored.bankRevision);
  target.stale = false;
  if (target.status === "corrupt-storage") target.status = "ok";
  target.reportedCorrupt = null;
  return stored ? commit(target, storedToIncoming(stored, target.bank)).changed : false;
}

function reconcile(store: Store): ReconcileResult {
  const target = store.active;
  if (!target) return "same";
  const samplingChanged = mergeLocalSampling(store, target);
  const read = readProgress(store.deps.storage.local, target.keys.progress);
  let outcome: boolean | "reconfigured" | "stale" = false;
  if (read.kind === "corrupt") {
    target.status = "corrupt-storage";
    reportCorrupt(store, target, read.text, read.message);
  } else if (read.kind !== "unreadable" && storedText(read) !== target.lastStored) {
    target.lastStored = storedText(read);
    outcome = mergeStored(store, target, read.kind === "progress" ? read.progress : null);
  }
  if (typeof outcome === "string") return outcome;
  return outcome || samplingChanged ? "merged" : "same";
}

function mergeRemote(store: Store, entries: Readonly<Dict<unknown>>): MergeSummary {
  const target = store.active;
  if (!target) return unchanged;
  const result = commit(target, snapshotToIncoming(entries, target.bank));
  if (result.samplingChanged) storeSampling(store, target);
  return summary(result);
}

function snapshot({ active }: Store): Dict<SnapshotEntry> {
  if (!active) return {};
  const { study, sampling, bank } = active;
  return progressSnapshot({ records: study.records, reviewSettings: study.reviewSettings, sampling }, bank);
}

/** Takes in other tabs' saves first; the caller then acts unless the tab is stale. */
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
  return { kind: "merged", ...mergeRemote(store, file.value.records) };
}

function saveReviewSettings(store: Store, choice: Omit<ReviewSettings, "updatedAt">): ActionResult {
  const target = current(store);
  if (!target || target.stale) return "stale";
  const updatedAt = nextStamp(store.deps.clock.now(), target.study.reviewSettings.updatedAt);
  const settings = decodeSavedReviewSettings({ ...choice, updatedAt });
  if (!settings) return "invalid";
  target.study.reviewSettings = settings;
  return "saved";
}

function setSampling(store: Store, name: keyof SamplingPreferences, enabled: boolean): ActionResult {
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
    persistStatus: () => store.active?.status ?? "ok",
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
    mergeRemote: entries => mergeRemote(store, entries),
    snapshot: () => snapshot(store),
    exportProgress() {
      const target = current(store);
      return target && { schemaVersion: 1, bank: target.bank.bank.id, records: snapshot(store) };
    },
    importProgress: value => importProgress(store, value),
    saveReviewSettings: choice => saveReviewSettings(store, choice),
    setSampling: (name, enabled) => setSampling(store, name, enabled)
  };
}
