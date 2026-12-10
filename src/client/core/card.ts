import type { CourseMeta } from "../../shared/course.ts";
import type { Variants } from "./bank-schema.ts";
import { bankIdentity } from "./fingerprint.ts";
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

export function shuffle<T>(items: readonly T[], random: Random): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    const current = copy[index];
    const picked = copy[other];
    if (current !== undefined && picked !== undefined) {
      copy[index] = picked;
      copy[other] = current;
    }
  }
  return copy;
}

export function isPinnedOption(option: string): boolean {
  return /^(All|None) of the above\b/i.test(option.trimStart());
}

export function shuffleOptionOrder(options: readonly string[], random: Random): number[] {
  const order: number[] = [];
  const pinned: number[] = [];
  for (const [index, option] of options.entries()) {
    (isPinnedOption(option) ? pinned : order).push(index);
  }
  return [...shuffle(order, random), ...pinned];
}

export function ensureOptionOrder(question: Question, entry: SessionItem, random: Random): readonly number[] {
  if (entry.optionOrder?.length === question.options.length) return entry.optionOrder;
  entry.optionOrder = shuffleOptionOrder(question.options, random);
  return entry.optionOrder;
}

export function selectedOption(session: DeepReadonly<Pick<Session, "selected">>): number | null {
  return session.selected;
}

export function samplingEnabledFor(question: Question, sampling: SamplingPreferences): boolean {
  return sampling.sampling.enabled && (question.kind !== "original" || sampling.examSamples.enabled);
}

export function sampleCountFor(questionId: string, variants: Variants): number {
  const list = variants.get(questionId);
  return list?.length ? list.length + 1 : 0;
}

export function maximumSampleCount(variants: Variants): number {
  let count = 1;
  for (const samples of variants.values()) count = Math.max(count, samples.length + 1);
  return count;
}

export function startingSampleFor(count: number, sampling: SamplingPreferences): number {
  return Math.min(sampling.startSample?.number ?? 1, count);
}

export function nextSampleForRecord(
  record: Pick<ProgressRecord, "recallCorrect"> | undefined,
  count: number,
  start: number
): number {
  return ((((record?.recallCorrect ?? 0) % count) + start - 1) % count) + 1;
}

export function initialSample(
  question: Question,
  context: Pick<SampleContext, "mode" | "record" | "variants" | "sampling">
): Pick<SessionItem, "sampleNumber" | "sampleStart"> {
  const count = sampleCountFor(question.id, context.variants);
  if (count < 2 || context.mode !== "practice" || !samplingEnabledFor(question, context.sampling)) return {};
  const start = startingSampleFor(count, context.sampling);
  return { sampleNumber: nextSampleForRecord(context.record, count, start), ...(start > 1 && { sampleStart: start }) };
}

function resolveActiveSample(
  question: Question,
  context: Pick<SampleContext, "entry" | "record" | "sampling">,
  count: number,
  start: number
): number {
  if (!samplingEnabledFor(question, context.sampling)) return 0;
  const saved = context.entry.sampleNumber;
  if (saved && saved > 0 && saved <= count && (context.entry.sampleStart ?? 1) === start) return saved;
  return nextSampleForRecord(context.record, count, start);
}

function saveActiveSample({ session, entry }: SampleContext, sample: number, start: number): void {
  const previous = entry.sampleNumber ?? 0;
  if (sample !== previous && (sample > 1 || previous > 1)) {
    delete entry.optionOrder;
    session.selected = null;
  }
  if (sample > 0 && start > 1) entry.sampleStart = start;
  else delete entry.sampleStart;
  entry.sampleNumber = sample;
}

export function studySampleNumber(question: Question, context: SampleContext): number {
  const { mode, session, entry, variants, preview } = context;
  const count = sampleCountFor(question.id, variants);
  if (count < 2 || mode !== "practice" || preview) return 0;
  if (session.feedback) return session.feedback.sample || 0;
  if (entry.id !== question.id) return 0;
  const start = startingSampleFor(count, context.sampling);
  const sampleNumber = resolveActiveSample(question, context, count, start);
  saveActiveSample(context, sampleNumber, start);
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
}

export function explanationForDisplay(
  question: Question,
  optionOrder: readonly number[],
  overrides?: CourseMeta["explanationOverrides"]
): string {
  const override = overrides?.[question.id];
  const base =
    override && override.signature === bankIdentity({ id: question.id, question })
      ? override.explanation
      : question.explanation;
  const position = (letter: string) => optionOrder.indexOf(letter.charCodeAt(0) - 65) + 1;
  return base.replace(
    /(\b[Oo]ptions? )([A-E])(?: (and|or) ([A-E]))?\b/g,
    (text: string, ...groups: [string, string, string | undefined, string | undefined, number, string]) => {
      const [label, first, join, second] = groups;
      const firstPos = position(first);
      const secondPos = second ? position(second) : null;
      if (!firstPos || secondPos === 0) return text;
      return secondPos !== null
        ? `${label}${String(firstPos)} ${join ?? ""} ${String(secondPos)}`
        : `${label}${String(firstPos)}`;
    }
  );
}
