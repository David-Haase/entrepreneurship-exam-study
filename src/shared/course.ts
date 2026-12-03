import { array, integer, isCalendarDate, nullable, object, record, refine, text, type Decoder } from "./decode.ts";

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
  readonly tour: {
    /** A bank question with scenario variants. */
    readonly sampleQuestionId: string;
    /** The slide behind "Try expanding a slide": `slides/<deck>.pdf#page=<n>` and its title. */
    readonly slide: { readonly href: string; readonly title: string };
  };
}

const nonEmptyText = refine(text, value => /\S/.test(value), "must be a non-empty string");
const lectureNumber = refine(integer, value => value >= 0, "must be a non-negative integer");

export const decodeCourseMeta: Decoder<CourseMeta> = object(
  {
    id: refine(text, value => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value), "must be a course folder name"),
    title: nonEmptyText,
    examDate: nullable(refine(text, isCalendarDate, "must be a YYYY-MM-DD calendar date")),
    lectureNames: record(nonEmptyText, key => (/^(?:0|[1-9][0-9]*)$/.test(key) ? null : "must be a lecture number")),
    nameOnlyLectures: refine(
      array(lectureNumber),
      list => new Set(list).size === list.length,
      "must list distinct lecture numbers"
    ),
    paperNames: record(nonEmptyText, key => (/^[A-Za-z0-9_-]+$/.test(key) ? null : "must be a paper code")),
    tour: object(
      {
        sampleQuestionId: nonEmptyText,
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
        )
      },
      { extra: "reject" }
    )
  },
  { extra: "reject" }
);
