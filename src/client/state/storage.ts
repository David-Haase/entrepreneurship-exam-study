import { err, ok, type Result } from "../../shared/decode.ts";
import type { BrowserStorage, ExclusiveRunner, KeyValueStore, StorageFailure } from "./ports.ts";

function attempt<T>(action: () => T): Result<T, StorageFailure> {
  try {
    return ok(action());
  } catch (error) {
    // Browsers signal disabled, blocked and full storage with DOMException; anything else is a bug.
    if (error instanceof DOMException) return err({ message: error.message });
    throw error;
  }
}

function listKeys(storage: Storage): readonly string[] {
  const found: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const name = storage.key(index);
    if (name !== null) found.push(name);
  }
  return found;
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
      }),
    keys: () => attempt(() => listKeys(storage()))
  };
}

// Older browsers lack Web Locks even though DOM types declare navigator.locks.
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
  if (!locks) return Promise.resolve(runTask(task));
  let ran = false;
  const run = () => {
    ran = true;
    return runTask(task);
  };
  return locks.request(name, run).catch((error: unknown) => {
    if (ran) return err(error);
    // Fall back to unlocked writes when Web Locks is refused (for example in an opaque origin).
    return runTask(task);
  });
};

export function browserStorage(): BrowserStorage {
  return { local: area(() => localStorage), session: area(() => sessionStorage), exclusive };
}
