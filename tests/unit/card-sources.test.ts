import assert from "node:assert/strict";
import { test } from "node:test";
import type { Variants } from "../../src/client/core/bank-schema.ts";
import {
  explanationForDisplay,
  sampleCountFor,
  shuffleOptionOrder,
  studySampleNumber
} from "../../src/client/core/card.ts";
import { sampleBadgeText } from "../../src/client/core/card-view.ts";
import { bankIdentity } from "../../src/client/core/fingerprint.ts";
import type { CourseLabels } from "../../src/client/core/labels.ts";
import { defaultSamplingPreferences } from "../../src/client/core/records.ts";
import { primarySlide, resolveCitations, slidePreviewAsset } from "../../src/client/core/sources.ts";
import type { ScenarioSample, Session, SessionItem } from "../../src/client/core/types.ts";
import { question } from "./fakes.ts";

const sampleCourse: CourseLabels = {
  title: "Sample course",
  lectureNames: { "1": "Introduction", "2": "Opportunity" },
  nameOnlyLectures: [0],
  paperNames: { S24: "Summer 2024" },
  sourceFiles: { slides: { "1": "slides/L1.pdf", "2": "../evil.pdf" }, papers: { S24: "papers/S24.pdf" } }
};

const variantPair: readonly ScenarioSample[] = [
  { id: "v2", stem: "V2 stem", explanation: "V2 exp", options: ["A", "B", "C", "D"], answer: 1 },
  { id: "v3", stem: "V3 stem", explanation: "V3 exp", options: ["A", "B", "C", "D"], answer: 2 }
];

test("shuffleOptionOrder returns a permutation keeping All/None of the above last with exact unpinned - 1 random calls", () => {
  const options = ["First", " All of the above", "Second", "None of the above are true", "Third"];
  let calls = 0;
  const order = shuffleOptionOrder(options, () => {
    calls += 1;
    return 0;
  });
  assert.equal(calls, 2);
  assert.deepEqual([...order].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual(order.slice(-2), [1, 3]);
});

test("feedback renumbers option references and applies overrides only to matching question signatures", () => {
  const order = [2, 0, 3, 1];
  const generic = explanationForDisplay(
    question("G1", { explanation: "Option A is wrong, while options B and C differ from option D." }),
    order
  );
  assert.equal(generic, "Option 2 is wrong, while options 4 and 1 differ from option 3.");

  const original = question("W23-24", { explanation: "Raw explanation without option wording." });
  const overrides = {
    [original.id]: {
      signature: bankIdentity({ id: original.id, question: original }),
      explanation: "There is novelty in option C and Option B captures the three activities."
    }
  };
  assert.equal(
    explanationForDisplay(original, order, overrides),
    "There is novelty in option 1 and Option 4 captures the three activities."
  );
  const uploaded = { ...original, stem: "An uploaded question", explanation: "The upload explains option A." };
  assert.equal(explanationForDisplay(uploaded, order, overrides), "The upload explains option 2.");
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

test("studySampleNumber recovers active sample immediately when sampling turns off then back on", () => {
  const q = question("Q1");
  const variants: Variants = new Map([["Q1", variantPair]]);
  const sampling = defaultSamplingPreferences();
  const offSampling = { sampling: { enabled: false, updatedAt: 1 }, examSamples: { enabled: true, updatedAt: 0 } };

  const rotatedEntry: SessionItem = { id: "Q1", retry: false, optionOrder: [2, 1, 0, 3] };
  const rotatedSession: Session = { items: [rotatedEntry], index: 0, selected: null, feedback: null };
  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session: rotatedSession,
      entry: rotatedEntry,
      record: { recallCorrect: 1 },
      variants,
      sampling: offSampling,
      preview: false
    }),
    0
  );
  assert.equal(rotatedEntry.sampleNumber, 0);
  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session: rotatedSession,
      entry: rotatedEntry,
      record: { recallCorrect: 1 },
      variants,
      sampling,
      preview: false
    }),
    2
  );
  assert.equal(rotatedEntry.sampleNumber, 2);
  assert.equal(rotatedEntry.optionOrder, undefined);

  const firstEntry: SessionItem = { id: "Q1", retry: false, optionOrder: [1, 3, 0, 2] };
  const firstSession: Session = { items: [firstEntry], index: 0, selected: null, feedback: null };
  studySampleNumber(q, {
    mode: "practice",
    session: firstSession,
    entry: firstEntry,
    record: { recallCorrect: 0 },
    variants,
    sampling: offSampling,
    preview: false
  });
  assert.equal(
    studySampleNumber(q, {
      mode: "practice",
      session: firstSession,
      entry: firstEntry,
      record: { recallCorrect: 0 },
      variants,
      sampling,
      preview: false
    }),
    1
  );
  assert.deepEqual(firstEntry.optionOrder, [1, 3, 0, 2]);
});

test("sample rotation wraps from any starting position and caps it for shorter questions", () => {
  const q = question("Q1");
  const sampling = defaultSamplingPreferences();
  const v4: ScenarioSample = {
    id: "v4",
    stem: "V4 stem",
    explanation: "V4 exp",
    options: ["A", "B", "C", "D"],
    answer: 3
  };
  const makeSession = (entry: SessionItem): Session => ({ items: [entry], index: 0, selected: null, feedback: null });
  const sequence = (list: readonly ScenarioSample[], recalls: readonly number[], start = 1) => {
    const map: Variants = new Map([["Q1", list]]);
    return recalls.map(recallCorrect => {
      const entry: SessionItem = { id: "Q1", retry: false };
      return studySampleNumber(q, {
        mode: "practice",
        session: makeSession(entry),
        entry,
        record: { recallCorrect },
        variants: map,
        sampling: { ...sampling, startSample: { number: start, updatedAt: 1 } },
        preview: false
      });
    });
  };

  assert.equal(sampleCountFor("Q1", new Map([["Q1", variantPair.slice(0, 1)]])), 2);
  assert.equal(sampleCountFor("Q1", new Map([["Q1", variantPair]])), 3);
  assert.equal(sampleCountFor("Q1", new Map([["Q1", [...variantPair, v4]]])), 4);
  assert.deepEqual(sequence(variantPair.slice(0, 1), [0, 1, 2]), [1, 2, 1]);
  assert.deepEqual(sequence([...variantPair, v4], [0, 1, 2, 3, 4]), [1, 2, 3, 4, 1]);
  assert.deepEqual(sequence(variantPair, [0, 1, 2, 3], 3), [3, 1, 2, 3]);
  assert.deepEqual(sequence([...variantPair, v4], [0, 1, 2, 3, 4], 4), [4, 1, 2, 3, 4]);
  assert.deepEqual(sequence(variantPair.slice(0, 1), [0, 1, 2], 4), [2, 1, 2]);
  assert.equal(sampleBadgeText(2, 2, false), "Sample 2/2");
  assert.equal(sampleBadgeText(2, 3, true), "Practice sample 2/3");
  assert.equal(sampleBadgeText(4, 4, false), "Sample 4/4");
  assert.equal(sampleBadgeText(0, 3, false), null);
});

test("resolveCitations follows lecture -> prompt -> additional precedence, omits unsafe paths, and maps slide preview assets", () => {
  const withLecture = question("Q1", {
    lecture: 1,
    page: 7,
    slideTitle: "Intro slide",
    slideSourcePage: 3,
    additionalSlideSources: [{ lecture: 1, page: 9 }]
  });
  assert.equal(primarySlide(resolveCitations(withLecture, sampleCourse, false))?.href, "slides/L1.pdf#page=7");

  const withPromptOnly = question("Q2", {
    lecture: 1,
    page: null,
    slideTitle: "",
    slideSourcePage: 4,
    additionalSlideSources: [{ lecture: 1, page: 9 }]
  });
  assert.equal(primarySlide(resolveCitations(withPromptOnly, sampleCourse, false))?.href, "slides/L1.pdf#page=4");

  const withAdditionalOnly = question("Q3", {
    lecture: 1,
    page: null,
    slideTitle: "",
    additionalSlideSources: [{ lecture: 1, page: 9, title: "Extra slide" }]
  });
  assert.equal(primarySlide(resolveCitations(withAdditionalOnly, sampleCourse, false))?.href, "slides/L1.pdf#page=9");

  const unsafePath = question("Q4", { lecture: 2, page: 5, slideTitle: "Unsafe" });
  const unsafeCitations = resolveCitations(unsafePath, sampleCourse, false);
  assert.equal(unsafeCitations.lecture.kind, "text");
  assert.equal(primarySlide(unsafeCitations), null);

  assert.deepEqual(slidePreviewAsset("slides/L4.pdf#page=11"), {
    src: "slide-previews/L4-11.webp",
    alt: "Lecture slide 11"
  });
  assert.equal(slidePreviewAsset("papers/S24.pdf#page=2"), null);
});

test("primarySlide falls through unavailable links to the first resolved additional slide", () => {
  const withUnavailableSlides = question("Q5", {
    lecture: 1,
    page: 5,
    slideLecture: 2,
    slideTitle: "Explanation slide",
    slideSourcePage: 6,
    additionalSlideSources: [
      { lecture: 2, page: 7 },
      { lecture: 1, page: 8 },
      { lecture: 1, page: 9, title: "Later slide" }
    ]
  });
  const course = {
    ...sampleCourse,
    sourceFiles: {
      ...sampleCourse.sourceFiles,
      slides: { ...sampleCourse.sourceFiles.slides, "1": "slides/Intro.pdf" }
    }
  };
  const citations = resolveCitations(withUnavailableSlides, course, false);
  assert.deepEqual(citations.lecture, { kind: "text", text: "Opportunity · Explanation slide" });
  assert.deepEqual(primarySlide(citations), { label: "Introduction, PDF page 8", href: "slides/Intro.pdf#page=8" });
});
