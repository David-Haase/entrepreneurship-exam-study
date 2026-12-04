import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldOpenFirstRunTour } from "../../src/client/core/view-state.ts";
import { createBankLoader } from "../../src/client/state/bank-loader.ts";
import { createDeviceKey } from "../../src/client/state/device-key.ts";
import type { Http, HttpResponse } from "../../src/client/state/ports.ts";
import { createPreferences } from "../../src/client/state/preferences.ts";
import { classifyStorageChange, clearAppKeys, storageKeys } from "../../src/client/state/storage-keys.ts";
import { err, ok, type Result } from "../../src/shared/decode.ts";
import { memoryStorage, question, testBank } from "./fakes.ts";

const keys = storageKeys("tum-entrepreneurship", testBank.id);

test("clearAppKeys wipes every app-prefixed key from both local and session storage while keeping foreign keys", () => {
  const { local, session, storage } = memoryStorage();
  local.items.set(keys.device, "a".repeat(64));
  local.items.set(keys.customBank, "{}");
  local.items.set(keys.preferences.shortcuts, "false");
  local.items.set("tum-entrepreneurship-retired-legacy-key", "old");
  local.items.set("other-app-key", "keep-local");
  session.items.set("tum-entrepreneurship-study-profile-v2/abc/unit-bank", "{}");
  session.items.set("tum-entrepreneurship-study-profile-v2/abc/unit-bank/pending-progress", "{}");
  session.items.set("other-session-key", "keep-session");

  const cleared = clearAppKeys(storage, keys.prefix);
  assert.equal(cleared.ok, true);
  assert.deepEqual([...local.items.entries()], [["other-app-key", "keep-local"]]);
  assert.deepEqual([...session.items.entries()], [["other-session-key", "keep-session"]]);
});

test("createDeviceKey.replace clears all app keys in both storages before writing a fresh key", () => {
  const { local, session, storage } = memoryStorage();
  let counter = 0;
  const random = { hex: () => String(++counter).repeat(64).slice(0, 64) };
  const device = createDeviceKey(storage, keys, random);

  device.connect("https://study.example/");
  const firstKey = device.key();
  local.items.set(keys.preferences.tourSeen, "seen");
  local.items.set("tum-entrepreneurship-old-key", "stale");
  local.items.set("foreign-key", "keep");
  session.items.set("tum-entrepreneurship-tab-view", "view");

  assert.equal(device.replace(), true);
  assert.notEqual(device.key(), firstKey);
  assert.deepEqual([...local.items.keys()].sort(), ["foreign-key", keys.device]);
  assert.equal(local.items.get(keys.device), device.key());
  assert.deepEqual([...session.items.keys()], []);

  local.failing = true;
  assert.equal(device.replace(), false);
});

test("shouldOpenFirstRunTour suppresses the tour when opened with an invalid resume link", () => {
  assert.equal(
    shouldOpenFirstRunTour({ hasQuestions: true, tourWasOpened: false, tourSeen: false, hasInvalidResumeLink: false }),
    true
  );
  assert.equal(
    shouldOpenFirstRunTour({ hasQuestions: true, tourWasOpened: false, tourSeen: false, hasInvalidResumeLink: true }),
    false
  );
  assert.equal(
    shouldOpenFirstRunTour({ hasQuestions: true, tourWasOpened: false, tourSeen: true, hasInvalidResumeLink: false }),
    false
  );
  assert.equal(
    shouldOpenFirstRunTour({ hasQuestions: false, tourWasOpened: false, tourSeen: false, hasInvalidResumeLink: false }),
    false
  );
});

test("null storage key classifies as cleared and preferences.resetFromStorage restores every default", () => {
  const { local } = memoryStorage();
  const profile = keys.profile("a".repeat(64), testBank.id);
  assert.deepEqual(classifyStorageChange(keys, null, profile), { kind: "cleared" });

  const prefs = createPreferences(local, keys);
  prefs.set("sidebarCollapsed", true);
  prefs.set("shortcuts", false);
  prefs.set("questionOrder", "shuffle");
  prefs.set("tourSeen", true);
  prefs.resetFromStorage();

  assert.equal(prefs.get("sidebarCollapsed"), false);
  assert.equal(prefs.get("shortcuts"), true);
  assert.equal(prefs.get("questionOrder"), "slide");
  assert.equal(prefs.get("tourSeen"), false);
});

test("createBankLoader keeps the latest loadInitial result when an older slower fetch finishes later", async () => {
  const { local } = memoryStorage();
  const pending: ((result: Result<HttpResponse, { message: string }>) => void)[] = [];
  const http: Http = {
    send: url => {
      if (url.endsWith("variants_patch.json")) return Promise.resolve(err({ message: "no variants" }));
      return new Promise(resolve => {
        pending.push(resolve);
      });
    }
  };
  const loader = createBankLoader({
    http,
    local,
    keys,
    embedded: testBank,
    pageUrl: () => "https://study.example/"
  });

  const olderBank = { ...testBank, revision: "rev-old", questions: [question("Q-OLD")] };
  const newerBank = { ...testBank, revision: "rev-new", questions: [question("Q-NEW")] };
  const firstLoad = loader.loadInitial();
  const secondLoad = loader.loadInitial();

  const resolveResponse = (index: number, body: unknown) => {
    const resolver = pending[index];
    assert.ok(resolver);
    resolver(ok({ ok: true, status: 200, json: () => Promise.resolve(ok(body)) }));
  };
  resolveResponse(1, newerBank);
  await secondLoad;
  resolveResponse(0, olderBank);
  await firstLoad;

  assert.equal(loader.defaults().bank.revision, "rev-new");
});
