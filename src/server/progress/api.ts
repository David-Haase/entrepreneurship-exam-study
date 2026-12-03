import { Buffer } from "node:buffer";
import type { ProgressDocument, ProgressEntry } from "../../shared/progress.ts";
import {
  isJsonMediaType,
  isObject,
  jsonError,
  maxBodyBytes,
  readBoundedBody,
  responseHeaders,
  sha256Hex
} from "./http.ts";

const maxRecords = 4096;
const maxIdLength = 256;
const maxSignatureLength = 1024;
// Banks are stored at "profiles/<64-hex profile>/<base64url(bank)>.json" and S3 keys hold at most 1024 bytes.
// Base64url spends four characters on every three bytes, which leaves room for 708 bytes of bank id.
export const maxBankBytes = Math.floor(((1024 - "profiles//.json".length - 64) * 3) / 4);
const invalidIdCharacters = /[\p{Cc}\p{Cs}]/u;
const objectPropertyNames = new Set(Object.getOwnPropertyNames(Object.prototype));

export interface ProgressStore {
  read(profile: string, bank: string, signal: AbortSignal): Promise<ProgressDocument | null>;
  /** Saves `revision + 1` only while the saved revision is still `revision` (0 meaning nothing saved yet). */
  write(profile: string, bank: string, revision: number, recordsJson: string, signal: AbortSignal): Promise<boolean>;
}

export function savedProgressJson(revision: number, recordsJson: string): string {
  return `{"revision":${String(revision + 1)},"records":${recordsJson}}`;
}

export function parseSavedProgress(json: string): ProgressDocument {
  const progress: unknown = JSON.parse(json);
  if (!isSavedProgress(progress)) throw new Error("Invalid saved progress");
  return progress;
}

// Entries were validated when they were saved.
function isSavedProgress(value: unknown): value is ProgressDocument {
  return (
    isObject(value) &&
    typeof value.revision === "number" &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    isObject(value.records)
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
  if (!isObject(value) || Object.keys(value).length !== 2 || !isRevision(value.revision) || !isObject(value.records)) {
    return false;
  }
  const entries = Object.entries(value.records);
  return (
    entries.length <= maxRecords &&
    entries.every(([id, entry]) => isId(id) && !objectPropertyNames.has(id) && isProgressEntry(entry))
  );
}

async function readProgress(request: Request): Promise<ProgressDocument | Response> {
  if (!isJsonMediaType(request.headers.get("Content-Type"))) return jsonError(415, "expected_json");
  try {
    const body = await readBoundedBody(request);
    if (!body) return jsonError(413, "progress_too_large");
    const progress: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    return isProgressDocument(progress) ? progress : jsonError(400, "invalid_progress");
  } catch {
    return jsonError(400, "invalid_progress");
  }
}

export async function handleProgress(request: Request, store: ProgressStore): Promise<Response> {
  if (request.method !== "GET" && request.method !== "PUT") {
    return jsonError(405, "method_not_allowed", { Allow: "GET, PUT" });
  }
  const [, scheme, key] = /^(\S+) ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") ?? "") ?? [];
  if (scheme?.toLowerCase() !== "bearer" || !key) {
    return jsonError(401, "invalid_sync_key", { "WWW-Authenticate": "Bearer" });
  }
  const banks = new URL(request.url).searchParams.getAll("bank");
  const [bank] = banks;
  if (banks.length !== 1 || !isBank(bank)) return jsonError(400, "invalid_bank");

  try {
    const profile = sha256Hex(key);
    if (request.method === "GET") {
      const progress = (await store.read(profile, bank, request.signal)) ?? { revision: 0, records: {} };
      return Response.json(progress, { headers: responseHeaders });
    }

    const progress = await readProgress(request);
    if (progress instanceof Response) return progress;
    const { revision, records } = progress;
    const recordsJson = JSON.stringify(records);
    if (Buffer.byteLength(recordsJson, "utf8") > maxBodyBytes) return jsonError(413, "progress_too_large");
    if (!(await store.write(profile, bank, revision, recordsJson, request.signal))) {
      return jsonError(409, "revision_conflict");
    }
    return Response.json({ revision: revision + 1, records }, { headers: responseHeaders });
  } catch {
    return jsonError(503, "progress_unavailable");
  }
}
