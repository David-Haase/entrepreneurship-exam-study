import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { courseProblems, loadCourse, type Course } from "../../scripts/lib/course.ts";
import { decodeBank, decodeVariants } from "../../src/client/core/bank-schema.ts";
import { bankIdentity, questionSignatures } from "../../src/client/core/fingerprint.ts";
import type { Bank } from "../../src/client/core/types.ts";
import { decodeCourseMeta } from "../../src/shared/course.ts";
import { formatDecodeError } from "../../src/shared/decode.ts";
import { currentBank } from "../../src/shared/progress.ts";

// The bank contract (AGENTS.md): every edit to questions.json is a new bank revision, so these values change only
// together with a planned release step.
const course = loadCourse();
const { bankJson, bank: served } = course;

test("the served bank keeps its bytes, its content revision and its fingerprint", () => {
  // dist/client/questions.json
  assert.equal(
    createHash("sha256").update(bankJson).digest("hex"),
    "89d255646954ade91ae66c1b58492e45cfe732c1375981dbf1880564b2204cf0"
  );
  // The proxy refuses saves to the main bank from other revisions with this identity, without loading the bank.
  assert.deepEqual({ id: served.id, revision: served.revision }, currentBank);
  // The client fingerprints the bank after adding `figureFallbacks: {}`.
  const loaded: Bank = { ...served, figureFallbacks: {} };
  assert.equal(bankIdentity(loaded), "tum-entrepreneurship-study-ws2627-reviewed-ededd6e4");
});

test("question signatures stay pinned, and an aliased question keeps its earlier signature", () => {
  const signatures = questionSignatures(served.questions, served.preservedProgressSignatures);
  assert.equal(signatures["S23-1"], "S23-1-a610822d");
  assert.equal(signatures["G11-49"], "G11-49-7839eddc");
});

test("course.json names every lecture and paper of the bank, and every file the bank or the tour links is served", () => {
  assert.deepEqual(courseProblems(course), []);
});

test("shared content decoders reject one broken case per file with a pinpointed error", () => {
  const brokenCourse = decodeCourseMeta({
    ...course.meta,
    tour: { ...course.meta.tour, slide: { href: "bad", title: "T" } }
  });
  assert.equal(brokenCourse.ok, false);
  assert.match(formatDecodeError(brokenCourse.error), /^tour\.slide\.href:/);

  const [firstQuestion] = served.questions;
  assert.ok(firstQuestion);
  const brokenBank = decodeBank({
    ...served,
    questions: [{ ...firstQuestion, answer: 99 }, ...served.questions.slice(1)]
  });
  assert.equal(brokenBank.ok, false);
  assert.match(formatDecodeError(brokenBank.error), new RegExp(`^${firstQuestion.id}:`));

  const [firstVariantId] = course.variants.keys();
  assert.ok(firstVariantId);
  const brokenVariants = decodeVariants({ [firstVariantId]: [] }, served);
  assert.equal(brokenVariants.ok, false);
  assert.match(formatDecodeError(brokenVariants.error), new RegExp(`^${firstVariantId}:`));
});

test("courseProblems reports each way course.json, the bank and the public files can disagree", () => {
  const { bank, meta } = course;
  const [first, second] = [...new Set(bank.questions.map(question => String(question.lecture)))];
  const [paper] = bank.questions.flatMap(question => (question.paper === undefined ? [] : [question.paper]));
  const figured = bank.questions.find(question => question.figure !== undefined);
  const [plainA, plainB] = bank.questions.filter(question => question.figure === undefined);
  assert.ok(first !== undefined && second !== undefined && paper !== undefined && figured && plainA && plainB);
  const without = (names: Readonly<Record<string, string>>, key: string) =>
    Object.fromEntries(Object.entries(names).filter(([name]) => name !== key));
  const broken: Course = {
    ...course,
    bank: {
      ...bank,
      title: "Another title",
      sourceFiles: {
        ...bank.sourceFiles,
        slides: { ...bank.sourceFiles?.slides, x: "slides/x.pdf", y: "slides/../y.pdf" }
      },
      questions: bank.questions.map(question => {
        if (question.id === figured.id) {
          const withoutFigure = structuredClone(question);
          Reflect.deleteProperty(withoutFigure, "figure");
          return withoutFigure;
        }
        if (question.id === plainA.id) return { ...question, figure: "assets/missing.png" };
        if (question.id === plainB.id) return { ...question, figure: "figure.gif" };
        return question;
      })
    },
    meta: {
      ...meta,
      id: "other-course",
      lectureNames: { ...without(meta.lectureNames, first), [second]: "Renamed" },
      nameOnlyLectures: [...meta.nameOnlyLectures, 999],
      paperNames: without(meta.paperNames, paper),
      tour: { sampleQuestionId: "no-such-question", slide: { ...meta.tour.slide, href: "slides/x.pdf#page=1" } }
    }
  };
  assert.deepEqual(courseProblems(broken), [
    "course.json id other-course differs from its folder tum-entrepreneurship",
    `course.json title ${meta.title} differs from the bank's Another title`,
    `course.json names no lecture ${first}`,
    `course.json names lecture ${second} differently from the bank`,
    "course.json nameOnlyLectures: 999 is no bank lecture",
    `course.json names no paper ${paper}`,
    "course.json tour: no-such-question is no bank question with scenario variants",
    "course.json tour: missing slide preview slide-previews/x-1.webp",
    "Missing course PDF slides/x.pdf",
    "Invalid course PDF path slides/../y.pdf",
    `${plainA.id}: missing figure assets/missing.png`,
    `${plainB.id}: invalid figure figure.gif`,
    `Unexpected public file ${String(figured.figure)}`
  ]);
});
