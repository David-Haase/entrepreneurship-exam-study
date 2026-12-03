import { parseSavedProgress, savedProgressJson, type ProgressSlot, type ProgressStore } from "./api.ts";

/** Keeps progress in memory with the same compare-and-swap rules as the S3 store. */
export function createMemoryProgressStore(): ProgressStore {
  const saved = new Map<string, string>();
  const keyOf = ({ profile, bank }: ProgressSlot) => JSON.stringify([profile, bank]);
  const load = (key: string) => {
    const json = saved.get(key);
    return json === undefined ? null : parseSavedProgress(json);
  };

  return {
    read: slot => Promise.resolve(load(keyOf(slot))),
    write(slot, revision, recordsJson) {
      const key = keyOf(slot);
      const current = (load(key)?.revision ?? 0) === revision;
      if (current) saved.set(key, savedProgressJson(revision, recordsJson));
      return Promise.resolve(current);
    }
  };
}
