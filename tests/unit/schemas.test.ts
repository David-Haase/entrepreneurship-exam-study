import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeBank, decodeVariants, safeRelativePath } from "../../src/client/core/bank-schema.ts";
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
import { decodeProgressDocument, decodeSamplingPreferences } from "../../src/shared/progress.ts";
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
  { schemaVersion: 1, id: "x", questions: [{}] },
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
  for (const value of [
    null,
    [],
    "x",
    { records: [] },
    { records: { Q1: null } },
    { reviewSettings: "bad" },
    { questionSignatures: { Q1: 1 } }
  ])
    assert.equal(decodeStoredProgress(value).ok, false, JSON.stringify(value));
  const valid = decodeStoredProgress({ records: { Q1: { due: "nonsense" } }, bankRevision: "r" });
  assert.equal(valid.ok, true);
});

test("backup import keeps a valid settings section when the other would make sync fail", () => {
  const reviewSettings = { mode: "fixed", days: 7, retry: false, updatedAt: 10 };
  const sampling = { sampling: { enabled: false, updatedAt: 11 }, examSamples: { enabled: true, updatedAt: 0 } };
  const records = { Q1: { signature: "v1", record: { parked: true } } };
  const backup = { schemaVersion: 1, bank: testBank.id, records };
  const doc = { revision: 1, records, sampling };
  assert.equal(decodeProgressDocument(doc).ok, true);
  assert.equal(
    decodeProgressDocument({ ...doc, sampling: { ...sampling, startSample: { number: 12, updatedAt: 13 } } }).ok,
    true
  );
  for (const [invalidSettings, recoveredSettings] of [
    [{ reviewSettings: { ...reviewSettings, updatedAt: 0 }, sampling }, { sampling }],
    [{ preferences: { includeHistorical: { value: "false", updatedAt: 3 } }, sampling }, { sampling }],
    [{ reviewSettings, sampling: { sampling: sampling.sampling } }, { reviewSettings }],
    [{ reviewSettings, sampling: { ...sampling, startSample: { number: 0, updatedAt: 13 } } }, { reviewSettings }]
  ]) {
    assert.equal(decodeProgressDocument({ revision: 1, records, ...invalidSettings }).ok, false);
    assert.deepEqual(decodeProgressFile({ ...backup, ...invalidSettings }, testBank.id), {
      ok: true,
      value: { ...backup, ...recoveredSettings }
    });
  }
});

test("local sampling recovery keeps a valid preference when another preference is malformed", () => {
  const examSamples = { enabled: false, updatedAt: 12 };
  assert.deepEqual(
    decodeSamplingPreferences({ sampling: { enabled: true, updatedAt: 0, extra: true }, examSamples, extra: true }),
    { examSamples }
  );
});

test("bank import rejects question IDs the progress API cannot store", () => {
  for (const id of ["@study/custom-card", "constructor", "Q\n1", "x".repeat(257)]) {
    assert.equal(decodeBank({ ...testBank, questions: [question(id)] }).ok, false, JSON.stringify(id));
  }
});

test("decodeBank keeps input identity on valid banks and strictly rejects unknown fields", () => {
  const bankWithRelated = {
    ...testBank,
    questions: [question("Q1", { relatedOriginals: ["W24-1"] }), question("Q2")]
  };
  const decoded = decodeBank(bankWithRelated);
  assert.ok(decoded.ok);
  assert.equal(decoded.value, bankWithRelated);

  assert.deepEqual(decodeBank({ ...testBank, unknownField: [1, 2] }), {
    ok: false,
    error: { kind: "shape", path: "", message: 'Unexpected bank field "unknownField".' }
  });
  assert.deepEqual(decodeBank({ ...testBank, title: "Moved to course.json" }), {
    ok: false,
    error: { kind: "shape", path: "", message: 'Unexpected bank field "title".' }
  });
  assert.deepEqual(decodeBank({ ...testBank, questions: [{ ...question("Q1"), disputed: true }] }), {
    ok: false,
    error: { kind: "shape", path: "", message: 'Q1: unexpected field "disputed".' }
  });
  assert.deepEqual(
    decodeBank({
      ...testBank,
      questions: [{ ...question("Q1"), additionalSlideSources: [{ lecture: 1, page: 2, extra: true }] }]
    }),
    {
      ok: false,
      error: {
        kind: "shape",
        path: "",
        message: "Q1: additionalSlideSources entries need lecture, page, and optional title."
      }
    }
  );
});

test("the bank decoder accepts only IDs that fit a sync progress slot", () => {
  for (const id of ["a".repeat(256), "漢".repeat(236)]) {
    assert.equal(decodeBank({ ...testBank, id }).ok, true);
  }
  for (const id of ["a".repeat(257), "漢".repeat(237), "bad\u0000id", "\ud800"]) {
    assert.equal(decodeBank({ ...testBank, id }).ok, false, JSON.stringify(id));
  }
});

test("safeRelativePath rejects traversal, absolute, Windows, encoded and empty segments", () => {
  for (const bad of ["", "..", "../a.pdf", "a/../b.png", "/x.png", "a\\b.png", "c:x.png", "%2e%2e/x.png", "a//b.png"])
    assert.equal(safeRelativePath(bad), false, bad);
  assert.equal(safeRelativePath("assets/fig-1.png"), true);
});

test("bank problems keep the messages the import shows", () => {
  const cases: [unknown, string][] = [
    [{ ...testBank, schemaVersion: 2 }, "Unsupported schemaVersion; expected 1."],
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
    [{ ...testBank, revision: 123 }, "revision must be a string."],
    [{ ...testBank, questions: [{ ...question("Q1"), selfAssess: "yes" }] }, "Q1: selfAssess must be a boolean."],
    [{ ...testBank, questions: [{ ...question("Q1"), ungraded: 1 }] }, "Q1: ungraded must be a boolean."],
    [
      { ...testBank, questions: [{ ...question("Q1"), relatedOriginals: [""] }] },
      "Q1: relatedOriginals must be an array of question ids."
    ]
  ];
  for (const [value, message] of cases)
    assert.deepEqual(decodeBank(value), { ok: false, error: { kind: "shape", path: "", message } });
});

test("eligible cards accept different numbers of consecutively numbered samples", () => {
  const sample = (id: string) => ({ id, stem: "S", explanation: "E", options: ["a", "b", "c", "d"], answer: 1 });
  for (const count of [1, 2, 4, 11]) {
    const samples = Array.from({ length: count }, (_, index) => sample(`v${String(index + 2)}`));
    const valid = decodeVariants({ Q1: samples }, testBank);
    assert.ok(valid.ok);
    assert.deepEqual(valid.value.get("Q1"), samples);
  }
  assert.deepEqual(decodeVariants({ Q1: [sample("v2"), sample("v4")] }, testBank), {
    ok: false,
    error: { kind: "shape", path: "Q1", message: "Q1 needs a complete v3 sample." }
  });
  assert.deepEqual(decodeVariants({ Q9: [sample("v2"), sample("v3")] }, testBank), {
    ok: false,
    error: { kind: "shape", path: "Q9", message: "Q9 is ineligible for scenario samples." }
  });
  const ungradedBank = { ...testBank, questions: [question("Q1", { ungraded: true })] };
  assert.equal(decodeVariants({ Q1: [sample("v2"), sample("v3")] }, ungradedBank).ok, false);
  const recordingBank = {
    ...testBank,
    questions: [question("Q1", { kind: "recording", page: 1, transcript: { start: 10, end: 20 } })]
  };
  assert.equal(decodeVariants({ Q1: [sample("v2"), sample("v3")] }, recordingBank).ok, false);
});

test("parseJson reports the parser's message instead of throwing", () => {
  assert.deepEqual(parseJson('{"a":1}'), { ok: true, value: { a: 1 } });
  const broken = parseJson("{");
  assert.equal(broken.ok, false);
  assert.equal(broken.error.kind, "syntax");
});

test("restoreTabView requires matching bankRevision even on the course bank and falls back per invalid field", () => {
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
      lectures: ["999"],
      origins: ["bogus"],
      papers: "S24",
      historySort: "bogus",
      parkedSort: "oldest",
      sessions: { "practice/all/all/all": session, "practice/1/all/all": { ...session, index: "0" }, other: session }
    },
    bank
  );
  assert.equal(view.mode, "history");
  assert.deepEqual(view.lectures, []);
  assert.deepEqual(view.origins, []);
  assert.deepEqual(view.papers, []);
  assert.equal(view.historySort, "recent");
  assert.equal(view.parkedSort, "oldest");
  assert.deepEqual(Object.keys(view.sessions), ["practice/all/all/all"]);

  const stale = restoreTabView(
    { bankRevision: "old", mode: "history", lectures: ["1"], sessions: { "practice/all/all/all": session } },
    bank
  );
  assert.equal(stale.mode, "practice");
  assert.deepEqual(stale.lectures, []);
  assert.deepEqual(stale.sessions, {});
});

test("restoreTabView ignores Object.prototype keys in drafts and pendingPeeks", () => {
  const bank = indexOf();
  assert.equal(Object.getPrototypeOf(bank.signatures), null);
  const hostile = JSON.parse(
    JSON.stringify({
      bankRevision: bank.revision,
      drafts: { toString: { text: "x" }, __proto__: { text: "y" } },
      pendingPeeks: { toString: true, __proto__: true },
      questionSignatures: {}
    })
  ) as unknown;
  const view = restoreTabView(hostile, bank);
  assert.deepEqual(Object.keys(view.drafts), []);
  assert.deepEqual(Object.keys(view.pendingPeeks), []);
  assert.equal(({} as Record<string, unknown>)["text"], undefined);
});
