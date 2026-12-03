import { invalid, isObject, ok, type Dict, type Result } from "./decode.ts";

export const progressApiPath = "/api/progress";

/** Only the app of this progress version may save; older tabs get a 410 and reload. */
export const currentProgressVersion = "6";

/**
 * The main bank of this release: saves to it need this revision. Kept here rather than read from questions.json,
 * which would put the whole bank into the Netlify function; `tests/content/bank.test.ts` pins it to questions.json.
 */
export const currentBank = { id: "tum-entrepreneurship-study-ws2627-reviewed", revision: "c5916b224d14428b" } as const;

export type BankIdentity = Readonly<{ id: string; revision: string }>;

export interface ProgressEntry {
  signature: string;
  record: Record<string, unknown>;
}

export interface ProgressDocument {
  revision: number;
  records: Record<string, ProgressEntry>;
}

/** The sync GET body: `records` stays raw, so an upload preserves entries this client cannot read. */
export interface SyncProgressDocument {
  readonly revision: number;
  readonly records: Readonly<Dict<unknown>>;
}

export function decodeProgressDocument(value: unknown): Result<SyncProgressDocument> {
  const revision = isObject(value) ? value["revision"] : undefined;
  const records = isObject(value) ? value["records"] : undefined;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || !isObject(records))
    return invalid("Invalid sync response");
  return ok({ revision, records });
}
