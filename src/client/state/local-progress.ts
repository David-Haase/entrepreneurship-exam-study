// Reading and writing one profile's progress in this browser: the shared document in localStorage, the tab view and
// the pending copy in sessionStorage, and the sampling choice.
import { emptyDict, formatDecodeError, parseJson } from "../../shared/decode.ts";
import type { BankIndex } from "../core/bank.ts";
import {
  decodeStoredProgress,
  mergeProgressData,
  storedToIncoming,
  type ProgressData,
  type StoredProgress
} from "../core/progress-data.ts";
import { decodeSamplingPreferences, defaultReviewSettings, defaultSamplingPreferences } from "../core/records.ts";
import type { SamplingPreferences, StudyState } from "../core/types.ts";
import { restoreTabView } from "../core/view-state.ts";
import type { BrowserStorage, KeyValueStore } from "./ports.ts";
import type { ProfileKeys } from "./storage-keys.ts";

/** Whether saving to localStorage works: `corrupt-storage` refuses to write over a document it cannot read. */
export type PersistStatus = "ok" | "storage-unavailable" | "corrupt-storage";

/** What one key holds. `text` is kept because tabs detect each other's writes by comparing it. */
export type StoredRead =
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "corrupt"; readonly text: string; readonly message: string }
  | { readonly kind: "progress"; readonly text: string; readonly progress: StoredProgress };

export interface LoadReport {
  /** The stored document came from another revision of this bank. */
  readonly revisionChanged: boolean;
  /** Records kept because their question did not change. */
  readonly preserved: number;
  /** Records dropped because their question changed or left the bank. */
  readonly cleared: number;
}

export interface LoadedProgress {
  readonly study: StudyState;
  readonly sampling: SamplingPreferences;
  /** The text last read or written; undefined when nothing trustworthy was read, so the next read counts as new. */
  readonly lastStored: string | null | undefined;
  readonly status: PersistStatus;
  readonly corrupt: { readonly text: string; readonly message: string } | null;
  readonly report: LoadReport;
}

export function readProgress(area: KeyValueStore, key: string): StoredRead {
  const read = area.read(key);
  if (!read.ok) return { kind: "unreadable" };
  const text = read.value;
  if (text === null) return { kind: "absent" };
  const parsed = parseJson(text);
  const progress = parsed.ok ? decodeStoredProgress(parsed.value) : parsed;
  return progress.ok
    ? { kind: "progress", text, progress: progress.value }
    : { kind: "corrupt", text, message: formatDecodeError(progress.error) };
}

export const storedText = (read: StoredRead): string | null | undefined =>
  read.kind === "absent" ? null : read.kind === "unreadable" ? undefined : read.text;

/** The sampling choice stored for the course's bank; other banks have none. */
export function readSampling(area: KeyValueStore, bank: BankIndex, keys: ProfileKeys): Partial<SamplingPreferences> {
  if (!bank.isCourseBank) return {};
  const read = area.read(keys.samples);
  const parsed = read.ok && read.value !== null ? parseJson(read.value) : null;
  return parsed?.ok ? decodeSamplingPreferences(parsed.value) : {};
}

export function writeSampling(area: KeyValueStore, bank: BankIndex, keys: ProfileKeys, sampling: SamplingPreferences) {
  // If storage refuses, the choice still syncs from this tab.
  if (bank.isCourseBank) area.write(keys.samples, JSON.stringify(sampling));
}

function readPending(area: KeyValueStore, bank: BankIndex, keys: ProfileKeys): StoredProgress | null {
  const read = readProgress(area, keys.pending);
  return read.kind === "progress" && read.progress.bankRevision === bank.revision ? read.progress : null;
}

function readTabView(area: KeyValueStore, bank: BankIndex, keys: ProfileKeys) {
  const read = area.read(keys.progress);
  const parsed = read.ok && read.value !== null ? parseJson(read.value) : null;
  // A view that cannot be read starts this tab fresh; it holds no progress.
  return restoreTabView(parsed?.ok ? parsed.value : null, bank);
}

function loadReport(stored: StoredProgress | null, bank: BankIndex, preserved: number): LoadReport {
  const total = stored ? Object.keys(stored.records).length : 0;
  const revisionChanged = stored !== null && stored.bankRevision !== null && stored.bankRevision !== bank.revision;
  return { revisionChanged, preserved, cleared: total - preserved };
}

const statusOf = (read: StoredRead): PersistStatus =>
  read.kind === "unreadable" ? "storage-unavailable" : read.kind === "corrupt" ? "corrupt-storage" : "ok";

/** Loads the profile's progress for this bank, then the progress a reload interrupted before it was saved. */
export function loadProgress(storage: BrowserStorage, bank: BankIndex, keys: ProfileKeys): LoadedProgress {
  const read = readProgress(storage.local, keys.progress);
  const stored = read.kind === "progress" ? read.progress : null;
  const empty: ProgressData = {
    records: emptyDict(),
    reviewSettings: defaultReviewSettings,
    sampling: defaultSamplingPreferences()
  };
  const incoming = stored ? storedToIncoming(stored, bank) : { records: [], reviewSettings: null };
  const saved = mergeProgressData(empty, { ...incoming, sampling: readSampling(storage.local, bank, keys) });
  const pending = readPending(storage.session, bank, keys);
  const { records, reviewSettings, sampling } = pending
    ? mergeProgressData(saved.data, storedToIncoming(pending, bank)).data
    : saved.data;
  const study: StudyState = Object.seal({ ...readTabView(storage.session, bank, keys), records, reviewSettings });
  return {
    study,
    sampling,
    lastStored: read.kind === "corrupt" ? undefined : storedText(read),
    status: statusOf(read),
    corrupt: read.kind === "corrupt" ? { text: read.text, message: read.message } : null,
    report: loadReport(stored, bank, saved.matched)
  };
}

/**
 * Writes the tab view and, while a save is outstanding, a pending copy of the progress, so a reload during the save
 * keeps the change. Both are best effort: the progress itself goes to localStorage separately.
 */
export function writeTabState(area: KeyValueStore, keys: ProfileKeys, view: string, pending: string | null): void {
  if (pending === null) area.remove(keys.pending);
  else area.write(keys.pending, pending);
  area.write(keys.progress, view);
}
