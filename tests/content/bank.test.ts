import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { assertReleasedBank, coursePaths, courseProblems, loadCourse, type Course } from "../../scripts/lib/course.ts";
import { decodeBank, decodeVariants } from "../../src/client/core/bank-schema.ts";
import { isPinnedOption } from "../../src/client/core/card.ts";
import { bankIdentity, questionSignatures } from "../../src/client/core/fingerprint.ts";
import { decodeCourseMeta } from "../../src/shared/course.ts";
import { formatDecodeError } from "../../src/shared/decode.ts";
import { currentBank } from "../../src/shared/progress.ts";
import { parseTranscript } from "../../src/shared/transcript.ts";

// The bank contract (AGENTS.md): every edit to questions.json is a new bank revision, so these values change only
// together with a planned release step.
const course = loadCourse();
const { bankJson, bank: served } = course;

test("authored questions and samples use distinct answer choices and task-focused stems", () => {
  const generated = served.questions.filter(question => question.kind === "generated");
  for (const { id, options } of generated) {
    assert.ok(!options.some(isPinnedOption), `${id} needs four concrete choices`);
  }
  const samples = [...course.variants].flatMap(([id, variants]) =>
    variants.map(sample => ({ ...sample, id: `${id}:${sample.id}` }))
  );
  for (const { id, options, stem } of [...generated, ...samples]) {
    const choices = options.map(option => option.trim().toLowerCase());
    assert.ok(choices.every(Boolean) && new Set(choices).size === 4, `${id} needs four distinct, non-empty options`);
    assert.ok(
      options.every((option, index) => !isPinnedOption(option) || index === 3),
      `${id} must put All or None of the above last`
    );
    assert.doesNotMatch(stem, /\b(slide|lecture|table|page)\s*\d+\b/i, `${id} cites course material in its stem`);
  }
});

test("the served bank keeps its bytes, its content revision and its fingerprint", () => {
  // dist/client/questions.json
  assert.equal(
    createHash("sha256").update(bankJson).digest("hex"),
    "d3f51b9939e2bed0c081965c4fb2bff75b1ce28eacdfc935d61663ec35ac1a23"
  );
  // The proxy refuses saves to the main bank from other revisions with this identity, without loading the bank.
  assert.deepEqual({ id: served.id, revision: served.revision }, currentBank);
  assert.equal(bankIdentity(served), "tum-entrepreneurship-study-ws2627-reviewed-3b1f2ba9");
});

test("question signatures stay pinned directly to each question's content", () => {
  const signatures = questionSignatures(served.questions);
  assert.equal(signatures["S23-1"], "S23-1-a610822d");
  assert.equal(signatures["G11-49"], "G11-49-1d05247c");
});

test("every declared transcript parses cleanly and recording questions cite available passages", () => {
  const { publicDir } = coursePaths();
  const parsed = new Map<string, ReturnType<typeof parseTranscript>>();
  for (const [session, file] of Object.entries(course.meta.sourceFiles.transcripts ?? {})) {
    const raw = readFileSync(path.join(publicDir, file), "utf8");
    const blocks = raw
      .replaceAll("\r\n", "\n")
      .trim()
      .split(/\n(?:[ \t]*\n)+/);
    const cues = parseTranscript(raw);
    assert.ok(cues.length > 0, `session ${session} transcript ${file} is empty`);
    assert.equal(cues.length, blocks.length, `session ${session} transcript ${file} has unparsed blocks`);
    let previousEnd = 0;
    for (const cue of cues) {
      assert.ok(cue.end > cue.start, `session ${session} transcript ${file} has non-positive cue duration`);
      assert.ok(cue.start >= previousEnd, `session ${session} transcript ${file} has out-of-order or overlapping cues`);
      previousEnd = cue.end;
    }
    parsed.set(session, cues);
  }
  for (const question of served.questions.filter(question => question.kind === "recording")) {
    const ref = question.transcript;
    assert.ok(ref, `${question.id} needs a transcript`);
    const cues = parsed.get(String(question.lecture));
    assert.ok(cues, `${question.id} needs a parsed transcript file`);
    const last = cues.at(-1);
    assert.ok(last && ref.end <= Math.ceil(last.end), `${question.id} cites past the transcript`);
    assert.ok(
      cues.some(cue => cue.end > ref.start && cue.start < ref.end),
      `${question.id} has no transcript text in its cited passage`
    );
  }
});

test("editing question content without a release revision fails validation", () => {
  const [first, ...others] = served.questions;
  assert.ok(first);
  const edited = { ...served, questions: [{ ...first, stem: `${first.stem} Edited.` }, ...others] };
  assert.throws(() => {
    assertReleasedBank(edited);
  }, /must match the released bank metadata/);
});

test("course.json names every lecture and paper of the bank, and every file the course or tour links is served", () => {
  assert.deepEqual(courseProblems(course), []);
});

test("a course without alternate samples can omit the sample example from its tour", () => {
  const { slide, question } = course.meta.tour;
  const meta = decodeCourseMeta({ ...course.meta, tour: { slide, question } });
  assert.ok(meta.ok);
  assert.deepEqual(courseProblems({ ...course, meta: meta.value, variants: new Map(), variantsJson: "{}" }), []);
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
  const [first] = [...new Set(bank.questions.map(question => String(question.lecture)))];
  const [paper] = bank.questions.flatMap(question => (question.paper === undefined ? [] : [question.paper]));
  const figured = bank.questions.find(question => question.figure !== undefined);
  const [plainA, plainB] = bank.questions.filter(question => question.figure === undefined);
  assert.ok(first !== undefined && paper !== undefined && figured && plainA && plainB);
  const without = (names: Readonly<Record<string, string>>, key: string) =>
    Object.fromEntries(Object.entries(names).filter(([name]) => name !== key));
  const broken: Course = {
    ...course,
    bank: {
      ...bank,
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
      lectureNames: without(meta.lectureNames, first),
      nameOnlyLectures: [...meta.nameOnlyLectures, 999],
      historicalLectures: [998],
      paperNames: without(meta.paperNames, paper),
      explanationOverrides: {
        [plainA.id]: { signature: "unknown", explanation: "Override" },
        "NO-SUCH-Q": { signature: "unknown", explanation: "Override" }
      },
      sourceFiles: {
        ...meta.sourceFiles,
        slides: { ...meta.sourceFiles.slides, x: "slides/x.pdf", y: "slides/../y.pdf" }
      },
      tour: {
        ...meta.tour,
        sampleQuestionId: "no-such-question",
        slide: { ...meta.tour.slide, href: "slides/x.pdf#page=1" }
      }
    }
  };
  assert.deepEqual(courseProblems(broken), [
    "course.json id other-course differs from its folder tum-entrepreneurship",
    `course.json names no lecture ${first}`,
    "course.json nameOnlyLectures: 999 is no bank lecture",
    "course.json historicalLectures: 998 is no bank lecture",
    `course.json names no paper ${paper}`,
    `course.json explanationOverrides: ${plainA.id} has a different signature`,
    "course.json explanationOverrides: NO-SUCH-Q is no bank question",
    "course.json tour: no-such-question is no bank question with scenario variants",
    "course.json tour: missing slide preview slide-previews/x-1.webp",
    "Missing course PDF slides/x.pdf",
    "Invalid course PDF path slides/../y.pdf",
    `${plainA.id}: missing figure assets/missing.png`,
    `${plainB.id}: invalid figure figure.gif`,
    `Unexpected public file ${String(figured.figure)}`
  ]);
});
