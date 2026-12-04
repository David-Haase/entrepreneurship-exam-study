import { Buffer } from "node:buffer";
import { isObject, parseJson as parseUntrustedJson } from "../../shared/decode.ts";
import {
  decodeSavedReviewSettings,
  decodeSavedSamplingPreferences,
  type ProgressDocument,
  type ProgressDocumentBody,
  type ProgressEntry
} from "../../shared/progress.ts";
import {
  isJsonMediaType,
  jsonError,
  logError,
  maxBodyBytes,
  parseJson,
  progressMethod,
  readBoundedBody,
  responseHeaders,
  sha256Hex,
  syncKey,
  unavailable,
  type ErrorReporter
} from "./http.ts";

const maxRecords = 4096;
const maxIdLength = 256;
const maxSignatureLength = 1024;
// Banks are stored at "profiles/<64-hex profile>/<base64url(bank)>.json" and S3 keys hold at most 1024 bytes.
// Base64url spends four characters on every three bytes, which leaves room for 708 bytes of bank id.
export const maxBankBytes = Math.floor(((1024 - "profiles//.json".length - 64) * 3) / 4);
const invalidIdCharacters = /[\p{Cc}\p{Cs}]/u;
const objectPropertyNames = new Set(Object.getOwnPropertyNames(Object.prototype));
const allowedDocumentKeys = new Set(["revision", "records", "reviewSettings", "sampling"]);
const pseudoRecordPrefix = "@study/";

/** Where one profile keeps its progress on one bank. */
export interface ProgressSlot {
  readonly profile: string;
  readonly bank: string;
}

export interface ProgressStore {
  read(slot: ProgressSlot, signal: AbortSignal): Promise<ProgressDocument | null>;
  /** Saves `documentJson` only while the saved revision is still `revision` (0 meaning nothing saved yet). */
  write(slot: ProgressSlot, revision: number, documentJson: string, signal: AbortSignal): Promise<boolean>;
}

export function savedProgressDocument(revision: number, body: ProgressDocumentBody): ProgressDocument {
  return {
    revision: revision + 1,
    records: body.records,
    ...(body.reviewSettings !== undefined && { reviewSettings: body.reviewSettings }),
    ...(body.sampling !== undefined && { sampling: body.sampling })
  };
}

export function savedProgressJson(revision: number, body: ProgressDocumentBody): string {
  return JSON.stringify(savedProgressDocument(revision, body));
}

export function parseSavedProgress(json: string): ProgressDocument {
  const progress = parseJson(json, "Saved progress");
  if (!isSavedProgress(progress)) throw new Error("Invalid saved progress");
  return progress;
}

function hasValidOptionalSettings(value: Readonly<Record<string, unknown>>): boolean {
  return (
    (value["reviewSettings"] === undefined || decodeSavedReviewSettings(value["reviewSettings"]) !== null) &&
    (value["sampling"] === undefined || decodeSavedSamplingPreferences(value["sampling"]) !== null)
  );
}

// Entries were validated when they were saved; reads stay lenient on legacy `@study/*` keys until migration runs.
function isSavedProgress(value: unknown): value is ProgressDocument {
  return (
    isObject(value) &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    isObject(value.records) &&
    hasValidOptionalSettings(value)
  );
}

function isId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxIdLength &&
    value.trim().length > 0 &&
    !invalidIdCharacters.test(value)
  );
}

function isRecordId(value: string): boolean {
  return isId(value) && !objectPropertyNames.has(value) && !value.startsWith(pseudoRecordPrefix);
}

function isBank(value: unknown): value is string {
  return isId(value) && Buffer.byteLength(value, "utf8") <= maxBankBytes;
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
}

function isProgressEntry(value: unknown): value is ProgressEntry {
  return (
    isObject(value) &&
    Object.keys(value).length === 2 &&
    typeof value.signature === "string" &&
    value.signature.length > 0 &&
    value.signature.length <= maxSignatureLength &&
    isObject(value.record)
  );
}

function isProgressDocument(value: unknown): value is ProgressDocument {
  if (
    !isObject(value) ||
    !Object.keys(value).every(key => allowedDocumentKeys.has(key)) ||
    !isRevision(value.revision) ||
    !isObject(value.records) ||
    !hasValidOptionalSettings(value)
  ) {
    return false;
  }
  const entries = Object.entries(value.records);
  return entries.length <= maxRecords && entries.every(([id, entry]) => isRecordId(id) && isProgressEntry(entry));
}

/** The document a PUT sends, or the 415, 413 or 400 that refuses it. A body stream that fails to read throws. */
async function readProgress(request: Request): Promise<ProgressDocument | Response> {
  if (!isJsonMediaType(request.headers.get("Content-Type"))) return jsonError(415, "expected_json");
  const body = await readBoundedBody(request);
  if (!body) return jsonError(413, "progress_too_large");
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return jsonError(400, "invalid_progress");
  }
  const parsed = parseUntrustedJson(decoded);
  return parsed.ok && isProgressDocument(parsed.value) ? parsed.value : jsonError(400, "invalid_progress");
}

/** The method and slot of a request, or the 405, 401 or 400 that refuses it. */
function admit(request: Request): { method: "GET" | "PUT"; slot: ProgressSlot } | Response {
  const method = progressMethod(request.method);
  if (method instanceof Response) return method;
  const key = syncKey(request);
  if (key instanceof Response) return key;
  const banks = new URL(request.url).searchParams.getAll("bank");
  const [bank] = banks;
  if (banks.length !== 1 || !isBank(bank)) return jsonError(400, "invalid_bank");
  return { method, slot: { profile: sha256Hex(key), bank } };
}

async function readSaved(store: ProgressStore, slot: ProgressSlot, signal: AbortSignal): Promise<Response> {
  const progress = (await store.read(slot, signal)) ?? { revision: 0, records: {} };
  return Response.json(progress, { headers: responseHeaders });
}

async function save(store: ProgressStore, slot: ProgressSlot, request: Request): Promise<Response> {
  const progress = await readProgress(request);
  if (progress instanceof Response) return progress;
  const next = savedProgressDocument(progress.revision, progress);
  const documentJson = JSON.stringify(next);
  if (Buffer.byteLength(documentJson, "utf8") > maxBodyBytes) return jsonError(413, "progress_too_large");
  if (!(await store.write(slot, progress.revision, documentJson, request.signal)))
    return jsonError(409, "revision_conflict");
  return Response.json(next, { headers: responseHeaders });
}

/** The progress API: GET reads a profile's progress on one bank, PUT replaces it with a conditional write. */
export async function handleProgress(
  request: Request,
  store: ProgressStore,
  onError: ErrorReporter = logError
): Promise<Response> {
  const admitted = admit(request);
  if (admitted instanceof Response) return admitted;
  const { method, slot } = admitted;
  try {
    return method === "GET" ? await readSaved(store, slot, request.signal) : await save(store, slot, request);
  } catch (error) {
    return unavailable(error, onError);
  }
}
