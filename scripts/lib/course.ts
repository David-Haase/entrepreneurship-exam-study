import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const defaultCourseId = "tum-entrepreneurship";
const contentRoot = path.resolve(import.meta.dirname, "../../content/courses");

interface BankQuestion {
  id: string;
  figure?: string;
}

export interface Bank {
  id: string;
  revision: string;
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
}

export function coursePaths(id = defaultCourseId) {
  const root = path.join(contentRoot, id);
  return {
    root,
    questions: path.join(root, "questions.json"),
    variants: path.join(root, "scenario-variants.json"),
    publicDir: path.join(root, "public")
  };
}

const readJson = (file: string): unknown => JSON.parse(readFileSync(file, "utf8"));

export function loadCourse(id = defaultCourseId): Course {
  const paths = coursePaths(id);
  const bank = readJson(paths.questions) as Bank;
  return {
    bank,
    bankJson: JSON.stringify(bank),
    variantsJson: JSON.stringify(readJson(paths.variants)),
    bootstrapJson: JSON.stringify({ ...bank, questions: [] }).replaceAll("<", "\\u003c")
  };
}

function listFiles(directory: string, prefix = ""): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory()
      ? listFiles(path.join(directory, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`]
  );
}

/** Lists problems that would make the served site differ from the bank's references. */
export function courseProblems(course: Course, id = defaultCourseId): string[] {
  const { publicDir } = coursePaths(id);
  const expected = new Set<string>();
  const problems: string[] = [];
  const isFile = (file: string) => statSync(path.join(publicDir, file), { throwIfNoEntry: false })?.isFile() === true;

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
