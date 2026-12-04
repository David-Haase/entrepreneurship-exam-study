import assert from "node:assert/strict";
import { test } from "node:test";
import { bankIdentity, encodeStorageId, stableStringify } from "../../src/client/core/fingerprint.ts";

test("stableStringify sorts keys at every depth and keeps array order", () => {
  assert.equal(stableStringify({ b: [{ d: 1, c: 2 }, 0], a: "x" }), '{"a":"x","b":[{"c":2,"d":1},0]}');
});

test("bankIdentity prefixes the hash with the id, made safe for storage keys", () => {
  assert.match(bankIdentity({ id: "a b/c" }), /^a_b_c-[0-9a-f]+$/);
});

test("encodeStorageId writes each UTF-16 code unit as four hex digits", () => {
  assert.equal(encodeStorageId("aé"), "006100e9");
});
