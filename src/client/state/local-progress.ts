import { decodeJson, emptyDict, formatDecodeError, ok, parseJson, type Result } from "../../shared/decode.ts";
import { decodeSavedExams, type ExamAttempt } from "../../shared/exams.ts";
import type { BankIndex } from "../core/bank.ts";
import {
  decodeStoredProgress,
  mergeProgressData,
  storedProgressText,
  storedToIncoming,
  type IncomingProgress,
  type ProgressData,
  type StoredProgress
} from "../core/progress-data.ts";
import { decodeSamplingPreferences, defaultReviewSettings, defaultSamplingPreferences } from "../core/records.ts";
import type { SamplingPreferences, StudyState } from "../core/types.ts";
import { restoreTabView } from "../core/view-state.ts";
import type { BrowserStorage, KeyValueStore, StorageFailure } from "./ports.ts";
import type { ProfileKeys } from "./storage-keys.ts";

export type PersistState =
  | { readonly kind: "ok"; readonly text: string | null }
  | { readonly kind: "storage-unavailable" }
  | { readonly kind: "corrupt-storage"; readonly text: string; readonly message: string };

export type PersistStatus = PersistState["kind"];

export type StoredRead =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "corrupt"; readonly text: string; readonly message: string }
  | { readonly kind: "progress"; readonly text: string; readonly progress: StoredProgress };

export interface LoadReport {
  readonly revisionChanged: boolean;
  readonly preserved: number;
  readonly cleared: number;
}

export interface LoadedProgress {
  readonly study: StudyState;
  readonly sampling: SamplingPreferences;
  readonly exams: readonly ExamAttempt[];
  readonly persist: PersistState;
  readonly report: LoadReport;
}

export function emptyProgressData(): ProgressData {
  return {
    records: emptyDict(),
    reviewSettings: defaultReviewSettings,
    sampling: defaultSamplingPreferences(),
    exams: []
  };
}

export function applyProgressData(study: StudyState, data: ProgressData): void {
  study.records = data.records;
  study.reviewSettings = data.reviewSettings;
  study.sessions = {};
  study.drafts = emptyDict();
  study.pendingPeeks = emptyDict();
}

export function readProgress(area: KeyValueStore, key: string): StoredRead {
  const read = area.read(key);
  if (!read.ok) return { kind: "unreadable" };
  const text = read.value;
  if (text === null) return { kind: "absent" };
  const progress = decodeJson(text, decodeStoredProgress);
  return progress.ok
    ? { kind: "progress", text, progress: progress.value }
    : { kind: "corrupt", text, message: formatDecodeError(progress.error) };
}

function readJson(area: KeyValueStore, key: string): unknown {
  const read = area.read(key);
  const parsed = read.ok && read.value !== null ? parseJson(read.value) : null;
  return parsed?.ok ? parsed.value : null;
}

/** The settings kept next to the progress document: sampling preferences and completed exams. */
export function readSidecars(
  area: KeyValueStore,
  bank: BankIndex,
  keys: ProfileKeys
): Pick<IncomingProgress, "sampling" | "exams"> {
  return {
    sampling: bank.isCourseBank ? decodeSamplingPreferences(readJson(area, keys.samples)) : {},
    exams: decodeSavedExams(readJson(area, keys.exams)) ?? []
  };
}

export function writeSidecars(
  area: KeyValueStore,
  bank: BankIndex,
  keys: ProfileKeys,
  data: Pick<ProgressData, "sampling" | "exams">
): Result<null, StorageFailure> {
  if (bank.isCourseBank) area.write(keys.samples, JSON.stringify(data.sampling));
  return data.exams.length > 0 ? area.write(keys.exams, JSON.stringify(data.exams)) : ok(null);
}

export function writeRecoveredProgress(
  storage: BrowserStorage,
  keys: ProfileKeys,
  bank: BankIndex,
  data: ProgressData
): Result<string, StorageFailure> {
  const serialized = storedProgressText(data, bank);
  const wrote = storage.local.write(keys.progress, serialized);
  if (!wrote.ok) return wrote;
  writeSidecars(storage.local, bank, keys, data);
  return ok(serialized);
}

export function clearProfileProgress(storage: BrowserStorage, keys: ProfileKeys): Result<null, StorageFailure> {
  const removed = storage.local.remove(keys.progress);
  if (!removed.ok) return removed;
  storage.local.remove(keys.samples);
  storage.local.remove(keys.exams);
  storage.local.remove(keys.activeExam);
  storage.session.remove(keys.progress);
  storage.session.remove(keys.pending);
  return ok(null);
}

function readTabView(area: KeyValueStore, bank: BankIndex, keys: ProfileKeys) {
  const read = area.read(keys.progress);
  const parsed = read.ok && read.value !== null ? parseJson(read.value) : null;
  return restoreTabView(parsed?.ok ? parsed.value : null, bank);
}

function loadReport(stored: StoredProgress | null, bank: BankIndex, preserved: number): LoadReport {
  const total = stored ? Object.keys(stored.records).length : 0;
  const revisionChanged = stored !== null && stored.bankRevision !== null && stored.bankRevision !== bank.revision;
  return { revisionChanged, preserved, cleared: total - preserved };
}

function persistStateOf(read: StoredRead): PersistState {
  switch (read.kind) {
    case "absent":
      return { kind: "ok", text: null };
    case "progress":
      return { kind: "ok", text: read.text };
    case "unreadable":
      return { kind: "storage-unavailable" };
    case "corrupt":
      return { kind: "corrupt-storage", text: read.text, message: read.message };
  }
}

export function loadProgress(storage: BrowserStorage, bank: BankIndex, keys: ProfileKeys): LoadedProgress {
  const read = readProgress(storage.local, keys.progress);
  const stored = read.kind === "progress" ? read.progress : null;
  const incoming = stored ? storedToIncoming(stored, bank) : { records: [], reviewSettings: null };
  const saved = mergeProgressData(emptyProgressData(), { ...incoming, ...readSidecars(storage.local, bank, keys) });
  // An answer waiting to save survives a bank update if its question signature still matches.
  const pending = readProgress(storage.session, keys.pending);
  const { records, reviewSettings, sampling, exams } =
    pending.kind === "progress"
      ? mergeProgressData(saved.data, storedToIncoming(pending.progress, bank)).data
      : saved.data;
  const study: StudyState = Object.seal({ ...readTabView(storage.session, bank, keys), records, reviewSettings });
  return {
    study,
    sampling,
    exams,
    persist: persistStateOf(read),
    report: loadReport(stored, bank, saved.matched)
  };
}

export function writeTabState(
  area: KeyValueStore,
  keys: ProfileKeys,
  view: string | null,
  pending: string | null
): void {
  if (pending === null) area.remove(keys.pending);
  else area.write(keys.pending, pending);
  if (view !== null) area.write(keys.progress, view);
}
