import { err, ok, type Dict, type Result } from "../../shared/decode.ts";
import {
  currentBank,
  currentProgressVersion,
  decodeProgressDocument,
  hasProgressSettings,
  maxProgressBodyBytes,
  progressApiPath,
  progressSettingsOf,
  type ProgressDocument,
  type ProgressDocumentBody,
  type ProgressSettings
} from "../../shared/progress.ts";
import type { BankIndex } from "../core/bank.ts";
import { stableStringify } from "../core/fingerprint.ts";
import type { Http, HttpResponse } from "./ports.ts";
import type { Preferences } from "./preferences.ts";
import type { ProgressStore } from "./progress-store.ts";

const maxAttempts = 4;
const requestTimeoutMs = 8000;
// Browsers drop keepalive requests with bodies larger than 64 KiB.
const keepaliveLimit = 64 * 1024;

export type SyncFailure = "offline" | "unavailable" | "unauthorized" | "invalid-response" | "rejected" | "busy";

export type SyncStatus =
  | { readonly kind: "syncing" }
  | { readonly kind: "synced" }
  | { readonly kind: "reload-required"; readonly request: "GET" | "PUT" }
  | { readonly kind: "failed"; readonly reason: SyncFailure };

export interface SyncHooks {
  status(status: SyncStatus): void;
  progressMerged(): void;
}

export interface SyncDeps {
  readonly http: Http;
  readonly device: { key(): string };
  readonly courseBankId: string;
  readonly preferences: Pick<Preferences, "merge" | "reconcile" | "snapshot">;
  readonly store: Pick<ProgressStore, "bank" | "reconcile" | "isStale" | "mergeRemote" | "snapshot">;
  pageUrl(): string;
  readonly hooks: SyncHooks;
}

export interface SyncClient {
  queue(): void;
  run(): Promise<void>;
  fetchRemote(isCurrent?: () => boolean): Promise<Result<ProgressDocument, SyncStatus>>;
}

export function hasSyncedCopy(remote: ProgressDocument): boolean {
  return remote.revision > 0 || Object.keys(remote.records).length > 0 || hasProgressSettings(remote);
}

const syncStatusText = {
  syncing: "Syncing…",
  synced: "Progress synced.",
  reload: "Saved on this device. Reload to sync with the updated question bank.",
  retry: "Saved on this device. Sync will retry when you return.",
  unauthorized:
    "Saved on this device. Sync was rejected for this resume link. Copy a new link or start fresh to sync again.",
  invalidResponse: "Saved on this device. Sync received an unexpected response from the server.",
  rejected: "Saved on this device. Sync could not upload this update."
} as const;

function syncFailureMessage(reason: SyncFailure): string {
  switch (reason) {
    case "unauthorized":
      return syncStatusText.unauthorized;
    case "invalid-response":
      return syncStatusText.invalidResponse;
    case "rejected":
      return syncStatusText.rejected;
    case "offline":
    case "unavailable":
    case "busy":
      return syncStatusText.retry;
  }
}

export function syncStatusMessage(status: SyncStatus): string {
  switch (status.kind) {
    case "syncing":
      return syncStatusText.syncing;
    case "synced":
      return syncStatusText.synced;
    case "reload-required":
      return syncStatusText.reload;
    case "failed":
      return syncFailureMessage(status.reason);
  }
}

interface Sync {
  readonly deps: SyncDeps;
  timer: ReturnType<typeof setTimeout> | undefined;
  running: Promise<void> | null;
  queued: boolean;
}

interface Identity {
  readonly key: string;
  readonly bankId: string;
}

interface SyncUpload extends ProgressSettings {
  readonly records: Readonly<Dict<unknown>>;
}

const synced: SyncStatus = { kind: "synced" };
const failed = (reason: SyncFailure): SyncStatus => ({ kind: "failed", reason });

function identityOf(deps: SyncDeps, bank: BankIndex | null): Identity | null {
  const key = deps.device.key();
  return key && bank ? { key, bankId: bank.bank.id } : null;
}

function endpoint(deps: SyncDeps, identity: Identity): string {
  const url = new URL(progressApiPath, deps.pageUrl());
  url.searchParams.set("bank", identity.bankId);
  url.searchParams.set("bankRevision", currentBank.revision);
  url.searchParams.set("progressVersion", currentProgressVersion);
  return url.href;
}

async function send(deps: SyncDeps, identity: Identity, body?: unknown): Promise<Result<HttpResponse, SyncStatus>> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const sent = await deps.http.send(endpoint(deps, identity), {
    method: payload === undefined ? "GET" : "PUT",
    headers: { Authorization: `Bearer ${identity.key}`, "Content-Type": "application/json" },
    ...(payload !== undefined && { body: payload }),
    keepalive: payload !== undefined && new TextEncoder().encode(payload).length <= keepaliveLimit,
    timeoutMs: requestTimeoutMs
  });
  return sent.ok ? ok(sent.value) : err(failed("offline"));
}

async function readRemote(deps: SyncDeps, identity: Identity): Promise<Result<ProgressDocument, SyncStatus>> {
  const sent = await send(deps, identity);
  if (!sent.ok) return sent;
  const response = sent.value;
  if (response.status === 410) return err({ kind: "reload-required", request: "GET" });
  if (response.status === 401 || response.status === 403) return err(failed("unauthorized"));
  if (!response.ok) return err(failed("unavailable"));
  const body = await response.json();
  if (!body.ok) return err(failed("invalid-response"));
  const remote = decodeProgressDocument(body.value);
  return remote.ok ? remote : err(failed("invalid-response"));
}

function remoteDocumentBody(remote: ProgressDocument): ProgressDocumentBody {
  return { records: { ...remote.records }, ...progressSettingsOf(remote) };
}

function mergeProfilePreferences(deps: SyncDeps, remote: ProgressDocument): Pick<ProgressSettings, "preferences"> {
  if (remote.preferences) deps.preferences.merge(remote.preferences);
  else deps.preferences.reconcile();
  const preferences = deps.preferences.snapshot();
  return preferences === undefined ? {} : { preferences };
}

function mergeActiveBank(deps: SyncDeps, remote: ProgressDocument, isCurrent: () => boolean): SyncUpload | null {
  const { store, hooks } = deps;
  const localChanged = store.reconcile() !== "same";
  if (!isCurrent() || store.isStale()) return null;
  const { changed } = store.mergeRemote(remote);
  if (changed || localChanged) hooks.progressMerged();
  const snap = store.snapshot();
  const records = { ...remote.records, ...snap.records };
  return { records, ...progressSettingsOf(snap, remote) };
}

function nextDocumentBody(
  deps: SyncDeps,
  identity: Identity,
  remote: ProgressDocument,
  isCurrent: () => boolean
): SyncUpload | null {
  const active = deps.store.bank()?.bank.id === identity.bankId;
  const body = active ? mergeActiveBank(deps, remote, isCurrent) : remoteDocumentBody(remote);
  if (!body || deps.store.isStale()) return null;
  const settings = identity.bankId === deps.courseBankId ? mergeProfilePreferences(deps, remote) : {};
  return trimToBodyLimit(remote.revision, { ...body, ...settings });
}

/** Drops the oldest exams until the upload fits the service's body limit, so Study records always sync. */
function trimToBodyLimit(revision: number, body: SyncUpload): SyncUpload {
  const { exams = [], ...rest } = body;
  let fitted = body;
  for (let kept = exams.length; kept > 0 && byteLength({ revision, ...fitted }) > maxProgressBodyBytes; kept -= 1) {
    fitted = kept > 1 ? { ...rest, exams: exams.slice(0, kept - 1) } : rest;
  }
  return fitted;
}

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

async function upload(
  deps: SyncDeps,
  identity: Identity,
  revision: number,
  body: SyncUpload
): Promise<SyncStatus | "retry"> {
  const sent = await send(deps, identity, { revision, ...body });
  if (!sent.ok) return sent.error;
  const { status, ok: accepted } = sent.value;
  if (status === 409) return "retry";
  if (status === 410) return { kind: "reload-required", request: "PUT" };
  if (status === 401 || status === 403) return failed("unauthorized");
  return accepted ? synced : failed("rejected");
}

async function round(
  deps: SyncDeps,
  identity: Identity,
  isCurrent: () => boolean
): Promise<SyncStatus | "retry" | null> {
  const remote = await readRemote(deps, identity);
  if (!remote.ok) return remote.error;
  if (!isCurrent()) return null;
  const next = nextDocumentBody(deps, identity, remote.value, isCurrent);
  if (!next) return null;
  if (stableStringify(next) === stableStringify(remoteDocumentBody(remote.value))) return synced;
  return upload(deps, identity, remote.value.revision, next);
}

async function exchange(deps: SyncDeps, identity: Identity, isCurrent: () => boolean): Promise<SyncStatus | null> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const outcome = await round(deps, identity, isCurrent);
    if (outcome !== "retry") return outcome;
  }
  return failed("busy");
}

function queue(sync: Sync): void {
  if (!sync.deps.device.key()) return;
  if (sync.running) {
    sync.queued = true;
    return;
  }
  clearTimeout(sync.timer);
  sync.timer = setTimeout(() => {
    void run(sync);
  }, 0);
}

function canSyncPreferences(status: SyncStatus): boolean {
  return (
    status.kind === "synced" ||
    (status.kind === "failed" && status.reason !== "offline" && status.reason !== "unauthorized")
  );
}

async function exchangeCurrent(deps: SyncDeps): Promise<void> {
  const bank = deps.store.bank();
  const identity = identityOf(deps, bank);
  if (!identity) return;
  const isCurrent = () => deps.store.bank() === bank && deps.device.key() === identity.key;
  deps.hooks.status({ kind: "syncing" });
  const outcome = await exchange(deps, identity, isCurrent);
  if (!outcome || !isCurrent()) return;
  const result =
    identity.bankId !== deps.courseBankId && canSyncPreferences(outcome)
      ? await exchange(deps, { ...identity, bankId: deps.courseBankId }, isCurrent)
      : outcome;
  if (!result || !isCurrent()) return;
  deps.hooks.status(outcome.kind === "synced" || result.kind === "reload-required" ? result : outcome);
}

function takeQueuedRun(sync: Sync): boolean {
  const queued = sync.queued;
  sync.queued = false;
  return queued;
}

async function drain(sync: Sync): Promise<void> {
  try {
    takeQueuedRun(sync);
    do {
      await exchangeCurrent(sync.deps);
    } while (takeQueuedRun(sync));
  } finally {
    sync.running = null;
  }
}

function run(sync: Sync): Promise<void> {
  clearTimeout(sync.timer);
  if (sync.running) {
    sync.queued = true;
    return sync.running;
  }
  sync.running = Promise.resolve().then(() => drain(sync));
  return sync.running;
}

async function fetchRemote(sync: Sync, isCurrent: () => boolean): Promise<Result<ProgressDocument, SyncStatus>> {
  const { deps } = sync;
  const identity = identityOf(deps, deps.store.bank());
  if (!identity) return err(failed("unavailable"));
  const remote = await readRemote(deps, identity);
  if (!remote.ok && isCurrent()) deps.hooks.status(remote.error);
  return remote;
}

export function createSyncClient(deps: SyncDeps): SyncClient {
  const sync: Sync = { deps, timer: undefined, running: null, queued: false };
  return {
    queue: () => {
      queue(sync);
    },
    run: () => run(sync),
    fetchRemote: (isCurrent = () => true) => fetchRemote(sync, isCurrent)
  };
}
