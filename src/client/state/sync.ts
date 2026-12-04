import { err, ok, type Dict, type Result } from "../../shared/decode.ts";
import {
  currentProgressVersion,
  decodeProgressDocument,
  progressApiPath,
  type ReviewSettings,
  type SamplingPreferences,
  type SyncProgressDocument
} from "../../shared/progress.ts";
import type { BankIndex } from "../core/bank.ts";
import { stableStringify } from "../core/fingerprint.ts";
import type { Http, HttpResponse } from "./ports.ts";
import type { ProgressStore } from "./progress-store.ts";

const maxAttempts = 4;
const requestTimeoutMs = 8000;
// Browsers drop keepalive requests with bodies larger than 64 KiB.
const keepaliveLimit = 64 * 1024;
const pseudoRecordPrefix = "@study/";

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
  readonly store: Pick<ProgressStore, "bank" | "reconcile" | "isStale" | "mergeRemote" | "snapshot">;
  pageUrl(): string;
  readonly hooks: SyncHooks;
}

export interface SyncClient {
  queue(): void;
  run(): Promise<void>;
  fetchRemote(isCurrent?: () => boolean): Promise<Result<SyncProgressDocument, SyncStatus>>;
}

export function hasSyncedCopy(remote: SyncProgressDocument): boolean {
  return (
    remote.revision > 0 ||
    Object.keys(remote.records).length > 0 ||
    remote.reviewSettings !== undefined ||
    remote.sampling !== undefined
  );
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
  running: boolean;
  queued: boolean;
}

interface Identity {
  readonly key: string;
  readonly bankId: string;
  readonly revision: string;
  readonly contentRevision: string;
}

interface SyncDocumentBody {
  readonly records: Dict<unknown>;
  readonly reviewSettings?: ReviewSettings;
  readonly sampling?: SamplingPreferences;
}

const synced: SyncStatus = { kind: "synced" };
const failed = (reason: SyncFailure): SyncStatus => ({ kind: "failed", reason });

function identityOf(deps: SyncDeps, bank: BankIndex | null): Identity | null {
  const key = deps.device.key();
  return key && bank
    ? { key, bankId: bank.bank.id, revision: bank.revision, contentRevision: bank.bank.revision ?? "" }
    : null;
}

function endpoint(deps: SyncDeps, identity: Identity): string {
  const url = new URL(progressApiPath, deps.pageUrl());
  url.searchParams.set("bank", identity.bankId);
  url.searchParams.set("bankRevision", identity.contentRevision);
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

async function readRemote(deps: SyncDeps, identity: Identity): Promise<Result<SyncProgressDocument, SyncStatus>> {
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

function stripPseudoRecords(records: Readonly<Dict<unknown>>): Dict<unknown> {
  return Object.fromEntries(Object.entries(records).filter(([id]) => !id.startsWith(pseudoRecordPrefix)));
}

function remoteDocumentBody(remote: SyncProgressDocument): SyncDocumentBody {
  return {
    records: { ...remote.records },
    ...(remote.reviewSettings !== undefined && { reviewSettings: remote.reviewSettings }),
    ...(remote.sampling !== undefined && { sampling: remote.sampling })
  };
}

function nextDocumentBody(remote: SyncProgressDocument, store: SyncDeps["store"]): SyncDocumentBody {
  const snap = store.snapshot();
  const records: Dict<unknown> = { ...stripPseudoRecords(remote.records), ...snap.records };
  const reviewSettings = snap.reviewSettings ?? remote.reviewSettings;
  const sampling = snap.sampling ?? remote.sampling;
  return {
    records,
    ...(reviewSettings !== undefined && { reviewSettings }),
    ...(sampling !== undefined && { sampling })
  };
}

async function upload(
  deps: SyncDeps,
  identity: Identity,
  revision: number,
  body: SyncDocumentBody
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
  const { store, hooks } = deps;
  const remote = await readRemote(deps, identity);
  if (!remote.ok) return remote.error;
  if (!isCurrent()) return null;
  const localChanged = store.reconcile() !== "same";
  if (!isCurrent() || store.isStale()) return null;
  const { changed } = store.mergeRemote(remote.value);
  if (changed || localChanged) hooks.progressMerged();
  const next = nextDocumentBody(remote.value, store);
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
  clearTimeout(sync.timer);
  sync.timer = setTimeout(() => {
    void run(sync);
  }, 0);
}

async function run(sync: Sync): Promise<void> {
  const { deps } = sync;
  const identity = identityOf(deps, deps.store.bank());
  if (!identity) return;
  if (sync.running) {
    sync.queued = true;
    return;
  }
  sync.running = true;
  sync.queued = false;
  const isCurrent = () => {
    const now = identityOf(deps, deps.store.bank());
    return now?.key === identity.key && now.bankId === identity.bankId && now.revision === identity.revision;
  };
  deps.hooks.status({ kind: "syncing" });
  try {
    const outcome = await exchange(deps, identity, isCurrent);
    if (outcome && isCurrent()) deps.hooks.status(outcome);
  } finally {
    finish(sync);
  }
}

function finish(sync: Sync): void {
  sync.running = false;
  if (sync.queued) queue(sync);
}

async function fetchRemote(sync: Sync, isCurrent: () => boolean): Promise<Result<SyncProgressDocument, SyncStatus>> {
  const { deps } = sync;
  const identity = identityOf(deps, deps.store.bank());
  if (!identity) return err(failed("unavailable"));
  const remote = await readRemote(deps, identity);
  if (!remote.ok && isCurrent()) deps.hooks.status(remote.error);
  return remote;
}

export function createSyncClient(deps: SyncDeps): SyncClient {
  const sync: Sync = { deps, timer: undefined, running: false, queued: false };
  return {
    queue: () => {
      queue(sync);
    },
    run: () => run(sync),
    fetchRemote: (isCurrent = () => true) => fetchRemote(sync, isCurrent)
  };
}
