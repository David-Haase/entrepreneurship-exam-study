import { parseSavedProgress, savedProgressJson, type ProgressStore } from "./api.ts";

/** Keeps progress in memory with the same compare-and-swap rules as the S3 store. */
export function createMemoryProgressStore(): ProgressStore {
  const saved = new Map<string, string>();
  const keyOf = (profile: string, bank: string) => JSON.stringify([profile, bank]);
  const load = (key: string) => {
    const json = saved.get(key);
    return json === undefined ? null : parseSavedProgress(json);
  };

  return {
    read: (profile, bank) => Promise.resolve(load(keyOf(profile, bank))),
    write(profile, bank, revision, recordsJson) {
      const key = keyOf(profile, bank);
      const current = (load(key)?.revision ?? 0) === revision;
      if (current) saved.set(key, savedProgressJson(revision, recordsJson));
      return Promise.resolve(current);
    }
  };
}
