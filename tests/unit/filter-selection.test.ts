import assert from "node:assert/strict";
import { test } from "node:test";
import { currentKey, scopedQuestions } from "../../src/client/core/queue.ts";
import { createTabView, restoreTabView } from "../../src/client/core/view-state.ts";
import { indexOf, question, testBank } from "./fakes.ts";

const questions = [
  question("L1-gen", { lecture: 1, kind: "generated" }),
  question("L2-gen", { lecture: 2, kind: "generated" }),
  question("L2-orig", { lecture: 2, kind: "original", paper: "S24", number: 1, examPage: 1 }),
  question("L3-orig", { lecture: 3, kind: "original", paper: "W23", number: 2, examPage: 2 }),
  question("L3-lec", { lecture: 3, kind: "lecture" })
];
interface Filters {
  readonly lectures: readonly string[];
  readonly origins: readonly string[];
  readonly papers: readonly string[];
}
const none: Filters = { lectures: [], origins: [], papers: [] };
const idsFor = (filters: Partial<Filters>) => scopedQuestions(questions, { ...none, ...filters }).map(q => q.id);

test("several values in one filter match any of them", () => {
  assert.deepEqual(idsFor({ lectures: ["1", "3"] }), ["L1-gen", "L3-orig", "L3-lec"]);
  assert.deepEqual(idsFor({ origins: ["original", "lecture"] }), ["L2-orig", "L3-orig", "L3-lec"]);
  assert.deepEqual(idsFor({ papers: ["S24", "W23"] }), ["L2-orig", "L3-orig"]);
});

test("different filters must all match", () => {
  assert.deepEqual(idsFor({ lectures: ["2", "3"], origins: ["original"] }), ["L2-orig", "L3-orig"]);
  assert.deepEqual(idsFor({ lectures: ["2", "3"], origins: ["original"], papers: ["W23"] }), ["L3-orig"]);
  assert.deepEqual(idsFor({ lectures: ["1"], origins: ["original"] }), []);
});

test("the session key is stable and matches the former key for zero or one value per filter", () => {
  assert.equal(currentKey({ ...createTabView(), mode: "practice" }), "practice/all/all/all");
  assert.equal(
    currentKey({ mode: "practice", lectures: ["2"], origins: ["original"], papers: ["S24"] }),
    "practice/2/original/S24"
  );
  assert.equal(
    currentKey({ mode: "practice", lectures: ["2", "3"], origins: ["original", "lecture"], papers: [] }),
    "practice/2+3/original+lecture/all"
  );
});

test("the restored filters use the same session key regardless of selection order", () => {
  const bank = indexOf({ ...testBank, questions });
  const restored = restoreTabView(
    {
      bankRevision: bank.revision,
      lectures: ["3", "1"],
      origins: ["lecture", "original"],
      papers: ["W23", "S24"]
    },
    bank
  );
  assert.equal(currentKey(restored), "practice/1+3/original+lecture/S24+W23");
});
