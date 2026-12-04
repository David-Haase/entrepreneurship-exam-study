import {
  decodeUriComponent,
  guardBy,
  invalid,
  isArrayOf,
  isBoolean,
  isCalendarDate,
  isInteger,
  isObject,
  isOneOf,
  isString,
  isStringDict,
  ok,
  type Dict,
  type Result
} from "../../shared/decode.ts";
import type { Bank, FigureFallback, Question, ScenarioSample } from "./types.ts";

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

const headerChecks: readonly Check<Fields>[] = [
  bank => (bank["schemaVersion"] === 1 ? null : "Unsupported schemaVersion; expected 1."),
  bank => (nonEmpty(bank["id"]) ? null : "The bank needs a non-empty id."),
  bank => (nonEmpty(bank["title"]) ? null : "The bank needs a title."),
  bank => (Array.isArray(bank["questions"]) ? null : "The bank needs a questions array."),
  ({ examDate }) =>
    examDate === undefined || isCalendarDate(examDate)
      ? null
      : "examDate must be a real calendar date in YYYY-MM-DD format.",
  ({ lectureNames }) =>
    lectureNames === undefined || isObject(lectureNames)
      ? null
      : "lectureNames must be an object keyed by lecture number.",
  ({ lectureNames }) =>
    !isObject(lectureNames) || Object.values(lectureNames).every(isString)
      ? null
      : "lectureNames values must be strings.",
  ({ sourceFiles }) => (sourceFiles === undefined || isObject(sourceFiles) ? null : "sourceFiles must be an object."),
  ({ sourceFiles }) => sourceGroupProblem(sourceFiles, "slides"),
  ({ sourceFiles }) => sourceGroupProblem(sourceFiles, "papers"),
  ({ figureFallbacks }) => figureFallbacksProblem(figureFallbacks),
  ({ preservedProgressSignatures }) =>
    preservedProgressSignatures === undefined || isStringDict(preservedProgressSignatures)
      ? null
      : "preservedProgressSignatures must map signatures to strings.",
  ({ revision }) => (revision === undefined || isString(revision) ? null : "revision must be a string.")
];

function sourceGroupProblem(sourceFiles: unknown, group: "slides" | "papers"): string | null {
  const paths = isObject(sourceFiles) ? sourceFiles[group] : undefined;
  if (paths === undefined || (isObject(paths) && Object.values(paths).every(safeRelativePath))) return null;
  return `sourceFiles.${group} must map ids to safe relative paths.`;
}

function isFigureFallback(value: unknown): value is FigureFallback {
  return (
    isObject(value) &&
    safeRelativePath(value["path"]) &&
    isString(value["figureRevision"]) &&
    isString(value["data"]) &&
    /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(value["data"])
  );
}

function figureFallbacksProblem(fallbacks: unknown): string | null {
  if (fallbacks === undefined) return null;
  if (!isObject(fallbacks)) return "figureFallbacks must map question ids to inline images.";
  return Object.values(fallbacks).every(isFigureFallback) ? null : "figureFallbacks contains an invalid path or image.";
}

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
const kinds = ["original", "generated", "lecture"] as const;

const booleanFieldChecks: readonly Check<Fields>[] = ["selfAssess", "ungraded", "disputed"].map(
  key => (q: Fields) => (q[key] === undefined || isBoolean(q[key]) ? null : `${key} must be a boolean.`)
);

const textFieldChecks: readonly Check<Fields>[] = [
  "figureAlt",
  "figureCaption",
  "disputeNote",
  "contextTitle",
  "slideSourceTitle"
].map(key => (q: Fields) => (q[key] === undefined || isString(q[key]) ? null : `${key} must be a string.`));

const questionChecks: readonly Check<Fields>[] = [
  q => (isInteger(q["lecture"]) ? null : "lecture must be an integer."),
  q => (isOneOf(kinds, q["kind"]) ? null : "invalid kind."),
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
  if (q["kind"] === "original" && (count < 2 || count > 4)) return "originals require two to four options.";
  if (q["kind"] === "lecture" && count === 1) return "lecture questions need zero or at least two options.";
  return null;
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
  if (q["answer"] === null && optionCount(q) > 0 && !(q["ungraded"] === true && q["disputed"] !== true))
    return "answer:null requires ungraded:true.";
  if (q["disputed"] === true && !isInteger(q["answer"])) return "disputed questions need the official answer index.";
  return null;
}

function originalProblem(q: Fields): string | null {
  if (q["kind"] !== "original") return null;
  const { paper, number } = q;
  const paperValid = isString(paper) && /^[A-Za-z0-9_-]+$/.test(paper);
  if (!paperValid || !(isString(number) || isInteger(number)) || !positive(q["examPage"]))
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
    isInteger(source["lecture"]) &&
    positive(source["page"]) &&
    (source["title"] === undefined || isString(source["title"]));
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

const canFillFallback = (fallbacks: Readonly<Dict<unknown>>, id: string) =>
  !Object.hasOwn(fallbacks, id) || isFigureFallback(fallbacks[id]);

// Always populates `figureFallbacks` when absent so the bank fingerprint stays stable across loads.
export function withCompatibleEmbeddedFigures(value: unknown, embedded: Bank): unknown {
  if (!isObject(value)) return value;
  const existing = value["figureFallbacks"];
  if (existing !== undefined && !isObject(existing)) return value;
  const fallbacks: Dict<unknown> = { ...(existing ?? {}) };
  for (const question of Array.isArray(value["questions"]) ? value["questions"] : []) {
    const fallback = compatibleFallback(question, embedded.figureFallbacks ?? {});
    if (fallback && canFillFallback(fallbacks, fallback[0])) fallbacks[fallback[0]] = fallback[1];
  }
  return { ...value, figureFallbacks: fallbacks };
}

function compatibleFallback(
  question: unknown,
  defaults: Readonly<Dict<FigureFallback>>
): readonly [string, FigureFallback] | null {
  if (!isObject(question) || !isString(question["id"])) return null;
  const fallback = defaults[question["id"]];
  if (!fallback || fallback.path !== question["figure"] || fallback.figureRevision !== question["figureRevision"])
    return null;
  return [question["id"], fallback];
}

const hasSlide = (question: Question) =>
  Boolean(question.page || question.slideSourcePage || question.additionalSlideSources?.length);

function eligibleForSamples(question: Question | undefined): boolean {
  if (!question) return false;
  const graded = question.answer !== null && !question.ungraded && !question.disputed;
  const plain = !question.figure && !question.contextUrl;
  return hasSlide(question) && graded && plain && question.lecture > 0 && question.options.length === 4;
}

const isAnswerIndex = (value: unknown): value is number => isInteger(value) && value >= 0 && value < 4;

function decodeSample(value: unknown, index: number): ScenarioSample | null {
  if (!isObject(value) || Object.keys(value).length !== 5) return null;
  const { id, stem, explanation, options, answer } = value;
  const expectedId = index === 0 ? "v2" : "v3";
  const texts = nonEmpty(stem) && nonEmpty(explanation) && isArrayOf(options, nonEmpty) && options.length === 4;
  return id === expectedId && texts && isAnswerIndex(answer)
    ? { id: expectedId, stem, explanation, options, answer }
    : null;
}

function decodeSamples(id: string, value: unknown, question: Question | undefined): Result<readonly ScenarioSample[]> {
  if (!eligibleForSamples(question)) return invalid(`${id} is ineligible for scenario samples.`, id);
  const samples = Array.isArray(value) && value.length === 2 ? value.map(decodeSample) : [];
  const [second, third] = samples;
  return second && third ? ok([second, third]) : invalid(`${id} needs complete v2 and v3 samples.`, id);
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
