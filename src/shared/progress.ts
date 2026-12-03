export const progressApiPath = "/api/progress";

/** Only the app of this progress version may save; older tabs get a 410 and reload (D15). */
export const currentProgressVersion = "6";

export interface ProgressEntry {
  signature: string;
  record: Record<string, unknown>;
}

export interface ProgressDocument {
  revision: number;
  records: Record<string, ProgressEntry>;
}
