import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlan } from "../demo/schedule.ts";

test("morning demos include today's activity once there is time for a study session and paper", () => {
  const input = { seed: 14, days: 12, lectures: ["1", "2", "3"], papers: ["W24"], latestPapers: ["S26"] };
  for (const [hour, expected] of [
    [7, "2026-12-11"],
    [9, "2026-12-12"]
  ] as const) {
    const now = new Date(2026, 11, 12, hour, 20).getTime();
    const last = createPlan({ ...input, now }).at(-1);
    assert.equal(last?.day, expected);
    const session = last.sessions.at(-1);
    assert.ok(session && session.at < now);
    assert.ok(session.steps.some(step => typeof step === "object" && "count" in step && step.count > 0));
  }
});
