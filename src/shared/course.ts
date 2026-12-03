/**
 * Course metadata from `content/courses/<id>/course.json` (schema: `content/schemas/course.schema.json`). It stays
 * outside the fingerprinted bank (D5); the build checks it in `scripts/lib/course.ts` and the client gets it as
 * `virtual:course`.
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
