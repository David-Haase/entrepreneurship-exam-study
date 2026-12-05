import assert from "node:assert/strict";
import { test } from "node:test";
import { toggledChoice } from "../../src/client/core/theme.ts";
import { createPreferences } from "../../src/client/state/preferences.ts";
import { storageKeys } from "../../src/client/state/storage-keys.ts";
import { memoryStorage, testBank } from "./fakes.ts";

const keys = storageKeys("unit", testBank.id);

test("the theme defaults to the device setting and an unknown stored value falls back to it", () => {
  const { local } = memoryStorage();
  assert.equal(createPreferences(local, keys).get("theme"), "system");
  local.items.set(keys.preferences.theme, "sepia");
  assert.equal(createPreferences(local, keys).get("theme"), "system");
});

test("the header button flips the shown theme and returns to the device setting instead of pinning it", () => {
  assert.equal(toggledChoice("system", false), "dark");
  assert.equal(toggledChoice("dark", false), "system");
  assert.equal(toggledChoice("system", true), "light");
  assert.equal(toggledChoice("light", true), "system");
  assert.equal(toggledChoice("light", false), "dark");
  assert.equal(toggledChoice("dark", true), "light");
});
