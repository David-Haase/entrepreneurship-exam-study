import { array, boolean, count, integer, nullable, object, refine, text, type Decoder } from "./decode.ts";
import { isProgressId, isProgressRecordId, isProgressSignature } from "./ids.ts";

const maxSavedExams = 50;
export const maxExamOptions = 16;
export const maxExamItems = 60;

export interface ExamAttemptItem {
  readonly id: string;
  readonly signature: string;
  readonly sample: number;
  readonly optionOrder: readonly number[];
  readonly selected: number | null;
  readonly correct: boolean;
}

export interface ExamAttempt {
  readonly id: string;
  readonly label: string;
  readonly completedAt: number;
  readonly durationSec: number;
  readonly elapsedSec: number;
  readonly items: readonly ExamAttemptItem[];
}

function isOptionOrder(order: readonly number[]): boolean {
  return (
    order.length >= 2 &&
    order.length <= maxExamOptions &&
    order.every((entry, position) => entry >= 0 && entry < order.length && order.indexOf(entry) === position)
  );
}

const hasUniqueIds = (list: readonly { readonly id: string }[]) =>
  new Set(list.map(({ id }) => id)).size === list.length;

/** The fields of an exam item in progress and after grading; `selected` is an option index. */
export const examItemFields = {
  id: refine(text, isProgressRecordId, "must be a question ID"),
  signature: refine(text, isProgressSignature, "must be a question signature"),
  sample: count,
  optionOrder: refine(array(integer), isOptionOrder, "must list each option index once"),
  selected: nullable(integer)
};

export function examItems<T extends Pick<ExamAttemptItem, "id" | "optionOrder" | "selected">>(
  item: Decoder<T>
): Decoder<T[]> {
  const answered = refine(
    item,
    ({ optionOrder, selected }) => selected === null || optionOrder.includes(selected),
    "must select one of its options"
  );
  return refine(
    array(answered),
    list => list.length > 0 && list.length <= maxExamItems && hasUniqueIds(list),
    `must list 1 to ${String(maxExamItems)} distinct questions`
  );
}

const decodeAttempts = refine(
  array(
    object(
      {
        id: refine(text, isProgressId, "must be an exam ID"),
        label: text,
        completedAt: count,
        durationSec: count,
        elapsedSec: count,
        items: examItems(object({ ...examItemFields, correct: boolean }, { extra: "reject" }))
      },
      { extra: "reject" }
    )
  ),
  list => list.length <= maxSavedExams && hasUniqueIds(list),
  `must list up to ${String(maxSavedExams)} distinct exams`
);

export function decodeSavedExams(value: unknown): readonly ExamAttempt[] | null {
  const decoded = decodeAttempts(value);
  return decoded.ok ? decoded.value : null;
}

/** Adds the attempts not yet known by ID and keeps the newest `maxSavedExams` in the same order on every device. */
export function mergeExamAttempts(
  current: readonly ExamAttempt[],
  incoming: readonly ExamAttempt[]
): { readonly value: readonly ExamAttempt[]; readonly added: number } {
  const known = new Set(current.map(({ id }) => id));
  const merged = [...current, ...incoming.filter(({ id }) => !known.has(id))]
    .sort((a, b) => b.completedAt - a.completedAt || (a.id < b.id ? -1 : 1))
    .slice(0, maxSavedExams);
  const added = merged.filter(({ id }) => !known.has(id)).length;
  return added > 0 ? { value: merged, added } : { value: current, added: 0 };
}
