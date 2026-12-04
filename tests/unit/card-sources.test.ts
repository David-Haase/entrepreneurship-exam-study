import assert from "node:assert/strict";
import { test } from "node:test";
import type { Variants } from "../../src/client/core/bank-schema.ts";
import { explanationForDisplay, shuffleOptionOrder, studySampleNumber } from "../../src/client/core/card.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { defaultSamplingPreferences } from "../../src/client/core/records.ts";
import { primarySlide, resolveCitations, slidePreviewAsset } from "../../src/client/core/sources.ts";
import type { Bank, ScenarioSample, Session, SessionItem } from "../../src/client/core/types.ts";
import { question } from "./fakes.ts";

const sampleCourse: CourseLabels = {
  lectureNames: { "1": "Introduction", "2": "Opportunity" },
  nameOnlyLectures: [0],
  paperNames: { S24: "Summer 2024" }
};

const variantPair: readonly ScenarioSample[] = [
  { id: "v2", stem: "V2 stem", explanation: "V2 exp", options: ["A", "B", "C", "D"], answer: 1 },
  { id: "v3", stem: "V3 stem", explanation: "V3 exp", options: ["A", "B", "C", "D"], answer: 2 }
];

test("shuffleOptionOrder returns a permutation keeping All/None of the above last with exact unpinned - 1 random calls", () => {
  const options = ["First", "All of the above", "Second", "None of the above are true", "Third"];
  let calls = 0;
  const order = shuffleOptionOrder(options, () => {
    calls += 1;
    return 0;
  });
  assert.equal(calls, 2);
  assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual(order.slice(-2), [1, 3]);
});

test("explanationForDisplay renumbers Option references and course-specific phrasing", () => {
  const order = [2, 0, 3, 1];
  const generic = explanationForDisplay(
    { id: "G1", explanation: "Option A is wrong, while options B and C differ from option D." },
    order
  );
  assert.equal(generic, "Option 2 is wrong, while options 4 and 1 differ from option 3.");

  const w23 = explanationForDisplay(
    { id: "W23-24", explanation: "There is novelty in C and B captures the three activities." },
    order
  );
  assert.equal(w23, "There is novelty in option 1 and Option 4 captures the three activities.");

  const s25 = explanationForDisplay({ id: "S25-1", explanation: "Both B and C are supported." }, order);
  assert.equal(s25, "Both options 4 and 1 are supported.");
});

test("studySampleNumber rotates 1-2-3-1 by recallCorrect, returns 0 when ineligible/off/preview, and resets optionOrder across variants", () => {
  const q = question("Q1");
  const variants: Variants = new Map([["Q1", variantPair]]);
  const sampling = defaultSamplingPreferences();
  const makeSession = (entry: SessionItem): Session => ({ items: [entry], index: 0, selected: null, feedback: null });

  const numbers = [0, 1, 2, 3].map(recallCorrect => {
    const entry: SessionItem = { id: "Q1", retry: false };
    return studySampleNumber(q, {
      mode: "practice",
      session: makeSession(entry),
      entry,
      record: { recallCorrect },
      variants,
      sampling,
      preview: false
    });
  });
  assert.deepEqual(numbers, [1, 2, 3, 1]);

  const previewEntry: SessionItem = { id: "Q1", retry: false };
  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session: makeSession(previewEntry),
      entry: previewEntry,
      record: undefined,
      variants,
      sampling,
      preview: true
    }),
    0
  );
  assert.equal(previewEntry.sampleNumber, undefined);

  const variantEntry: SessionItem = { id: "Q1", retry: false, sampleNumber: 2, optionOrder: [3, 2, 1, 0] };
  const offSampling = { sampling: { enabled: false, updatedAt: 1 }, examSamples: { enabled: true, updatedAt: 0 } };
  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session: makeSession(variantEntry),
      entry: variantEntry,
      record: { recallCorrect: 1 },
      variants,
      sampling: offSampling,
      preview: false
    }),
    0
  );
  assert.equal(variantEntry.optionOrder, undefined);

  const sampleOneEntry: SessionItem = { id: "Q1", retry: false, sampleNumber: 1, optionOrder: [1, 0, 2, 3] };
  studySampleNumber(q, {
    mode: "practice",
    session: makeSession(sampleOneEntry),
    entry: sampleOneEntry,
    record: undefined,
    variants,
    sampling: offSampling,
    preview: false
  });
  assert.deepEqual(sampleOneEntry.optionOrder, [1, 0, 2, 3]);
});

test("studySampleNumber keeps sampleNumber 0 when sampling turns off then back on", () => {
  const q = question("Q1");
  const variants: Variants = new Map([["Q1", variantPair]]);
  const sampling = defaultSamplingPreferences();
  const offSampling = { sampling: { enabled: false, updatedAt: 1 }, examSamples: { enabled: true, updatedAt: 0 } };
  const entry: SessionItem = { id: "Q1", retry: false, optionOrder: [2, 1, 0, 3] };
  const session: Session = { items: [entry], index: 0, selected: null, feedback: null };

  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session,
      entry,
      record: { recallCorrect: 1 },
      variants,
      sampling: offSampling,
      preview: false
    }),
    0
  );
  assert.equal(entry.sampleNumber, 0);
  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session,
      entry,
      record: { recallCorrect: 1 },
      variants,
      sampling,
      preview: false
    }),
    0
  );
  assert.deepEqual(entry.optionOrder, [2, 1, 0, 3]);
});

test("resolveCitations follows lecture -> prompt -> additional precedence, omits unsafe paths, and maps slide preview assets", () => {
  const bank: Pick<Bank, "lectureNames" | "sourceFiles"> = {
    sourceFiles: { slides: { "1": "slides/L1.pdf", "2": "../evil.pdf" }, papers: { S24: "papers/S24.pdf" } }
  };
  const withLecture = question("Q1", {
    lecture: 1,
    page: 7,
    slideTitle: "Intro slide",
    slideSourcePage: 3,
    additionalSlideSources: [{ lecture: 1, page: 9 }]
  });
  assert.equal(primarySlide(resolveCitations(withLecture, bank, sampleCourse, false))?.href, "slides/L1.pdf#page=7");

  const withPromptOnly = question("Q2", {
    lecture: 1,
    page: null,
    slideTitle: "",
    slideSourcePage: 4,
    additionalSlideSources: [{ lecture: 1, page: 9 }]
  });
  assert.equal(primarySlide(resolveCitations(withPromptOnly, bank, sampleCourse, false))?.href, "slides/L1.pdf#page=4");

  const withAdditionalOnly = question("Q3", {
    lecture: 1,
    page: null,
    slideTitle: "",
    additionalSlideSources: [{ lecture: 1, page: 9, title: "Extra slide" }]
  });
  assert.equal(
    primarySlide(resolveCitations(withAdditionalOnly, bank, sampleCourse, false))?.href,
    "slides/L1.pdf#page=9"
  );

  const unsafePath = question("Q4", { lecture: 2, page: 5, slideTitle: "Unsafe" });
  const unsafeCitations = resolveCitations(unsafePath, bank, sampleCourse, false);
  assert.equal(unsafeCitations.lecture.kind, "text");
  assert.equal(primarySlide(unsafeCitations), null);

  assert.deepEqual(slidePreviewAsset("slides/L4.pdf#page=11"), {
    src: "slide-previews/L4-11.webp",
    alt: "Lecture slide 11"
  });
  assert.equal(slidePreviewAsset("papers/S24.pdf#page=2"), null);
});
