import type { Variants } from "./bank-schema.ts";
import type {
  DeepReadonly,
  Mode,
  ProgressRecord,
  Question,
  Random,
  SamplingPreferences,
  Session,
  SessionItem
} from "./types.ts";

export interface SampleContext {
  readonly mode: Mode;
  readonly session: Session;
  readonly entry: SessionItem;
  readonly record: ProgressRecord | undefined;
  readonly variants: Variants;
  readonly sampling: SamplingPreferences;
  readonly preview: boolean;
}

export function shuffleOptionOrder(options: readonly string[], random: Random): number[] {
  const order: number[] = [];
  const pinned: number[] = [];
  for (const [index, option] of options.entries()) {
    (/^(All|None) of the above\b/i.test(option) ? pinned : order).push(index);
  }
  for (let index = order.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const current = order[index];
    const picked = order[other];
    if (current !== undefined && picked !== undefined) {
      order[index] = picked;
      order[other] = current;
    }
  }
  return [...order, ...pinned];
}

export function ensureOptionOrder(question: Question, entry: SessionItem, random: Random): readonly number[] {
  entry.optionOrder ??= shuffleOptionOrder(question.options, random);
  return entry.optionOrder;
}

export function selectedOption(session: DeepReadonly<Pick<Session, "selected" | "feedback">>): number | null {
  return (session.feedback?.sample ?? 0) > 1 ? (session.feedback?.sampleSelected ?? null) : session.selected;
}

export function samplingEnabledFor(question: Question, sampling: SamplingPreferences): boolean {
  return sampling.sampling.enabled && (question.kind !== "original" || sampling.examSamples.enabled);
}

function nextSampleForRecord(record: ProgressRecord | undefined): number {
  const correct = record?.recallCorrect;
  return typeof correct === "number" && Number.isSafeInteger(correct) && correct >= 0 ? (correct % 3) + 1 : 1;
}

function resetOptionOrderIfSampleChanged(entry: SessionItem, previous: number, next: number): void {
  if (next !== previous && (next > 1 || previous > 1)) delete entry.optionOrder;
}

export function studySampleNumber(question: Question, context: SampleContext): number {
  const { mode, session, entry, record, variants, sampling, preview } = context;
  if (!variants.has(question.id) || mode !== "practice" || preview) return 0;
  if (session.feedback) return session.feedback.sample || 0;
  if (entry.id !== question.id) return 0;
  const previousSample = entry.sampleNumber ?? 0;
  const sampleNumber = samplingEnabledFor(question, sampling) ? (entry.sampleNumber ?? nextSampleForRecord(record)) : 0;
  resetOptionOrderIfSampleChanged(entry, previousSample, sampleNumber);
  entry.sampleNumber = sampleNumber;
  return sampleNumber;
}

export function sampleQuestion(question: Question, variants: Variants, sampleNumber: number): Question {
  const sample = variants.get(question.id)?.[sampleNumber - 2];
  if (!sample) return question;
  const { stem, options, answer, explanation } = sample;
  return { ...question, stem, options, answer, explanation };
}

export function setSampleFeedback(session: Session, sampleNumber: number): void {
  if (!sampleNumber || !session.feedback) return;
  session.feedback.sample = sampleNumber;
  if (sampleNumber > 1) {
    session.feedback.sampleTitle = session.feedback.title;
    session.feedback.title = "Practice sample completed";
    session.feedback.sampleSelected = session.selected;
    session.selected = null;
  }
}

export function explanationForDisplay(
  question: Pick<Question, "id" | "explanation">,
  optionOrder: readonly number[]
): string {
  const position = (letter: string) => optionOrder.indexOf(letter.charCodeAt(0) - 65) + 1;
  const explanation = question.explanation.replace(
    /(\b[Oo]ptions? )([A-E])(?: (and|or) ([A-E]))?\b/g,
    (text: string, ...groups: unknown[]) => {
      const label = typeof groups[0] === "string" ? groups[0] : "";
      const first = typeof groups[1] === "string" ? groups[1] : "";
      const join = typeof groups[2] === "string" ? groups[2] : "";
      const second = typeof groups[3] === "string" ? groups[3] : "";
      const firstPos = position(first);
      const secondPos = second ? position(second) : null;
      if (!firstPos || secondPos === 0) return text;
      return secondPos !== null
        ? `${label}${String(firstPos)} ${join} ${String(secondPos)}`
        : `${label}${String(firstPos)}`;
    }
  );
  if (question.id === "W23-24") {
    return explanation
      .replace("novelty in C", `novelty in option ${String(position("C"))}`)
      .replace("B captures the three activities", `Option ${String(position("B"))} captures the three activities`);
  }
  if (question.id === "S25-1") {
    return explanation.replace("Both B and C", `Both options ${String(position("B"))} and ${String(position("C"))}`);
  }
  return explanation;
}
