import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryProgressStore } from "../../src/server/progress/memory-store.ts";

const signal = new AbortController().signal;
const slot = { profile: "p", bank: "b" };
const doc = (revision: number, value: number) =>
  JSON.stringify({ revision, records: { Q1: { signature: "v1", record: { value } } } });

test("creates a document only once and then requires its current revision", async () => {
  const store = createMemoryProgressStore();
  assert.equal(await store.read(slot, signal), null);
  assert.equal(await store.write(slot, 1, doc(2, 0), signal), false);
  assert.equal(await store.write(slot, 0, doc(1, 1), signal), true);
  assert.equal(await store.write(slot, 0, doc(1, 2), signal), false);
  assert.equal(await store.write(slot, 2, doc(3, 2), signal), false);
  assert.equal(await store.write(slot, 1, doc(2, 3), signal), true);
  assert.equal(await store.write(slot, 1, doc(2, 4), signal), false);
  assert.deepEqual(await store.read(slot, signal), {
    revision: 2,
    records: { Q1: { signature: "v1", record: { value: 3 } } }
  });
});

test("lets exactly one of several concurrent writers win", async () => {
  const store = createMemoryProgressStore();
  const results = await Promise.all([1, 2, 3].map(value => store.write(slot, 0, doc(1, value), signal)));
  assert.deepEqual(results.filter(Boolean), [true]);
  assert.equal((await store.read(slot, signal))?.revision, 1);
});

test("keeps profiles and banks apart and returns independent copies", async () => {
  const store = createMemoryProgressStore();
  assert.equal(await store.write({ profile: "a|b", bank: "c" }, 0, doc(1, 1), signal), true);
  assert.equal(await store.read({ profile: "a", bank: "b|c" }, signal), null);
  assert.equal(await store.read({ profile: "a|b", bank: "d" }, signal), null);
  assert.equal(await store.read({ profile: "e", bank: "c" }, signal), null);

  const copy = await store.read({ profile: "a|b", bank: "c" }, signal);
  assert.ok(copy);
  copy.revision = 9;
  copy.records = {};
  assert.deepEqual(await store.read({ profile: "a|b", bank: "c" }, signal), {
    revision: 1,
    records: { Q1: { signature: "v1", record: { value: 1 } } }
  });
});
