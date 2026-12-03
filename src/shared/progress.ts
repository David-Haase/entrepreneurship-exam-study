export const progressApiPath = "/api/progress";

/** Clients from an older progress generation must reload before they can sync. */
export const progressGeneration = "2";

export const currentProgressVersion = "6";
export const supportedProgressVersions: readonly string[] = ["2", "3", "4", "5", currentProgressVersion];

/** A synced pseudo-record that carries the scenario settings instead of question progress. */
export const scenarioRecordId = "@study/scenario-samples";
export const scenarioSignature = "study-scenario-samples/v1";

export interface ProgressEntry {
  signature: string;
  record: Record<string, unknown>;
}

export interface ProgressDocument {
  revision: number;
  records: Record<string, ProgressEntry>;
}
