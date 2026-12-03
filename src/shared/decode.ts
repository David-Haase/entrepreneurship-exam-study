// Zero-dependency decoding toolkit for untrusted input (storage, network, files, config).
// Every decoder returns a `Result` and never throws.

export type DecodeError =
  | { readonly kind: "syntax"; readonly message: string }
  | { readonly kind: "shape"; readonly path: string; readonly message: string };

export type Result<T, E = DecodeError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export type Decoder<T> = (input: unknown, path?: string) => Result<T>;

export type Dict<T> = Record<string, T>;

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

export const shapeError = (path: string, message: string): Result<never> => err({ kind: "shape", path, message });
export const invalid = (message: string, path = ""): Result<never> => shapeError(path, message);

export function formatDecodeError(error: DecodeError): string {
  return error.kind === "shape" && error.path ? `${error.path}: ${error.message}` : error.message;
}

export function isObject(value: unknown): value is Readonly<Dict<unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An object without a prototype, so keys such as `__proto__` stay ordinary data properties. */
export function emptyDict<T>(): Dict<T> {
  return Object.create(null) as Dict<T>;
}

/** The single `JSON.parse` call for untrusted text; syntax errors return a typed `Result`. */
export function parseJson(text: string): Result<unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return ok(value);
  } catch (error) {
    if (error instanceof SyntaxError) return err({ kind: "syntax", message: error.message });
    throw error;
  }
}

export function decodeJson<T>(text: string, decoder: Decoder<T>): Result<T> {
  const parsed = parseJson(text);
  return parsed.ok ? decoder(parsed.value, "") : parsed;
}

/** Decodes a URI component, returning null on malformed percent-encoding. */
export function decodeUriComponent(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

export const isString = (value: unknown): value is string => typeof value === "string";
export const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
export const isInteger = (value: unknown): value is number => Number.isInteger(value);
/** A non-negative safe integer: counters and millisecond timestamps. */
export const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some(item => item === value);
}

export function isArrayOf<T>(value: unknown, item: (entry: unknown) => entry is T): value is readonly T[] {
  return Array.isArray(value) && value.every(entry => item(entry));
}

export function isStringDict(value: unknown): value is Readonly<Dict<string>> {
  return isObject(value) && Object.values(value).every(isString);
}

const joinPath = (base: string, segment: string): string => (base ? `${base}.${segment}` : segment);

export const text: Decoder<string> = (input, path = "") =>
  typeof input === "string" ? ok(input) : shapeError(path, "expected a string");

export const integer: Decoder<number> = (input, path = "") =>
  Number.isInteger(input) ? ok(input as number) : shapeError(path, "expected an integer");

export const boolean: Decoder<boolean> = (input, path = "") =>
  typeof input === "boolean" ? ok(input) : shapeError(path, "expected a boolean");

export function literal<const T extends string | number | boolean | null>(expected: T): Decoder<T> {
  return (input, path = "") =>
    input === expected ? ok(expected) : shapeError(path, `expected ${JSON.stringify(expected)}`);
}

export function oneOf<const T extends readonly (string | number | boolean | null)[]>(values: T): Decoder<T[number]> {
  return (input, path = "") => {
    const matched = values.find(item => item === input);
    return matched !== undefined
      ? ok(matched)
      : shapeError(path, `expected one of ${values.map(item => JSON.stringify(item)).join(", ")}`);
  };
}

const optionalTag = Symbol("optional");

export type OptionalDecoder<T> = Decoder<T | undefined> & { readonly [optionalTag]: true };

function isOptionalDecoder(decoder: Decoder<unknown>): decoder is OptionalDecoder<unknown> {
  return optionalTag in decoder;
}

export function optional<T>(decoder: Decoder<T>): OptionalDecoder<T> {
  const decode = (input: unknown, path = ""): Result<T | undefined> =>
    input === undefined ? ok(undefined) : decoder(input, path);
  return Object.assign(decode, { [optionalTag]: true as const });
}

export function nullable<T>(decoder: Decoder<T>): Decoder<T | null> {
  return (input, path = "") => (input === null ? ok(null) : decoder(input, path));
}

export function array<T>(item: Decoder<T>): Decoder<T[]> {
  return (input, path = "") => {
    if (!Array.isArray(input)) return shapeError(path, "expected an array");
    const items: T[] = [];
    for (let index = 0; index < input.length; index += 1) {
      const decoded = item(input[index], `${path}[${String(index)}]`);
      if (!decoded.ok) return decoded;
      items.push(decoded.value);
    }
    return ok(items);
  };
}

export function record<T>(value: Decoder<T>, keyCheck?: (key: string) => string | null): Decoder<Dict<T>> {
  return (input, path = "") => {
    if (!isObject(input)) return shapeError(path, "expected an object");
    const out = emptyDict<T>();
    for (const [key, entry] of Object.entries(input)) {
      const entryPath = joinPath(path, key);
      const keyProblem = keyCheck?.(key) ?? null;
      if (keyProblem !== null) return shapeError(entryPath, keyProblem);
      const decoded = value(entry, entryPath);
      if (!decoded.ok) return decoded;
      out[key] = decoded.value;
    }
    return ok(out);
  };
}

type ShapeResult<S extends Record<string, Decoder<unknown>>> = {
  [K in keyof S as S[K] extends OptionalDecoder<unknown> ? never : K]: S[K] extends Decoder<infer T> ? T : never;
} & {
  [K in keyof S as S[K] extends OptionalDecoder<unknown> ? K : never]?: S[K] extends OptionalDecoder<infer T>
    ? T
    : never;
};

function unexpectedKey(input: Readonly<Dict<unknown>>, shape: Record<string, Decoder<unknown>>): string | undefined {
  return Object.keys(input).find(key => !Object.hasOwn(shape, key));
}

export function object<S extends Record<string, Decoder<unknown>>>(
  shape: S,
  options: { readonly extra?: "keep" | "reject" } = {}
): Decoder<ShapeResult<S>> {
  const rejectExtra = options.extra === "reject";
  return (input, path = "") => {
    if (!isObject(input)) return shapeError(path, "expected an object");
    const extra = rejectExtra ? unexpectedKey(input, shape) : undefined;
    if (extra !== undefined) return shapeError(joinPath(path, extra), `unexpected key "${extra}"`);
    const out: Dict<unknown> = {};
    for (const [key, decoder] of Object.entries(shape)) {
      const value = input[key];
      if (value === undefined && isOptionalDecoder(decoder)) continue;
      const decoded = decoder(value, joinPath(path, key));
      if (!decoded.ok) return decoded;
      out[key] = decoded.value;
    }
    return ok(out as ShapeResult<S>);
  };
}

export function refine<T>(decoder: Decoder<T>, predicate: (value: T) => boolean, message: string): Decoder<T> {
  return (input, path = "") => {
    const decoded = decoder(input, path);
    if (!decoded.ok) return decoded;
    return predicate(decoded.value) ? decoded : shapeError(path, message);
  };
}

/** Validates with `decoder` and returns the original input reference unchanged. */
export function guard<T>(decoder: Decoder<T>): Decoder<T> {
  return (input, path = "") => {
    const decoded = decoder(input, path);
    return decoded.ok ? ok(input as T) : decoded;
  };
}

/** Validates with a predicate returning a message or null, returning the original input reference unchanged. */
export function guardBy<T>(check: (value: unknown) => string | null): Decoder<T> {
  return (input, path = "") => {
    const problem = check(input);
    return problem === null ? ok(input as T) : shapeError(path, problem);
  };
}
