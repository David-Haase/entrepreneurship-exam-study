import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isCalendarDate } from "../../src/client/core/dates.ts";
import type { CourseMeta } from "../../src/shared/course.ts";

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

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && /\S/.test(value);
const hasKeys = (value: unknown, keys: readonly string[]): value is Readonly<Record<string, unknown>> =>
  isObject(value) && Object.keys(value).sort().join() === [...keys].sort().join();
const isNameMap = (value: unknown, key: RegExp) =>
  isObject(value) && Object.entries(value).every(([code, name]) => key.test(code) && isText(name));

/** Applies the rules of content/schemas/course.schema.json, unknown fields included. */
function parseCourseMeta(value: unknown, file: string): CourseMeta {
  const object: Readonly<Record<string, unknown>> = isObject(value) ? value : {};
  const { $schema, ...meta } = object;
  const { nameOnlyLectures, tour } = meta;
  const rules: [boolean, string][] = [
    [isObject(value), "must be a JSON object"],
    [$schema === undefined || typeof $schema === "string", "$schema must be a string"],
    [
      hasKeys(meta, ["id", "title", "examDate", "lectureNames", "nameOnlyLectures", "paperNames", "tour"]),
      "needs exactly id, title, examDate, lectureNames, nameOnlyLectures, paperNames and tour"
    ],
    [typeof meta.id === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(meta.id), "id must be a course folder name"],
    [isText(meta.title), "title must be a non-empty string"],
    [meta.examDate === null || isCalendarDate(meta.examDate), "examDate must be a YYYY-MM-DD calendar date or null"],
    [isNameMap(meta.lectureNames, /^(?:0|[1-9][0-9]*)$/), "lectureNames must map lecture numbers to names"],
    [
      Array.isArray(nameOnlyLectures) &&
        nameOnlyLectures.every((lecture: unknown) => Number.isInteger(lecture) && Number(lecture) >= 0) &&
        new Set(nameOnlyLectures).size === nameOnlyLectures.length,
      "nameOnlyLectures must list distinct lecture numbers"
    ],
    [isNameMap(meta.paperNames, /^[A-Za-z0-9_-]+$/), "paperNames must map paper codes to names"],
    [
      hasKeys(tour, ["sampleQuestionId", "slide"]) &&
        isText(tour.sampleQuestionId) &&
        hasKeys(tour.slide, ["href", "title"]) &&
        typeof tour.slide.href === "string" &&
        /^slides\/[A-Za-z0-9_-]+\.pdf#page=[1-9][0-9]*$/.test(tour.slide.href) &&
        isText(tour.slide.title),
      "tour must be { sampleQuestionId, slide: { href: slides/<deck>.pdf#page=<n>, title } }"
    ]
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

/** Lists problems that would make the served site differ from the bank's references or from course.json. */
export function courseProblems(course: Course, id = defaultCourseId): string[] {
  const { publicDir } = coursePaths(id);
  const expected = new Set<string>();
  const problems: string[] = [];
  const isFile = (file: string) => statSync(path.join(publicDir, file), { throwIfNoEntry: false })?.isFile() === true;

  problems.push(...metaProblems(course, id, isFile));

  for (const group of ["slides", "papers"] as const) {
    for (const file of Object.values(course.bank.sourceFiles[group])) {
      if (!new RegExp(`^${group}/[A-Za-z0-9_-]+\\.pdf$`).test(file)) problems.push(`Invalid course PDF path ${file}`);
      else if (!isFile(file)) problems.push(`Missing course PDF ${file}`);
      expected.add(file);
    }
  }
  for (const { id: questionId, figure } of course.bank.questions) {
    if (figure === undefined) continue;
    if (!/^assets\/[A-Za-z0-9._-]+\.(?:png|jpe?g|webp)$/.test(figure))
      problems.push(`${questionId}: invalid figure ${figure}`);
    else if (!isFile(figure)) problems.push(`${questionId}: missing figure ${figure}`);
    expected.add(figure);
  }
  for (const file of listFiles(publicDir)) {
    if (!expected.has(file) && !/^slide-previews\/[A-Za-z0-9_-]+-\d+\.webp$/.test(file)) {
      problems.push(`Unexpected public file ${file}`);
    }
  }
  return problems;
}

/** course.json against the bank. Until phase C the bank keeps its own title, exam date and lecture names (D5). */
function metaProblems({ bank, variants, meta }: Course, id: string, isFile: (file: string) => boolean): string[] {
  const problems: string[] = [];
  const lectures = new Set(bank.questions.map(question => String(question.lecture)));
  const papers = new Set(bank.questions.flatMap(question => (question.paper === undefined ? [] : [question.paper])));
  const { sampleQuestionId, slide } = meta.tour;

  if (meta.id !== id) problems.push(`course.json id ${meta.id} differs from its folder ${id}`);
  if (meta.title !== bank.title) problems.push(`course.json title ${meta.title} differs from the bank's ${bank.title}`);
  if (meta.examDate !== (bank.examDate ?? null))
    problems.push(`course.json examDate ${String(meta.examDate)} differs from the bank's ${String(bank.examDate)}`);
  for (const lecture of lectures) {
    if (!Object.hasOwn(meta.lectureNames, lecture)) problems.push(`course.json names no lecture ${lecture}`);
    else if (meta.lectureNames[lecture] !== bank.lectureNames?.[lecture])
      problems.push(`course.json names lecture ${lecture} differently from the bank`);
  }
  for (const lecture of meta.nameOnlyLectures) {
    if (!lectures.has(String(lecture)))
      problems.push(`course.json nameOnlyLectures: ${String(lecture)} is no bank lecture`);
  }
  for (const paper of papers) {
    if (!Object.hasOwn(meta.paperNames, paper)) problems.push(`course.json names no paper ${paper}`);
  }
  if (!bank.questions.some(question => question.id === sampleQuestionId) || !Object.hasOwn(variants, sampleQuestionId))
    problems.push(`course.json tour: ${sampleQuestionId} is no bank question with scenario variants`);
  const preview = slide.href.replace(/^slides\/([A-Za-z0-9_-]+)\.pdf#page=(\d+)$/, "slide-previews/$1-$2.webp");
  if (!isFile(preview)) problems.push(`course.json tour: missing slide preview ${preview}`);
  return problems;
}
