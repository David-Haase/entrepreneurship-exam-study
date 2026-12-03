import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { isCalendarDate } from "../../src/client/core/dates.ts";
import type { CourseMeta } from "../../src/shared/course.ts";
import { isObject } from "../../src/shared/json.ts";
import { readJson } from "./json.ts";

export const defaultCourseId = "tum-entrepreneurship";
const contentRoot = path.resolve(import.meta.dirname, "../../content/courses");

interface BankQuestion {
  id: string;
  lecture: number;
  paper?: string;
  figure?: string;
}

export interface Bank {
  id: string;
  revision: string;
  title: string;
  examDate?: string;
  lectureNames?: Record<string, string>;
  sourceFiles: Record<"slides" | "papers", Record<string, string>>;
  questions: BankQuestion[];
}

export interface Course {
  bank: Bank;
  /** Served as /questions.json, byte-identical to the historical build output. */
  bankJson: string;
  /** Served as /variants_patch.json. */
  variantsJson: string;
  /** Metadata-only bank embedded in index.html; the questions are fetched from /questions.json. */
  bootstrapJson: string;
  /** Question id → scenario variants, as in /variants_patch.json. */
  variants: Readonly<Record<string, unknown>>;
  /** course.json without `$schema`; served as `virtual:course`, never part of the bank or its fingerprint (D5). */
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

const isText = (value: unknown): value is string => typeof value === "string" && /\S/.test(value);
const hasKeys = (value: unknown, keys: readonly string[]): value is Readonly<Record<string, unknown>> =>
  isObject(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const isNameMap = (value: unknown, key: RegExp) =>
  isObject(value) && Object.entries(value).every(([code, name]) => key.test(code) && isText(name));
const isCourseId = (value: unknown) => typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const isLectureList = (value: unknown) =>
  Array.isArray(value) &&
  value.every((lecture: unknown) => Number.isInteger(lecture) && Number(lecture) >= 0) &&
  new Set(value).size === value.length;
const isTour = (tour: unknown) =>
  hasKeys(tour, ["sampleQuestionId", "slide"]) &&
  isText(tour.sampleQuestionId) &&
  hasKeys(tour.slide, ["href", "title"]) &&
  typeof tour.slide.href === "string" &&
  /^slides\/[A-Za-z0-9_-]+\.pdf#page=[1-9][0-9]*$/.test(tour.slide.href) &&
  isText(tour.slide.title);

/** Applies the rules of content/schemas/course.schema.json, unknown fields included. */
function parseCourseMeta(value: unknown, file: string): CourseMeta {
  const object: Readonly<Record<string, unknown>> = isObject(value) ? value : {};
  const { $schema, ...meta } = object;
  const rules: [boolean, string][] = [
    [isObject(value), "must be a JSON object"],
    [$schema === undefined || typeof $schema === "string", "$schema must be a string"],
    [
      hasKeys(meta, ["id", "title", "examDate", "lectureNames", "nameOnlyLectures", "paperNames", "tour"]),
      "needs exactly id, title, examDate, lectureNames, nameOnlyLectures, paperNames and tour"
    ],
    [isCourseId(meta.id), "id must be a course folder name"],
    [isText(meta.title), "title must be a non-empty string"],
    [meta.examDate === null || isCalendarDate(meta.examDate), "examDate must be a YYYY-MM-DD calendar date or null"],
    [isNameMap(meta.lectureNames, /^(?:0|[1-9][0-9]*)$/), "lectureNames must map lecture numbers to names"],
    [isLectureList(meta.nameOnlyLectures), "nameOnlyLectures must list distinct lecture numbers"],
    [isNameMap(meta.paperNames, /^[A-Za-z0-9_-]+$/), "paperNames must map paper codes to names"],
    [isTour(meta.tour), "tour must be { sampleQuestionId, slide: { href: slides/<deck>.pdf#page=<n>, title } }"]
  ];
  const problems = rules.filter(([valid]) => !valid).map(([, problem]) => problem);
  if (problems.length) throw new Error(`${file}:\n${problems.join("\n")}`);
  return meta as unknown as CourseMeta;
}

export function loadCourse(id = defaultCourseId): Course {
  const paths = coursePaths(id);
  const bank = readJson(paths.questions) as Bank;
  const variants = readJson(paths.variants) as Record<string, unknown>;
  return {
    bank,
    bankJson: JSON.stringify(bank),
    variantsJson: JSON.stringify(variants),
    bootstrapJson: JSON.stringify({ ...bank, questions: [] }).replaceAll("<", "\\u003c"),
    variants,
    meta: parseCourseMeta(readJson(paths.course), paths.course)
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
    Object.values(bank.sourceFiles[group]).map(file => ({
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
  if (!bank.questions.some(question => question.id === sampleQuestionId) || !Object.hasOwn(variants, sampleQuestionId))
    problems.push(`course.json tour: ${sampleQuestionId} is no bank question with scenario variants`);
  const preview = slide.href.replace(/^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/, "slide-previews/$1-$2.webp");
  if (!isFile(preview)) problems.push(`course.json tour: missing slide preview ${preview}`);
  return problems;
}

/** course.json against the bank. Until phase C the bank keeps its own title, exam date and lecture names (D5). */
function metaProblems(course: Course, id: string, isFile: (file: string) => boolean): string[] {
  return [
    ...identityProblems(course, id),
    ...lectureProblems(course),
    ...paperProblems(course),
    ...tourProblems(course, isFile)
  ];
}
