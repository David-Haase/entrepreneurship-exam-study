import {
  array,
  integer,
  isCalendarDate,
  nullable,
  object,
  optional,
  record,
  refine,
  text,
  type Decoder
} from "./decode.ts";
import { transcriptPath } from "./transcript.ts";

export interface CourseSourceFiles {
  readonly slides: Readonly<Record<string, string>>;
  readonly papers: Readonly<Record<string, string>>;
  readonly transcripts?: Readonly<Record<string, string>>;
}

export interface TourPracticeQuestion {
  readonly stem: string;
  readonly options: readonly string[];
  readonly answer: number;
  readonly slideExcerpt: string;
  readonly correctFeedback: string;
  readonly incorrectFeedback: string;
  readonly assistedFeedback: string;
}

export interface ExplanationOverride {
  readonly signature: string;
  readonly explanation: string;
}

/**
 * Course metadata from `content/courses/<id>/course.json`. It stays outside the fingerprinted bank so display-name
 * changes never reset saved progress; the build checks it in `scripts/lib/course.ts` and serves it as `virtual:course`.
 */
export interface CourseMeta {
  /** The course folder name. */
  readonly id: string;
  readonly title: string;
  /** The exam day as `YYYY-MM-DD`; `null` shows "Lecture and exam practice". */
  readonly examDate: string | null;
  /** Lecture number → name. */
  readonly lectureNames: Readonly<Record<string, string>>;
  /** Lectures whose filter label is the name alone, without "Lecture <n>: ". */
  readonly nameOnlyLectures: readonly number[];
  /** Exam paper code → name. */
  readonly paperNames: Readonly<Record<string, string>>;
  /** Exam papers learners can add to the default study pool in Settings. */
  readonly optionalPapers?: readonly string[];
  /** Lectures holding past-exam material outside the current course, which learners can hide in Settings. */
  readonly historicalLectures?: readonly number[];
  /** Relative paths to course source files. */
  readonly sourceFiles: CourseSourceFiles;
  /** Optional display explanations for exact revisions of course questions. */
  readonly explanationOverrides?: Readonly<Record<string, ExplanationOverride>>;
  readonly tour: {
    /** A bank question with scenario variants. */
    readonly sampleQuestionId?: string;
    /** The slide behind "Try expanding a slide": `slides/<deck>.pdf#page=<n>` and its title. */
    readonly slide: { readonly href: string; readonly title: string };
    /** The interactive practice question shown in the first step of the quick tour. */
    readonly question: TourPracticeQuestion;
  };
}

const nonEmptyText = refine(text, value => /\S/.test(value), "must be a non-empty string");
const lectureNumber = refine(integer, value => value >= 0, "must be a non-negative integer");
const lectureList = refine(
  array(lectureNumber),
  list => new Set(list).size === list.length,
  "must list distinct lecture numbers"
);
const lectureKey = (key: string) => (/^(?:0|[1-9][0-9]*)$/.test(key) ? null : "must be a lecture number");
const paperKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? null : "must be a paper code");

const decodeSourceFiles: Decoder<CourseSourceFiles> = object(
  {
    slides: record(nonEmptyText, lectureKey),
    papers: record(nonEmptyText, paperKey),
    transcripts: optional(
      record(
        refine(text, value => transcriptPath.test(value), "must be a transcript path"),
        lectureKey
      )
    )
  },
  { extra: "reject" }
);

const decodeTourQuestion: Decoder<TourPracticeQuestion> = refine(
  object(
    {
      stem: nonEmptyText,
      options: refine(array(nonEmptyText), list => list.length === 4, "must list four answer options"),
      answer: integer,
      slideExcerpt: nonEmptyText,
      correctFeedback: nonEmptyText,
      incorrectFeedback: nonEmptyText,
      assistedFeedback: nonEmptyText
    },
    { extra: "reject" }
  ),
  question => question.answer >= 0 && question.answer < question.options.length,
  "answer must be a valid zero-based option index"
);

export const decodeCourseMeta: Decoder<CourseMeta> = object(
  {
    id: refine(text, value => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value), "must be a course folder name"),
    title: nonEmptyText,
    examDate: nullable(refine(text, isCalendarDate, "must be a YYYY-MM-DD calendar date")),
    lectureNames: record(nonEmptyText, lectureKey),
    nameOnlyLectures: lectureList,
    paperNames: record(nonEmptyText, paperKey),
    optionalPapers: optional(
      refine(
        array(refine(text, value => paperKey(value) === null, "must be a paper code")),
        list => new Set(list).size === list.length,
        "must list distinct paper codes"
      )
    ),
    historicalLectures: optional(lectureList),
    sourceFiles: decodeSourceFiles,
    explanationOverrides: optional(
      record(object({ signature: nonEmptyText, explanation: nonEmptyText }, { extra: "reject" }))
    ),
    tour: object(
      {
        sampleQuestionId: optional(nonEmptyText),
        slide: object(
          {
            href: refine(
              text,
              value => /^slides\/[A-Za-z0-9_-]+\.pdf#page=[1-9][0-9]*$/.test(value),
              "must be slides/<deck>.pdf#page=<n>"
            ),
            title: nonEmptyText
          },
          { extra: "reject" }
        ),
        question: decodeTourQuestion
      },
      { extra: "reject" }
    )
  },
  { extra: "reject" }
);
