export const progressApiPath = "/api/progress";

/** Only the app of this progress version may save; older tabs get a 410 and reload (D15). */
export const currentProgressVersion = "6";

/**
 * The main bank of this release: saves to it need this revision (D15). Kept here rather than read from questions.json,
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
