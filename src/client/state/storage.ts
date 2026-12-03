// The only client module that touches Web Storage and Web Locks. Storage can be disabled, full or blocked by the
// browser, so every call returns a Result instead of throwing.
import { err, ok, type Result } from "../../shared/decode.ts";
import type { BrowserStorage, ExclusiveRunner, KeyValueStore, StorageFailure } from "./ports.ts";

function attempt<T>(action: () => T): Result<T, StorageFailure> {
  try {
    return ok(action());
  } catch (error) {
    // Browsers signal disabled, blocked and full storage with a DOMException; anything else is a bug.
    if (error instanceof DOMException) return err({ message: error.message });
    throw error;
  }
}

function area(storage: () => Storage): KeyValueStore {
  return {
    read: key => attempt(() => storage().getItem(key)),
    write: (key, value) =>
      attempt(() => {
        storage().setItem(key, value);
        return null;
      }),
    remove: key =>
      attempt(() => {
        storage().removeItem(key);
        return null;
      })
  };
}

/** Older browsers have no Web Locks, although the DOM types say every browser has them. */
const lockManager = (): LockManager | undefined => navigator.locks;

function runTask(task: () => void): Result<null, unknown> {
  try {
    task();
    return ok(null);
  } catch (error) {
    return err(error);
  }
}

const exclusive: ExclusiveRunner = (name, task) => {
  const locks = lockManager();
  // Without locks a save runs at once; tabs may then interleave, as they always have in such browsers.
  if (!locks) return Promise.resolve(runTask(task));
  let ran = false;
  const run = () => {
    ran = true;
    return runTask(task);
  };
  return locks.request(name, run).catch((error: unknown) => {
    if (ran) return err(error);
    // The browser refused the lock (for example in an opaque origin): save without it rather than not at all.
    return runTask(task);
  });
};

export function browserStorage(): BrowserStorage {
  return { local: area(() => localStorage), session: area(() => sessionStorage), exclusive };
}
