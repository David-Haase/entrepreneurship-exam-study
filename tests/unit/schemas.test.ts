import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeBank,
  decodeVariants,
  safeRelativePath,
  withCompatibleEmbeddedFigures
} from "../../src/client/core/bank-schema.ts";
import { decodeProgressFile, decodeStoredProgress } from "../../src/client/core/progress-data.ts";
import { restoreTabView } from "../../src/client/core/view-state.ts";
import { decodeCourseMeta } from "../../src/shared/course.ts";
import {
  array,
  decodeJson,
  guardBy,
  integer,
  nullable,
  object,
  optional,
  parseJson,
  record,
  refine,
  text
} from "../../src/shared/decode.ts";
import { decodeProgressDocument } from "../../src/shared/progress.ts";
import { indexOf, question, testBank } from "./fakes.ts";

/** Shapes a hostile or broken storage entry, response or file can have. */
const malformed: unknown[] = [
  undefined,
  null,
  0,
  Number.NaN,
  "",
  "text",
  true,
  [],
  [null],
  {},
  { records: null },
  { records: [] },
  { records: { Q1: null } },
  { records: "Q1" },
  { questions: null },
  { questions: [null, 1, "x"] },
  { schemaVersion: 1, id: "x", title: "x", questions: [{}] },
  { revision: "1", records: {} },
  { sessions: { "practice/all/all/all": { items: [{ id: 1 }], index: -1 } } },
  { drafts: { Q1: 5 }, pendingPeeks: null, questionSignatures: "x" },
  { __proto__: { records: {} } },
  JSON.parse('{"__proto__": {"polluted": true}, "records": {"__proto__": {"recallAttempts": 1}}}') as unknown
];

test("every decoder answers malformed input with a value, never an exception", () => {
  const bank = indexOf();
  for (const value of malformed) {
    assert.doesNotThrow(
      () => {
        decodeBank(value);
        decodeBank(withCompatibleEmbeddedFigures(value, testBank));
        decodeVariants(value, testBank);
        decodeStoredProgress(value);
        decodeProgressDocument(value);
        decodeProgressFile(value, testBank.id);
        decodeCourseMeta(value);
        restoreTabView(value, bank);
      },
      value === undefined ? "undefined" : JSON.stringify(value)
    );
  }
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);
});

test("shared decoder combinators report exact paths, syntax vs shape, extra keep/reject, and guardBy identity", () => {
  const schema = object(
    {
      version: refine(integer, n => n === 1, "expected 1"),
      flag: optional(text),
      note: nullable(text),
      counts: record(refine(integer, n => n >= 0, "must be non-negative")),
      questions: array(object({ options: array(text) }, { extra: "reject" }))
    },
    { extra: "reject" }
  );

  const syntax = decodeJson("{", schema);
  assert.equal(syntax.ok, false);
  assert.equal(syntax.error.kind, "syntax");

  const nested = schema({
    version: 1,
    note: null,
    counts: { one: 1 },
    questions: [{ options: ["ok"] }, { options: ["ok"] }, { options: ["ok"] }, { options: ["ok", 42] }]
  });
  assert.deepEqual(nested, {
    ok: false,
    error: { kind: "shape", path: "questions[3].options[1]", message: "expected a string" }
  });

  const extra = schema({ version: 1, note: null, counts: {}, questions: [], stray: true });
  assert.equal(extra.ok, false);
  assert.equal(extra.error.kind, "shape");
  assert.equal(extra.error.path, "stray");
  assert.match(extra.error.message, /stray/);

  const kept = object(
    { known: text },
    { extra: "keep" }
  )(JSON.parse('{"known":"ok","extra":42,"__proto__":{"polluted":true}}') as unknown);
  assert.ok(kept.ok);
  assert.equal(kept.value.known, "ok");
  assert.equal((kept.value as Record<string, unknown>)["extra"], 42);
  assert.equal(({} as Record<string, unknown>)["polluted"], undefined);

  const original = { version: 1 };
  const guarded = guardBy<typeof original>(value => (value === original ? null : "mismatch"))(original);
  assert.ok(guarded.ok);
  assert.equal(guarded.value, original);
});

test("broken stored progress is rejected as a whole, so the store can refuse to overwrite it", () => {
  for (const value of [null, [], "x", { records: [] }, { records: { Q1: null } }, { questionSignatures: { Q1: 1 } }])
    assert.equal(decodeStoredProgress(value).ok, false, JSON.stringify(value));
  const valid = decodeStoredProgress({ records: { Q1: { due: "nonsense" } }, bankRevision: "r" });
  assert.equal(valid.ok, true);
});

test("a valid bank decodes to the very object it was given, so its fingerprint covers every field", () => {
  const bank = { ...testBank, unknownField: [1, 2] };
  const decoded = decodeBank(bank);
  assert.ok(decoded.ok);
  assert.equal(decoded.value, bank);
  assert.deepEqual(withCompatibleEmbeddedFigures(testBank, testBank), { ...testBank, figureFallbacks: {} });
});

test("safeRelativePath rejects traversal, absolute, Windows, encoded and empty segments", () => {
  for (const bad of ["", "..", "../a.pdf", "a/../b.png", "/x.png", "a\\b.png", "c:x.png", "%2e%2e/x.png", "a//b.png"])
    assert.equal(safeRelativePath(bad), false, bad);
  assert.equal(safeRelativePath("assets/fig-1.png"), true);
});

test("bank problems keep the messages the import shows", () => {
  const cases: [unknown, string][] = [
    [{ ...testBank, schemaVersion: 2 }, "Unsupported schemaVersion; expected 1."],
    [{ ...testBank, examDate: "2026-02-30" }, "examDate must be a real calendar date in YYYY-MM-DD format."],
    [
      { ...testBank, sourceFiles: { slides: { 1: "../x.pdf" } } },
      "sourceFiles.slides must map ids to safe relative paths."
    ],
    [{ ...testBank, questions: [question("Q1"), question("Q1")] }, "Question ids must be non-empty and unique (Q1)."],
    [
      { ...testBank, questions: [question("Q1", { options: ["a", "b"] })] },
      "Q1: generated questions require four options."
    ],
    [
      { ...testBank, questions: [question("Q1", { kind: "lecture", options: [], answer: null })] },
      "Q1: free response needs lecture kind, answer:null and selfAssess:true."
    ],
    [
      { ...testBank, questions: [question("Q1", { answer: 4 })] },
      "Q1: answer must be null or a valid zero-based option index."
    ],
    [
      { ...testBank, questions: [question("Q1", { figure: "a/../b.png" })] },
      "Q1: figure must be a safe relative path."
    ],
    [{ ...testBank, questions: [{ ...question("Q1"), kind: ["lecture"] }] }, "Q1: invalid kind."],
    [
      { ...testBank, preservedProgressSignatures: { a: 1 } },
      "preservedProgressSignatures must map signatures to strings."
    ],
    [{ ...testBank, revision: 123 }, "revision must be a string."],
    [{ ...testBank, questions: [{ ...question("Q1"), selfAssess: "yes" }] }, "Q1: selfAssess must be a boolean."],
    [{ ...testBank, questions: [{ ...question("Q1"), ungraded: 1 }] }, "Q1: ungraded must be a boolean."],
    [{ ...testBank, questions: [{ ...question("Q1"), disputed: "true" }] }, "Q1: disputed must be a boolean."]
  ];
  for (const [value, message] of cases)
    assert.deepEqual(decodeBank(value), { ok: false, error: { kind: "shape", path: "", message } });
});

test("withCompatibleEmbeddedFigures preserves invalid figureFallbacks for decodeBank to reject", () => {
  const hash = "a".repeat(64);
  const validFallback = { path: "assets/fig.png", figureRevision: hash, data: "data:image/png;base64,AAAA" };
  const embedded = {
    ...testBank,
    questions: [question("Q1", { figure: "assets/fig.png", figureRevision: hash })],
    figureFallbacks: { Q1: validFallback }
  };
  for (const bad of ["bad", [], 123, null]) {
    const candidate = { ...embedded, figureFallbacks: bad };
    assert.deepEqual(decodeBank(withCompatibleEmbeddedFigures(candidate, embedded)), {
      ok: false,
      error: { kind: "shape", path: "", message: "figureFallbacks must map question ids to inline images." }
    });
  }
  const badEntry = { ...embedded, figureFallbacks: { Q1: "bad" } };
  assert.deepEqual(decodeBank(withCompatibleEmbeddedFigures(badEntry, embedded)), {
    ok: false,
    error: { kind: "shape", path: "", message: "figureFallbacks contains an invalid path or image." }
  });
});

test("scenario samples need exactly v2 and v3 for an eligible non-disputed question", () => {
  const sample = (id: string) => ({ id, stem: "S", explanation: "E", options: ["a", "b", "c", "d"], answer: 1 });
  const good = decodeVariants({ Q1: [sample("v2"), sample("v3")] }, testBank);
  assert.ok(good.ok);
  assert.equal(good.value.get("Q1")?.length, 2);
  assert.deepEqual(decodeVariants({ Q1: [sample("v2")] }, testBank), {
    ok: false,
    error: { kind: "shape", path: "Q1", message: "Q1 needs complete v2 and v3 samples." }
  });
  assert.deepEqual(decodeVariants({ Q9: [sample("v2"), sample("v3")] }, testBank), {
    ok: false,
    error: { kind: "shape", path: "Q9", message: "Q9 is ineligible for scenario samples." }
  });
  const disputedBank = { ...testBank, questions: [question("Q1", { disputed: true })] };
  assert.equal(decodeVariants({ Q1: [sample("v2"), sample("v3")] }, disputedBank).ok, false);
});

test("parseJson reports the parser's message instead of throwing", () => {
  assert.deepEqual(parseJson('{"a":1}'), { ok: true, value: { a: 1 } });
  const broken = parseJson("{");
  assert.equal(broken.ok, false);
  assert.equal(broken.error.kind, "syntax");
});

test("a tab view keeps valid queues of the same revision and falls back per invalid field", () => {
  const bank = indexOf();
  const session = {
    items: [{ id: "Q1", retry: false, optionOrder: [2, 0, 1, 3] }],
    index: 0,
    selected: null,
    feedback: null
  };
  const view = restoreTabView(
    {
      bankRevision: bank.revision,
      mode: "history",
      lecture: "999",
      origin: "bogus",
      questionOrder: "shuffle",
      historySort: "bogus",
      parkedSort: "oldest",
      sessions: { "practice/all/all/all": session, "practice/1/all/all": { ...session, index: "0" }, other: session }
    },
    bank
  );
  assert.equal(view.mode, "history");
  assert.equal(view.lecture, "all");
  assert.equal(view.origin, "all");
  assert.equal(view.questionOrder, "shuffle");
  assert.equal(view.historySort, "recent");
  assert.equal(view.parkedSort, "oldest");
  assert.deepEqual(Object.keys(view.sessions), ["practice/all/all/all"]);
  assert.deepEqual(
    restoreTabView({ bankRevision: "old", sessions: { "practice/all/all/all": session } }, bank).sessions,
    {}
  );
});

test("restoreTabView ignores Object.prototype keys in drafts and pendingPeeks", () => {
  const bank = indexOf();
  assert.equal(Object.getPrototypeOf(bank.signatures), null);
  const hostile = JSON.parse(
    '{"drafts":{"toString":{"text":"x"},"__proto__":{"text":"y"}},"pendingPeeks":{"toString":true,"__proto__":true},"questionSignatures":{}}'
  ) as unknown;
  const view = restoreTabView(hostile, bank);
  assert.deepEqual(Object.keys(view.drafts), []);
  assert.deepEqual(Object.keys(view.pendingPeeks), []);
  assert.equal(({} as Record<string, unknown>)["text"], undefined);
});
