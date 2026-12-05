import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTheme, themeChoices, toggledChoice } from "../../src/client/core/theme.ts";
import { createPreferences } from "../../src/client/state/preferences.ts";
import { classifyStorageChange, storageKeys } from "../../src/client/state/storage-keys.ts";
import { memoryStorage, testBank } from "./fakes.ts";

const keys = storageKeys("unit", testBank.id);

test("an explicit theme wins and only the system choice follows the device", () => {
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
});

test("the theme defaults to the device setting and an unknown stored value falls back to it", () => {
  const { local } = memoryStorage();
  assert.equal(createPreferences(local, keys).get("theme"), "system");
  for (const stored of ["", "Dark", "sepia", "true"]) {
    local.items.set(keys.preferences.theme, stored);
    assert.equal(createPreferences(local, keys).get("theme"), "system", `stored value "${stored}"`);
  }
});

test("an explicit theme is stored, choosing the device setting removes it, and other tabs are told", () => {
  const { local } = memoryStorage();
  const prefs = createPreferences(local, keys);
  for (const choice of themeChoices.filter(theme => theme !== "system")) {
    prefs.set("theme", choice);
    assert.equal(local.items.get(keys.preferences.theme), choice);
    assert.equal(createPreferences(local, keys).get("theme"), choice);
  }
  prefs.set("theme", "system");
  assert.equal(local.items.has(keys.preferences.theme), false);
  assert.deepEqual(classifyStorageChange(keys, keys.preferences.theme, null), { kind: "preference", name: "theme" });
  prefs.receive("theme", "dark");
  assert.equal(prefs.get("theme"), "dark");
  prefs.receive("theme", null);
  assert.equal(prefs.get("theme"), "system");
});

test("the header button flips the shown theme and returns to the device setting instead of pinning it", () => {
  // Device light: system -> dark (stored) -> system (not stored as "light").
  assert.equal(toggledChoice("system", false), "dark");
  assert.equal(toggledChoice("dark", false), "system");
  // Device dark mirrors it.
  assert.equal(toggledChoice("system", true), "light");
  assert.equal(toggledChoice("light", true), "system");
  // A choice made in Settings that matches the device still flips to the other theme.
  assert.equal(toggledChoice("light", false), "dark");
  assert.equal(toggledChoice("dark", true), "light");
});

test("the button decides from the theme shown now, so a device change cannot undo a saved choice", () => {
  // Saved "dark" while the device was light, then the device turns dark: the page stays dark and the next
  // click goes to light, which differs from the device, so it is stored.
  assert.equal(resolveTheme("dark", true), "dark");
  assert.equal(toggledChoice("dark", true), "light");
});
