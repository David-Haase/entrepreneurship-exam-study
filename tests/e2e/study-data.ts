import { readFile } from "node:fs/promises";
import { baseUrl } from "./base-url.ts";

export interface Question {
  id: string;
  lecture: number;
  kind: "original" | "generated" | "lecture" | "recording";
  stem: string;
  options: string[];
  answer: number | null;
  explanation: string;
  page: number | null;
  paper?: string;
  number?: number | string;
  selfAssess?: boolean;
  ungraded?: boolean;
}

export interface Bank {
  schemaVersion: number;
  id: string;
  revision?: string;
  questions: Question[];
}

export interface CourseInfo {
  id: string;
  title: string;
  examDate: string | null;
  paperNames: Record<string, string>;
  optionalPapers?: string[];
  historicalLectures?: number[];
  sourceFiles: { slides: Record<string, string>; papers: Record<string, string> };
  explanationOverrides?: Record<string, string>;
}

export interface Sample {
  id: string;
  stem: string;
  options: string[];
  answer: number;
  explanation: string;
}

export interface Card {
  id: string;
  sample: number;
  stem: string;
  options: string[];
  answer: number | null;
  explanation: string;
  question: Question;
}

export interface StudyData {
  bank: Bank;
  course: CourseInfo;
  variants: Record<string, Sample[]>;
  cards: Card[];
  defaultQuestionCount: number;
}

let studyDataPromise: Promise<StudyData> | undefined;

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`${path} returned HTTP ${String(response.status)}`);
  return (await response.json()) as T;
}

function buildCards(bank: Bank, variants: Record<string, Sample[]>): Card[] {
  return bank.questions.flatMap((question): Card[] => [
    { ...question, sample: 1, question },
    ...(variants[question.id] ?? []).map((sample, index) => ({
      id: question.id,
      sample: index + 2,
      stem: sample.stem,
      options: sample.options,
      answer: sample.answer,
      explanation: sample.explanation,
      question
    }))
  ]);
}

export function studyData(): Promise<StudyData> {
  studyDataPromise ??= (async () => {
    const courseUrl = new URL("../../content/courses/tum-entrepreneurship/course.json", import.meta.url);
    const [bank, variants, courseText] = await Promise.all([
      fetchJson<Bank>("/questions.json"),
      fetchJson<Record<string, Sample[]>>("/variants_patch.json"),
      readFile(courseUrl, "utf8")
    ]);
    const course = JSON.parse(courseText) as CourseInfo;
    const defaultQuestionCount = bank.questions.filter(
      question =>
        !course.optionalPapers?.includes(question.paper ?? "") && !course.historicalLectures?.includes(question.lecture)
    ).length;
    return { bank, course, variants, cards: buildCards(bank, variants), defaultQuestionCount };
  })();
  return studyDataPromise;
}
