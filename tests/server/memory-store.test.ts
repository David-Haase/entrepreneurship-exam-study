import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryProgressStore } from "../../src/server/progress/memory-store.ts";

const signal = new AbortController().signal;
const records = (value: number) => JSON.stringify({ Q1: { signature: "v1", record: { value } } });

test("creates a document only once and then requires its current revision", async () => {
  const store = createMemoryProgressStore();
  assert.equal(await store.read("p", "b", signal), null);
  assert.equal(await store.write("p", "b", 1, records(0), signal), false);
  assert.equal(await store.write("p", "b", 0, records(1), signal), true);
  assert.equal(await store.write("p", "b", 0, records(2), signal), false);
  assert.equal(await store.write("p", "b", 2, records(2), signal), false);
  assert.equal(await store.write("p", "b", 1, records(3), signal), true);
  assert.equal(await store.write("p", "b", 1, records(4), signal), false);
  assert.deepEqual(await store.read("p", "b", signal), {
    revision: 2,
    records: { Q1: { signature: "v1", record: { value: 3 } } }
  });
});

test("lets exactly one of several concurrent writers win", async () => {
  const store = createMemoryProgressStore();
  const results = await Promise.all([1, 2, 3].map(value => store.write("p", "b", 0, records(value), signal)));
  assert.deepEqual(results.filter(Boolean), [true]);
  assert.equal((await store.read("p", "b", signal))?.revision, 1);
});

test("keeps profiles and banks apart and returns independent copies", async () => {
  const store = createMemoryProgressStore();
  assert.equal(await store.write("a|b", "c", 0, records(1), signal), true);
  assert.equal(await store.read("a", "b|c", signal), null);
  assert.equal(await store.read("a|b", "d", signal), null);
  assert.equal(await store.read("e", "c", signal), null);

  const copy = await store.read("a|b", "c", signal);
  assert.ok(copy);
  copy.revision = 9;
  copy.records = {};
  assert.deepEqual(await store.read("a|b", "c", signal), {
    revision: 1,
    records: { Q1: { signature: "v1", record: { value: 1 } } }
  });
});
