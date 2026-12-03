import retired from "../../../content/courses/tum-entrepreneurship/retired-questions.json" with { type: "json" };
import {
  currentProgressVersion,
  progressGeneration,
  scenarioRecordId,
  scenarioSignature,
  supportedProgressVersions
} from "../../shared/progress.ts";
import { isJsonMediaType, isObject, jsonError, readBoundedBody, responseHeaders, sha256Hex } from "./http.ts";

export interface UpstreamRequest {
  method: "GET" | "PUT";
  /** The forwarded `bank` parameters; everything else stays at the proxy. */
  query: string;
  headers: { Authorization: string; "Content-Type": string };
  body?: Uint8Array;
  signal: AbortSignal;
}

export type Upstream = (request: UpstreamRequest) => Promise<Response>;

export interface ProgressTransport {
  /** Resolves upstream access once for every proxied request. */
  connect(): Promise<Upstream>;
}

type Send = (method: UpstreamRequest["method"], body?: Uint8Array, contentType?: string) => Promise<Response>;

interface ClientProgress {
  revision: number;
  records: Record<string, unknown>;
}

interface Client {
  version: string;
  /** The main bank, whose retired and outdated revised questions are pruned. */
  prune: boolean;
  older: boolean;
  legacyAnalytics: boolean;
  legacyScenarios: boolean;
  /** Only clients of the current bank revision may save the main bank. */
  current: boolean;
}

const retiredQuestionIds = new Set(retired.retiredQuestionIds);
const revisedQuestionSignatures = new Map(Object.entries(retired.revisedQuestionSignatures));
const analyticsVersions = ["4", "5", "6"];
const scenarioVersions = ["5", "6"];
const upstreamTimeout = 6000;
const utf8 = new TextEncoder();

function hasOwn(value: unknown, key: string): boolean {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key);
}

/** Reads the own property `key` of untrusted JSON, so `__proto__` or `constructor` never reach the prototype. */
function field(value: unknown, key: string): unknown {
  return hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

function keysOf(value: unknown): string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

function encodeJson(value: unknown): Uint8Array {
  return utf8.encode(JSON.stringify(value));
}

function isClientProgress(value: unknown): value is ClientProgress {
  return (
    isObject(value) &&
    typeof value.records === "object" &&
    value.records !== null &&
    Number.isSafeInteger(value.revision)
  );
}

function bankQuery(search: URLSearchParams): string {
  const query = new URLSearchParams();
  for (const bank of search.getAll("bank")) query.append("bank", bank);
  return query.toString();
}

function describeClient(search: URLSearchParams): Client {
  const version = search.get("progressVersion") ?? "";
  const prune = search.getAll("bank").length === 1 && search.get("bank") === retired.bankId;
  return {
    version,
    prune,
    older: version !== currentProgressVersion,
    legacyAnalytics: !analyticsVersions.includes(version),
    legacyScenarios: prune && !scenarioVersions.includes(version),
    current: search.get("bankRevision") === retired.bankRevision && supportedProgressVersions.includes(version)
  };
}

function isObsolete(id: string, entry: unknown): boolean {
  return (
    retiredQuestionIds.has(id) ||
    (revisedQuestionSignatures.has(id) && field(entry, "signature") !== revisedQuestionSignatures.get(id))
  );
}

function withoutObsoleteRecords<T extends object>(progress: T): T {
  const records = field(progress, "records");
  if (!isObject(records)) return progress;
  const entries = Object.entries(records);
  const retained = entries.filter(([id, entry]) => !isObsolete(id, entry));
  return retained.length === entries.length ? progress : { ...progress, records: Object.fromEntries(retained) };
}

/** Clients before version 6 do not count practice, so the count grows by the attempts or activity they added. */
function carryPracticeCount(record: Record<string, unknown>, previous: unknown): void {
  const storedCount = field(previous, "practiceCount");
  if (typeof storedCount !== "number" || !Number.isSafeInteger(storedCount) || storedCount <= 0) return;
  const attemptsAdded = (Number(record.recallAttempts) || 0) - (Number(field(previous, "recallAttempts")) || 0);
  const previousActivity = field(previous, "activityByDay");
  const activityAdded = keysOf(record.activityByDay).reduce(
    (total, day) =>
      total + keysOf(field(record.activityByDay, day)).filter(id => !hasOwn(field(previousActivity, day), id)).length,
    0
  );
  const knownCount = storedCount + Math.max(0, attemptsAdded, activityAdded);
  if (Number.isSafeInteger(knownCount)) record.practiceCount = knownCount;
}

/** Clients before version 4 drop the activity log; version 3 still keeps everIncorrect and firstRecallByDay. */
function restoreAnalytics(record: Record<string, unknown>, previous: unknown, version: string): void {
  const activityByDay = field(previous, "activityByDay");
  if (activityByDay) record.activityByDay = activityByDay;
  if (version === "3") return;
  if (field(previous, "everIncorrect") || field(previous, "lastResult") === "incorrect") record.everIncorrect = true;
  const firstRecallByDay = field(previous, "firstRecallByDay");
  if (firstRecallByDay) record.firstRecallByDay = firstRecallByDay;
}

/** Clients before version 5 do not know the scenario record and would otherwise delete it. */
function restoreScenarioSettings(progress: ClientProgress, stored: unknown): void {
  const scenario = field(field(stored, "records"), scenarioRecordId);
  if (field(scenario, "signature") === scenarioSignature) progress.records[scenarioRecordId] = scenario;
}

function preserveStoredFields(progress: ClientProgress, stored: unknown, client: Client): void {
  const storedRecords = field(stored, "records");
  for (const [id, entry] of Object.entries(progress.records)) {
    const previous = field(storedRecords, id);
    const previousRecord = field(previous, "record");
    const record = field(entry, "record");
    if (!previousRecord || !isObject(record) || field(entry, "signature") !== field(previous, "signature")) continue;
    carryPracticeCount(record, previousRecord);
    if (client.legacyAnalytics) restoreAnalytics(record, previousRecord, client.version);
  }
  if (client.legacyScenarios) restoreScenarioSettings(progress, stored);
}

/** Clients before version 4 cannot store analytics, and version 3 only understands part of them. */
function stripUnsupportedAnalytics(progress: unknown, version: string): void {
  const records = field(progress, "records");
  for (const id of keysOf(records)) {
    const record = field(field(records, id), "record");
    if (!isObject(record)) continue;
    delete record.activityByDay;
    if (version !== "3") {
      delete record.everIncorrect;
      delete record.firstRecallByDay;
    }
  }
}

function relay(upstream: Response): Response {
  if (!isJsonMediaType(upstream.headers.get("Content-Type"))) throw new Error("Invalid progress response");
  const headers = new Headers({ ...responseHeaders, "Content-Type": "application/json; charset=utf-8" });
  for (const name of ["Allow", "Retry-After", "WWW-Authenticate"]) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function withoutUnsupportedAnalytics(response: Response, version: string): Promise<Response> {
  if (!response.ok) return response;
  const progress: unknown = await response.json();
  stripUnsupportedAnalytics(progress, version);
  return Response.json(progress, { status: response.status, headers: response.headers });
}

async function pruneStoredProgress(upstream: Response, send: Send): Promise<Response> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = relay(upstream);
    if (!response.ok) return response;
    const stored: unknown = await response.json();
    const retained = isObject(stored) ? withoutObsoleteRecords(stored) : stored;
    if (retained === stored) return Response.json(stored, { status: response.status, headers: response.headers });

    // The existing revision check prevents the cleanup from overwriting a concurrent save.
    const saved = await send("PUT", encodeJson(retained), "application/json");
    if (saved.status !== 409) return relay(saved);
    if (attempt < 2) upstream = await send("GET");
  }
  return jsonError(503, "progress_unavailable");
}

/** Prepares a client's save for the upstream store, or returns the response that ends the request early. */
async function compatibleBody(body: Uint8Array, client: Client, send: Send): Promise<Uint8Array | Response> {
  let progress: unknown;
  try {
    progress = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    /* Leave invalid payloads for the upstream validator. */
  }
  if (!isClientProgress(progress)) return body;
  const retained = client.prune ? withoutObsoleteRecords(progress) : progress;
  if (!client.older) return retained === progress ? body : encodeJson(retained);

  // A legacy client may send the whole profile without fields it cannot read.
  const previous = await send("GET");
  if (!previous.ok) return relay(previous);
  const stored: unknown = await previous.json();
  if (field(stored, "revision") === retained.revision) preserveStoredFields(retained, stored, client);
  return encodeJson(retained);
}

export function createProgressProxy(transport: ProgressTransport): (request: Request) => Promise<Response> {
  return async request => {
    const { method } = request;
    if (method !== "GET" && method !== "PUT") return jsonError(405, "method_not_allowed", { Allow: "GET, PUT" });
    const authorization = request.headers.get("Authorization") ?? "";
    if (!/^Bearer [0-9a-f]{64}$/i.test(authorization)) {
      return jsonError(401, "invalid_sync_key", { "WWW-Authenticate": "Bearer" });
    }
    const search = new URL(request.url).searchParams;
    if (search.get("generation") !== progressGeneration) return jsonError(410, "reload_after_progress_reset");
    const client = describeClient(search);
    if (client.prune && method === "PUT" && !client.current) return jsonError(410, "reload_after_bank_update");

    try {
      const query = bankQuery(search);
      // Keep existing resume links valid while using a separate upstream profile for the reset.
      const upstreamKey = sha256Hex(`study-progress-v2:${authorization.slice(7)}`);
      let body = method === "PUT" ? await readBoundedBody(request) : undefined;
      if (body === null) return jsonError(413, "progress_too_large");
      const upstream = await transport.connect();
      const contentType = request.headers.get("Content-Type") || "application/json";
      const signal = AbortSignal.timeout(upstreamTimeout);
      const send: Send = (method, body, type = contentType) =>
        upstream({
          method,
          query,
          headers: { Authorization: `Bearer ${upstreamKey}`, "Content-Type": type },
          body,
          signal
        });

      if ((client.prune || client.older) && body && isJsonMediaType(contentType)) {
        const compatible = await compatibleBody(body, client, send);
        if (compatible instanceof Response) return compatible;
        body = compatible;
      }
      const response = await send(method, body);
      const relayed = client.prune && method === "GET" ? await pruneStoredProgress(response, send) : relay(response);
      return client.legacyAnalytics ? await withoutUnsupportedAnalytics(relayed, client.version) : relayed;
    } catch {
      return jsonError(503, "progress_unavailable");
    }
  };
}
