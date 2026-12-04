import assert from "node:assert/strict";
import { test } from "node:test";
import { currentKey } from "../../src/client/core/queue.ts";
import { defaultReviewSettings, defaultSamplingPreferences } from "../../src/client/core/records.ts";
import { advance, prepareStudy } from "../../src/client/core/session.ts";
import type { StudyState } from "../../src/client/core/types.ts";
import { createTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question } from "./fakes.ts";

const day = "2026-12-01";
const due = { firstSeen: "2026-11-25", due: day };
const env = { preciseNow: () => 1000, writerId: "tab-1", random: () => 0 };

function practice(ids: readonly string[], records: StudyState["records"]) {
  const bank = indexOf({ schemaVersion: 1, id: "pause-bank", questions: ids.map(id => question(id)) });
  const study = { ...createTabView(), day, reviewSettings: defaultReviewSettings, records };
  const show = (reviewsPaused: boolean) =>
    prepareStudy(study, bank, {
      sampling: defaultSamplingPreferences(),
      questionOrder: "slide",
      reviewsPaused,
      env,
      preview: false
    });
  return { bank, study, show };
}

test("Practice still serves a queued retry when scheduled reviews are paused", () => {
  const { bank, study, show } = practice(["Requested", "Retry"], {
    Requested: { ...due, due: "2026-12-03", reviewRequestedAt: 50 },
    Retry: { firstSeen: day, due: "2026-12-03" }
  });
  assert.equal(show(false)?.canonical.id, "Requested");
  const session = study.sessions[currentKey(study)];
  assert.ok(session);
  session.items.push({ id: "Retry", retry: true });

  const retry = show(true);
  assert.equal(retry?.canonical.id, "Retry");
  assert.ok(retry.context.kind === "session" && retry.context.entry.retry);
  advance(session, study, bank, env);
  assert.equal(show(true), null);
  assert.equal(show(false)?.canonical.id, "Requested");
});

test("resuming mixes the deferred reviews with the remaining new cards", () => {
  const { bank, study, show } = practice(["Due1", "Due2", "New1", "New2", "New3"], { Due1: due, Due2: due });
  assert.equal(show(true)?.canonical.id, "New1");
  const session = study.sessions[currentKey(study)];
  assert.ok(session);
  study.records["New1"] = { firstSeen: day, due: "2026-12-03" };
  advance(session, study, bank, env);
  assert.equal(show(true)?.canonical.id, "New2");
  assert.equal(show(false)?.canonical.id, "Due1");
  study.records["Due1"] = { ...due, lastReviewed: day };
  advance(session, study, bank, env);
  assert.equal(show(false)?.canonical.id, "New2");
});
