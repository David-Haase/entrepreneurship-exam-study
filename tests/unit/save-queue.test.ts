import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExclusiveRunner } from "../../src/client/state/ports.ts";
import { createSaveQueue } from "../../src/client/state/save-queue.ts";
import { err, ok } from "../../src/shared/decode.ts";
import { settle } from "./fakes.ts";

const rethrow = (error: unknown) => {
  throw error;
};

/** A lock another tab holds until `release()`; the task then runs, and the lock frees one step later. */
function heldLock() {
  const waiting: (() => void)[] = [];
  const exclusive: ExclusiveRunner = (_name, task) =>
    new Promise(resolve => {
      waiting.push(() => {
        task();
        setImmediate(() => {
          resolve(ok(null));
        });
      });
    });
  return { exclusive, release: () => waiting.shift()?.() };
}

test("requests while the save waits for the lock join it, and the save writes the latest state", async () => {
  const lock = heldLock();
  let state = 0;
  const written: number[] = [];
  const queue = createSaveQueue(lock.exclusive, "key", () => written.push(state), rethrow);
  for (state = 1; state <= 3; state += 1) queue.request();
  state = 3;
  lock.release();
  await settle();
  assert.deepEqual(written, [3]);
});

test("a change made after the save ran, while the lock is still releasing, gets a save of its own", async () => {
  const lock = heldLock();
  let state = "first";
  const written: string[] = [];
  const queue = createSaveQueue(lock.exclusive, "key", () => written.push(state), rethrow);
  queue.request();
  lock.release();
  assert.deepEqual(written, ["first"]);
  state = "second";
  queue.request();
  await settle();
  lock.release();
  await settle();
  assert.deepEqual(written, ["first", "second"]);
});

test("a save that throws is reported and does not block the next one", async () => {
  const reported: unknown[] = [];
  let fail = true;
  const runAtOnce: ExclusiveRunner = (_name, task) => {
    try {
      task();
      return Promise.resolve(ok(null));
    } catch (error) {
      return Promise.resolve(err(error));
    }
  };
  let saves = 0;
  const queue = createSaveQueue(
    runAtOnce,
    "key",
    () => {
      saves += 1;
      if (fail) throw new Error("bug");
    },
    error => reported.push(error)
  );
  queue.request();
  await settle();
  fail = false;
  queue.request();
  await settle();
  assert.equal(saves, 2);
  assert.equal(reported.length, 1);
});
