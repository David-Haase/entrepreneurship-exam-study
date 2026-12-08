import {
  decodeUriComponent,
  guardBy,
  invalid,
  isArrayOf,
  isBoolean,
  isInteger,
  isObject,
  isOneOf,
  isString,
  ok,
  type Dict,
  type Result
} from "../../shared/decode.ts";
import { isProgressRecordId } from "../../shared/ids.ts";
import { isProgressBankId } from "../../shared/progress.ts";
import { isTranscriptRange } from "../../shared/transcript.ts";
import { questionKinds, type Bank, type Question, type ScenarioSample } from "./types.ts";

type Fields = Readonly<Dict<unknown>>;
type Check<T> = (value: T) => string | null;

export type Variants = ReadonlyMap<string, readonly ScenarioSample[]>;

export function safeRelativePath(path: unknown): path is string {
  if (typeof path !== "string" || !path || path.startsWith("/") || path.includes("\\") || path.includes(":"))
    return false;
  const parts = decodeUriComponent(path)?.split("/");
  return parts !== undefined && !parts.includes("..") && !parts.includes(".") && parts.every(part => part.length > 0);
}

const firstProblem = <T>(checks: readonly Check<T>[], value: T): string | null => {
  for (const check of checks) {
    const problem = check(value);
    if (problem !== null) return problem;
  }
  return null;
};
const nonEmpty = (value: unknown): value is string => isString(value) && value.trim().length > 0;
const positive = (value: unknown) => isInteger(value) && value >= 1;
const positiveOrNull = (value: unknown) => value === undefined || value === null || positive(value);
const paperCode = (value: unknown): value is string => isString(value) && /^[A-Za-z0-9_-]+$/.test(value);

const bankKeys = new Set(["schemaVersion", "id", "questions", "revision"]);
const slideSourceKeys = new Set(["lecture", "page", "title", "stem"]);
const questionKeys = new Set([
  "id",
  "lecture",
  "kind",
  "stem",
  "options",
  "answer",
  "explanation",
  "concept",
  "page",
  "slideTitle",
  "slideLecture",
  "slideSourceLecture",
  "slideSourcePage",
  "slideSourceTitle",
  "additionalSlideSources",
  "paper",
  "number",
  "examPage",
  "keyPage",
  "figure",
  "figureRevision",
  "figureAlt",
  "figureCaption",
  "contextUrl",
  "contextTitle",
  "transcript",
  "selfAssess",
  "ungraded",
  "relatedOriginals"
]);

const unexpectedField = (value: Fields, allowed: ReadonlySet<string>): string | undefined =>
  Object.keys(value).find(key => !allowed.has(key));

const headerChecks: readonly Check<Fields>[] = [
  bank => {
    const extra = unexpectedField(bank, bankKeys);
    return extra === undefined ? null : `Unexpected bank field "${extra}".`;
  },
  bank => (bank["schemaVersion"] === 1 ? null : "Unsupported schemaVersion; expected 1."),
  bank => (isProgressBankId(bank["id"]) ? null : "The bank id cannot be used to save progress."),
  bank => (Array.isArray(bank["questions"]) ? null : "The bank needs a questions array."),
  ({ revision }) => (revision === undefined || isString(revision) ? null : "revision must be a string.")
];

const requiredFields = [
  "id",
  "lecture",
  "kind",
  "stem",
  "options",
  "answer",
  "explanation",
  "concept",
  "page",
  "slideTitle"
];

const booleanFieldChecks: readonly Check<Fields>[] = ["selfAssess", "ungraded"].map(
  key => (q: Fields) => (q[key] === undefined || isBoolean(q[key]) ? null : `${key} must be a boolean.`)
);

const textFieldChecks: readonly Check<Fields>[] = [
  "figureAlt",
  "figureCaption",
  "contextTitle",
  "slideSourceTitle"
].map(key => (q: Fields) => (q[key] === undefined || isString(q[key]) ? null : `${key} must be a string.`));

const questionChecks: readonly Check<Fields>[] = [
  q => {
    const extra = unexpectedField(q, questionKeys);
    return extra === undefined ? null : `unexpected field "${extra}".`;
  },
  q => (isInteger(q["lecture"]) ? null : "lecture must be an integer."),
  q => (isOneOf(questionKinds, q["kind"]) ? null : "invalid kind."),
  transcriptProblem,
  q =>
    ["stem", "explanation", "concept", "slideTitle"].every(key => isString(q[key]))
      ? null
      : "text fields must be strings.",
  q => (isArrayOf(q["options"], isString) ? null : "options must be an array of strings."),
  q => firstProblem(booleanFieldChecks, q),
  optionCountProblem,
  freeResponseProblem,
  answerIndexProblem,
  ungradedProblem,
  q => (q["page"] === null || positive(q["page"]) ? null : "page must be a positive integer or null."),
  q => (positiveOrNull(q["slideSourcePage"]) ? null : "slideSourcePage must be positive or null."),
  q => (q["slideLecture"] === undefined || isInteger(q["slideLecture"]) ? null : "slideLecture must be an integer."),
  q =>
    q["slideSourceLecture"] === undefined || isInteger(q["slideSourceLecture"])
      ? null
      : "slideSourceLecture must be an integer.",
  originalProblem,
  figureProblem,
  q => firstProblem(textFieldChecks, q),
  q => (additionalSourcesValid(q["additionalSlideSources"]) ? null : additionalSourcesMessage),
  ({ relatedOriginals }) =>
    relatedOriginals === undefined || isArrayOf(relatedOriginals, nonEmpty)
      ? null
      : "relatedOriginals must be an array of question ids.",
  ({ contextUrl }) =>
    contextUrl === undefined || (isString(contextUrl) && /^https:\/\/[^\s]+$/.test(contextUrl))
      ? null
      : "contextUrl must be a direct HTTPS link."
];

const additionalSourcesMessage = "additionalSlideSources entries need lecture, page, and optional title.";

const optionCount = (q: Fields) => (Array.isArray(q["options"]) ? q["options"].length : 0);

function optionCountProblem(q: Fields): string | null {
  const count = optionCount(q);
  if (q["kind"] === "generated" && count !== 4) return "generated questions require four options.";
  if (q["kind"] === "recording" && count !== 4) return "recording questions require four options.";
  if (q["kind"] === "original" && (count < 2 || count > 4)) return "originals require two to four options.";
  if (q["kind"] === "lecture" && count === 1) return "lecture questions need zero or at least two options.";
  return null;
}

function transcriptProblem({ kind, transcript }: Fields): string | null {
  if (kind === "recording")
    return isTranscriptRange(transcript) ? null : "recording questions need a transcript time range.";
  return transcript === undefined ? null : "transcript is only supported for recording questions.";
}

function freeResponseProblem(q: Fields): string | null {
  const selfAssessed = q["kind"] === "lecture" && q["selfAssess"] === true && q["answer"] === null;
  return optionCount(q) === 0 && !selfAssessed
    ? "free response needs lecture kind, answer:null and selfAssess:true."
    : null;
}

function answerIndexProblem(q: Fields): string | null {
  const { answer } = q;
  const valid = answer === null || (isInteger(answer) && answer >= 0 && answer < optionCount(q));
  return valid ? null : "answer must be null or a valid zero-based option index.";
}

function ungradedProblem(q: Fields): string | null {
  return q["answer"] === null && optionCount(q) > 0 && q["ungraded"] !== true
    ? "answer:null requires ungraded:true."
    : null;
}

function optionalExamFieldProblem(q: Fields): string | null {
  if (q["paper"] !== undefined && !paperCode(q["paper"])) return "paper must be a paper code.";
  if (q["number"] !== undefined && !(isString(q["number"]) || isInteger(q["number"])))
    return "number must be a string or integer.";
  if (q["examPage"] !== undefined && !positive(q["examPage"])) return "examPage must be a positive integer.";
  return positiveOrNull(q["keyPage"]) ? null : "keyPage must be positive or null.";
}

function originalProblem(q: Fields): string | null {
  if (q["kind"] !== "original") return optionalExamFieldProblem(q);
  const { paper, number } = q;
  if (!paperCode(paper) || !(isString(number) || isInteger(number)) || !positive(q["examPage"]))
    return "original questions need paper, number and examPage.";
  return positiveOrNull(q["keyPage"]) ? null : "keyPage must be positive or null.";
}

function figureProblem(q: Fields): string | null {
  const { figure, figureRevision } = q;
  if (figure !== undefined && !safeRelativePath(figure)) return "figure must be a safe relative path.";
  if (figureRevision !== undefined && !(isString(figureRevision) && /^[a-f0-9]{64}$/.test(figureRevision)))
    return "figureRevision must be a SHA-256 hash.";
  return null;
}

function additionalSourcesValid(sources: unknown): boolean {
  if (sources === undefined) return true;
  const valid = (source: unknown) =>
    isObject(source) &&
    unexpectedField(source, slideSourceKeys) === undefined &&
    isInteger(source["lecture"]) &&
    positive(source["page"]) &&
    (source["title"] === undefined || isString(source["title"])) &&
    (source["stem"] === undefined || isString(source["stem"]));
  return Array.isArray(sources) && sources.every(valid);
}

const idLabel = (id: unknown, missing: string) =>
  id && (typeof id === "string" || typeof id === "number" || typeof id === "boolean") ? String(id) : missing;

function questionsProblem(questions: readonly unknown[]): string | null {
  const ids = new Set<string>();
  for (const question of questions) {
    if (!isObject(question)) return "Every question must be an object.";
    const { id } = question;
    if (requiredFields.some(key => !(key in question)))
      return `Question ${idLabel(id, "(unknown)")} is missing a required field.`;
    if (!isString(id) || !id || ids.has(id))
      return `Question ids must be non-empty and unique (${idLabel(id, "unknown")}).`;
    if (!isProgressRecordId(id)) return `Question id ${JSON.stringify(id)} cannot be used to save progress.`;
    ids.add(id);
    const problem = firstProblem(questionChecks, question);
    if (problem !== null) return `${id}: ${problem}`;
  }
  return null;
}

const bankGuard = guardBy<Bank>(value => {
  if (!isObject(value)) return "The bank must be a JSON object.";
  return (
    firstProblem(headerChecks, value) ?? questionsProblem(Array.isArray(value["questions"]) ? value["questions"] : [])
  );
});

// Returns the input reference unchanged because the bank fingerprint hashes every field.
export function decodeBank(value: unknown): Result<Bank> {
  return bankGuard(value);
}

const hasSlide = (question: Question) =>
  Boolean(question.page || question.slideSourcePage || question.additionalSlideSources?.length);

function eligibleForSamples(question: Question | undefined): boolean {
  if (!question || question.kind === "recording") return false;
  const graded = question.answer !== null && !question.ungraded;
  const plain = !question.figure && !question.contextUrl;
  return hasSlide(question) && graded && plain && question.lecture > 0 && question.options.length === 4;
}

const isAnswerIndex = (value: unknown): value is number => isInteger(value) && value >= 0 && value < 4;
const isSampleId = (value: unknown, index: number): value is ScenarioSample["id"] => value === `v${String(index + 2)}`;

function decodeSample(value: unknown, index: number): ScenarioSample | null {
  if (!isObject(value) || Object.keys(value).length !== 5) return null;
  const { id, stem, explanation, options, answer } = value;
  const texts = nonEmpty(stem) && nonEmpty(explanation) && isArrayOf(options, nonEmpty) && options.length === 4;
  return isSampleId(id, index) && texts && isAnswerIndex(answer) ? { id, stem, explanation, options, answer } : null;
}

function decodeSamples(id: string, value: unknown, question: Question | undefined): Result<readonly ScenarioSample[]> {
  if (!eligibleForSamples(question)) return invalid(`${id} is ineligible for scenario samples.`, id);
  if (!Array.isArray(value) || !value.length) return invalid(`${id} needs at least one scenario sample.`, id);
  const samples: ScenarioSample[] = [];
  for (const [index, raw] of value.entries()) {
    const sample = decodeSample(raw, index);
    if (!sample) return invalid(`${id} needs a complete v${String(index + 2)} sample.`, id);
    samples.push(sample);
  }
  return ok(samples);
}

export function decodeVariants(value: unknown, bank: Bank): Result<Variants> {
  if (!isObject(value)) return invalid("Expected a patch keyed by question ID.");
  const byId = new Map(bank.questions.map(question => [question.id, question]));
  const variants = new Map<string, readonly ScenarioSample[]>();
  for (const [id, samples] of Object.entries(value)) {
    const decoded = decodeSamples(id, samples, byId.get(id));
    if (!decoded.ok) return decoded;
    variants.set(id, decoded.value);
  }
  return ok(variants);
}
