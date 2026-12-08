import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { decodeBank, decodeVariants, type Variants } from "../../src/client/core/bank-schema.ts";
import { questionSignatures } from "../../src/client/core/fingerprint.ts";
import type { Bank } from "../../src/client/core/types.ts";
import { decodeCourseMeta, type CourseMeta } from "../../src/shared/course.ts";
import { formatDecodeError } from "../../src/shared/decode.ts";
import { currentBank } from "../../src/shared/progress.ts";
import { readJson } from "./json.ts";

export const defaultCourseId = "tum-entrepreneurship";
const contentRoot = path.resolve(import.meta.dirname, "../../content/courses");

export interface Course {
  bank: Bank;
  /** Served as /questions.json. */
  bankJson: string;
  /** Served as /variants_patch.json. */
  variantsJson: string;
  /** Metadata-only bank embedded in index.html; the questions are fetched from /questions.json. */
  bootstrapJson: string;
  /** Question id → scenario variants, as in /variants_patch.json. */
  variants: Variants;
  /** Served as `virtual:course`, never part of the bank or its fingerprint. */
  meta: CourseMeta;
}

export function coursePaths(id = defaultCourseId) {
  const root = path.join(contentRoot, id);
  return {
    root,
    questions: path.join(root, "questions.json"),
    variants: path.join(root, "scenario-variants.json"),
    course: path.join(root, "course.json"),
    publicDir: path.join(root, "public")
  };
}

function decodeOrThrow<T>(
  file: string,
  result:
    | { ok: true; value: T }
    | { ok: false; error: { kind: "syntax"; message: string } | { kind: "shape"; path: string; message: string } }
): T {
  if (!result.ok) throw new Error(`${file}: ${formatDecodeError(result.error)}`);
  return result.value;
}

export function assertReleasedBank({ revision, ...bank }: Bank): void {
  // The network revision is based on the compact bank JSON with the revision field omitted.
  const expected = createHash("sha256").update(JSON.stringify(bank)).digest("hex").slice(0, 16);
  if (revision !== expected || bank.id !== currentBank.id || revision !== currentBank.revision) {
    throw new Error(`questions.json must match the released bank metadata (expected ${bank.id} @ ${expected}).`);
  }
}

export function loadCourse(id = defaultCourseId): Course {
  const paths = coursePaths(id);
  const bank = decodeOrThrow(paths.questions, decodeBank(readJson(paths.questions)));
  if (id === defaultCourseId) assertReleasedBank(bank);
  const rawVariants = readJson(paths.variants);
  const variants = decodeOrThrow(paths.variants, decodeVariants(rawVariants, bank));
  const meta = decodeOrThrow(paths.course, decodeCourseMeta(readJson(paths.course)));
  return {
    bank,
    bankJson: JSON.stringify(bank),
    variantsJson: JSON.stringify(rawVariants),
    bootstrapJson: JSON.stringify({ ...bank, questions: [] }).replaceAll("<", "\\u003c"),
    variants,
    meta
  };
}

function listFiles(directory: string, prefix = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory()
      ? listFiles(path.join(directory, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`]
  );
}

/** A file the course links, the path pattern it must match and the problems it can have. */
interface Link {
  file: string;
  pattern: RegExp;
  invalid: string;
  missing: string;
}

function pdfLinks(meta: CourseMeta): Link[] {
  return (["slides", "papers"] as const).flatMap(group =>
    Object.values(meta.sourceFiles[group]).map(file => ({
      file,
      pattern: new RegExp(`^${group}/[A-Za-z0-9_-]+\\.pdf$`),
      invalid: `Invalid course PDF path ${file}`,
      missing: `Missing course PDF ${file}`
    }))
  );
}

function figureLinks(bank: Bank): Link[] {
  return bank.questions.flatMap(({ id, figure }) =>
    figure === undefined
      ? []
      : [
          {
            file: figure,
            pattern: /^assets\/[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/,
            invalid: `${id}: invalid figure ${figure}`,
            missing: `${id}: missing figure ${figure}`
          }
        ]
  );
}

function missingTranscripts(meta: CourseMeta, isFile: (file: string) => boolean): string[] {
  return Object.values(meta.sourceFiles.transcripts ?? {})
    .filter(file => !isFile(file))
    .map(file => `Missing transcript ${file}`);
}

function linkProblems({ file, pattern, invalid, missing }: Link, isFile: (file: string) => boolean): string[] {
  if (!pattern.test(file)) return [invalid];
  return isFile(file) ? [] : [missing];
}

/** Public files nobody links; slide previews are linked from slide pages, not by name. */
function unexpectedFiles(publicDir: string, linked: ReadonlySet<string>): string[] {
  return listFiles(publicDir)
    .filter(file => !linked.has(file) && !/^slide-previews\/[A-Za-z0-9_-]+-\d+\.webp$/.test(file))
    .map(file => `Unexpected public file ${file}`);
}

/** Lists problems that would make the served site differ from the bank's references or from course.json. */
export function courseProblems(course: Course, id = defaultCourseId): string[] {
  const { publicDir } = coursePaths(id);
  const isFile = (file: string) => statSync(path.join(publicDir, file), { throwIfNoEntry: false })?.isFile() === true;
  const links = [...pdfLinks(course.meta), ...figureLinks(course.bank)];
  const transcripts = Object.values(course.meta.sourceFiles.transcripts ?? {});
  return [
    ...metaProblems(course, id, isFile),
    ...links.flatMap(link => linkProblems(link, isFile)),
    ...missingTranscripts(course.meta, isFile),
    ...unexpectedFiles(publicDir, new Set([...links.map(link => link.file), ...transcripts]))
  ];
}

function identityProblems({ meta }: Course, id: string): string[] {
  return meta.id === id ? [] : [`course.json id ${meta.id} differs from its folder ${id}`];
}

function lectureProblems({ bank, meta }: Course): string[] {
  const lectures = new Set(bank.questions.map(question => String(question.lecture)));
  const missing = [...lectures]
    .filter(lecture => !Object.hasOwn(meta.lectureNames, lecture))
    .map(lecture => `course.json names no lecture ${lecture}`);
  const unknown = (field: "nameOnlyLectures" | "historicalLectures") =>
    (meta[field] ?? [])
      .filter(lecture => !lectures.has(String(lecture)))
      .map(lecture => `course.json ${field}: ${String(lecture)} is no bank lecture`);
  return [...missing, ...unknown("nameOnlyLectures"), ...unknown("historicalLectures")];
}

function paperProblems({ bank, meta }: Course): string[] {
  const papers = new Set(bank.questions.flatMap(question => (question.paper === undefined ? [] : [question.paper])));
  const missingNames = [...papers]
    .filter(paper => !Object.hasOwn(meta.paperNames, paper))
    .map(paper => `course.json names no paper ${paper}`);
  const missingOptional = (meta.optionalPapers ?? [])
    .filter(paper => !bank.questions.some(question => question.kind === "original" && question.paper === paper))
    .map(paper => `course.json optionalPapers: ${paper} has no original exam questions`);
  return [...missingNames, ...missingOptional];
}

function transcriptProblems({ bank, meta }: Course): string[] {
  const sessions = new Set(
    bank.questions.filter(question => question.transcript).map(question => String(question.lecture))
  );
  return [...sessions]
    .filter(session => !Object.hasOwn(meta.sourceFiles.transcripts ?? {}, session))
    .map(session => `course.json lists no transcript for session ${session}`);
}

function overrideProblems({ bank, meta }: Course): string[] {
  const signatures = questionSignatures(bank.questions);
  return Object.entries(meta.explanationOverrides ?? {}).flatMap(([questionId, override]) => {
    const signature = signatures[questionId];
    if (signature === undefined) return [`course.json explanationOverrides: ${questionId} is no bank question`];
    if (signature !== override.signature)
      return [`course.json explanationOverrides: ${questionId} has a different signature`];
    return [];
  });
}

function tourProblems({ bank, variants, meta }: Course, isFile: (file: string) => boolean): string[] {
  const { sampleQuestionId, slide } = meta.tour;
  const problems: string[] = [];
  if (
    sampleQuestionId !== undefined &&
    (!bank.questions.some(question => question.id === sampleQuestionId) || !variants.has(sampleQuestionId))
  )
    problems.push(`course.json tour: ${sampleQuestionId} is no bank question with scenario variants`);
  const preview = slide.href.replace(/^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/, "slide-previews/$1-$2.webp");
  if (!isFile(preview)) problems.push(`course.json tour: missing slide preview ${preview}`);
  return problems;
}

function metaProblems(course: Course, id: string, isFile: (file: string) => boolean): string[] {
  return [
    ...identityProblems(course, id),
    ...lectureProblems(course),
    ...paperProblems(course),
    ...transcriptProblems(course),
    ...overrideProblems(course),
    ...tourProblems(course, isFile)
  ];
}
