import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { decodeBank, decodeVariants, type Variants } from "../../src/client/core/bank-schema.ts";
import type { Bank } from "../../src/client/core/types.ts";
import { decodeCourseMeta, type CourseMeta } from "../../src/shared/course.ts";
import { formatDecodeError } from "../../src/shared/decode.ts";
import { readJson } from "./json.ts";

export const defaultCourseId = "tum-entrepreneurship";
const contentRoot = path.resolve(import.meta.dirname, "../../content/courses");

export interface Course {
  bank: Bank;
  /** Served as /questions.json, byte-identical to the historical build output. */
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

export function loadCourse(id = defaultCourseId): Course {
  const paths = coursePaths(id);
  const bank = decodeOrThrow(paths.questions, decodeBank(readJson(paths.questions)));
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

/** A file the bank links, the path pattern it must match and the problems it can have. */
interface Link {
  file: string;
  pattern: RegExp;
  invalid: string;
  missing: string;
}

function pdfLinks(bank: Bank): Link[] {
  return (["slides", "papers"] as const).flatMap(group =>
    Object.values(bank.sourceFiles?.[group] ?? {}).map(file => ({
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
  const links = [...pdfLinks(course.bank), ...figureLinks(course.bank)];
  return [
    ...metaProblems(course, id, isFile),
    ...links.flatMap(link => linkProblems(link, isFile)),
    ...unexpectedFiles(publicDir, new Set(links.map(link => link.file)))
  ];
}

function identityProblems({ bank, meta }: Course, id: string): string[] {
  return [
    ...(meta.id === id ? [] : [`course.json id ${meta.id} differs from its folder ${id}`]),
    ...(meta.title === bank.title ? [] : [`course.json title ${meta.title} differs from the bank's ${bank.title}`]),
    ...(meta.examDate === (bank.examDate ?? null)
      ? []
      : [`course.json examDate ${String(meta.examDate)} differs from the bank's ${String(bank.examDate)}`])
  ];
}

function lectureProblems({ bank, meta }: Course): string[] {
  const lectures = new Set(bank.questions.map(question => String(question.lecture)));
  const named = [...lectures].flatMap(lecture => {
    if (!Object.hasOwn(meta.lectureNames, lecture)) return [`course.json names no lecture ${lecture}`];
    return meta.lectureNames[lecture] === bank.lectureNames?.[lecture]
      ? []
      : [`course.json names lecture ${lecture} differently from the bank`];
  });
  const nameOnly = meta.nameOnlyLectures
    .filter(lecture => !lectures.has(String(lecture)))
    .map(lecture => `course.json nameOnlyLectures: ${String(lecture)} is no bank lecture`);
  return [...named, ...nameOnly];
}

function paperProblems({ bank, meta }: Course): string[] {
  const papers = new Set(bank.questions.flatMap(question => (question.paper === undefined ? [] : [question.paper])));
  return [...papers]
    .filter(paper => !Object.hasOwn(meta.paperNames, paper))
    .map(paper => `course.json names no paper ${paper}`);
}

function tourProblems({ bank, variants, meta }: Course, isFile: (file: string) => boolean): string[] {
  const { sampleQuestionId, slide } = meta.tour;
  const problems: string[] = [];
  if (!bank.questions.some(question => question.id === sampleQuestionId) || !variants.has(sampleQuestionId))
    problems.push(`course.json tour: ${sampleQuestionId} is no bank question with scenario variants`);
  const preview = slide.href.replace(/^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/, "slide-previews/$1-$2.webp");
  if (!isFile(preview)) problems.push(`course.json tour: missing slide preview ${preview}`);
  return problems;
}

/** Checks course.json against the bank while the bank still carries its own title, exam date and lecture names. */
function metaProblems(course: Course, id: string, isFile: (file: string) => boolean): string[] {
  return [
    ...identityProblems(course, id),
    ...lectureProblems(course),
    ...paperProblems(course),
    ...tourProblems(course, isFile)
  ];
}
