// Progress sync with /api/progress: read the profile's document, merge it, and upload the merged records with
// optimistic concurrency (a 409 means another device saved first: read again, merge again, retry).
import { err, ok, type Dict, type Result } from "../../shared/decode.ts";
import {
  currentProgressVersion,
  decodeProgressDocument,
  progressApiPath,
  type SyncProgressDocument
} from "../../shared/progress.ts";
import type { BankIndex } from "../core/bank.ts";
import { stableStringify } from "../core/fingerprint.ts";
import type { Http, HttpResponse } from "./ports.ts";
import type { ProgressStore } from "./progress-store.ts";

const maxAttempts = 4;
const requestTimeoutMs = 8000;
/** Browsers drop keepalive requests with larger bodies. */
const keepaliveLimit = 64 * 1024;

export type SyncFailure = "offline" | "unavailable" | "invalid-response" | "rejected" | "busy";

export type SyncStatus =
  | { readonly kind: "syncing" }
  | { readonly kind: "synced" }
  /** The service no longer accepts this app version (410): the tab must reload. */
  | { readonly kind: "reload-required"; readonly request: "GET" | "PUT" }
  | { readonly kind: "failed"; readonly reason: SyncFailure };

export interface SyncHooks {
  status(status: SyncStatus): void;
  /** Remote or other-tab progress changed this tab's state. */
  progressMerged(): void;
}

export interface SyncDeps {
  readonly http: Http;
  readonly device: { key(): string };
  readonly store: Pick<ProgressStore, "bank" | "reconcile" | "isStale" | "mergeRemote" | "snapshot">;
  /** The embedded course bank revision reported as `bankRevision`. */
  readonly bankRevision: string;
  pageUrl(): string;
  readonly hooks: SyncHooks;
}

export interface SyncClient {
  /** Syncs soon; repeated calls coalesce. */
  queue(): void;
  /** Syncs now, or once more after the sync that is running. */
  run(): Promise<void>;
}

interface Sync {
  readonly deps: SyncDeps;
  timer: ReturnType<typeof setTimeout> | undefined;
  running: boolean;
  queued: boolean;
}

/** What one sync works on; a sync whose identity changed meanwhile stops without a status. */
interface Identity {
  readonly key: string;
  readonly bankId: string;
  readonly revision: string;
}

const synced: SyncStatus = { kind: "synced" };
const failed = (reason: SyncFailure): SyncStatus => ({ kind: "failed", reason });

function identityOf(deps: SyncDeps, bank: BankIndex | null): Identity | null {
  const key = deps.device.key();
  return key && bank ? { key, bankId: bank.bank.id, revision: bank.revision } : null;
}

function endpoint(deps: SyncDeps, identity: Identity): string {
  const url = new URL(progressApiPath, deps.pageUrl());
  url.searchParams.set("bank", identity.bankId);
  url.searchParams.set("generation", "2");
  url.searchParams.set("bankRevision", deps.bankRevision);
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
  if (!response.ok) return err(failed("unavailable"));
  const body = await response.json();
  if (!body.ok) return err(failed("invalid-response"));
  const remote = decodeProgressDocument(body.value);
  return remote.ok ? remote : err(failed("invalid-response"));
}

/** Uploads merged records; returns `"retry"` when a 409 indicates another device saved first. */
async function upload(
  deps: SyncDeps,
  identity: Identity,
  remote: SyncProgressDocument,
  records: Dict<unknown>
): Promise<SyncStatus | "retry"> {
  const sent = await send(deps, identity, { revision: remote.revision, records });
  if (!sent.ok) return sent.error;
  const { status, ok: accepted } = sent.value;
  if (status === 409) return "retry";
  if (status === 410) return { kind: "reload-required", request: "PUT" };
  return accepted ? synced : failed("rejected");
}

/** One GET, merge and PUT round; null when the tab changed bank or went stale meanwhile. */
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
  const { changed } = store.mergeRemote(remote.value.records);
  if (changed || localChanged) hooks.progressMerged();
  const records: Dict<unknown> = { ...remote.value.records, ...store.snapshot() };
  if (stableStringify(records) === stableStringify(remote.value.records)) return synced;
  return upload(deps, identity, remote.value, records);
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

/** A sync requested while this one ran starts now. */
function finish(sync: Sync): void {
  sync.running = false;
  if (sync.queued) queue(sync);
}

export function createSyncClient(deps: SyncDeps): SyncClient {
  const sync: Sync = { deps, timer: undefined, running: false, queued: false };
  return {
    queue: () => {
      queue(sync);
    },
    run: () => run(sync)
  };
}
