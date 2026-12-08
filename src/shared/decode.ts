export type DecodeError =
  | { readonly kind: "syntax"; readonly message: string }
  | { readonly kind: "shape"; readonly path: string; readonly message: string };

export type Result<T, E = DecodeError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export type Decoder<T> = (input: unknown, path?: string) => Result<T>;

export type Dict<T> = Record<string, T>;

export const ok = <T>(value: T): Result<T, never> => ({ ok: true, value });
export const err = <E>(error: E): Result<never, E> => ({ ok: false, error });

const shapeError = (path: string, message: string): Result<never> => err({ kind: "shape", path, message });
export const invalid = (message: string, path = ""): Result<never> => shapeError(path, message);

export function formatDecodeError(error: DecodeError): string {
  return error.kind === "shape" && error.path ? `${error.path}: ${error.message}` : error.message;
}

export function isObject(value: unknown): value is Readonly<Dict<unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Null-prototype dict so keys such as "__proto__" stay ordinary data properties.
export function emptyDict<T>(): Dict<T> {
  return Object.create(null) as Dict<T>;
}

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

export const count: Decoder<number> = (input, path = "") =>
  isCount(input) ? ok(input) : shapeError(path, "expected a non-negative integer");

export const boolean: Decoder<boolean> = (input, path = "") =>
  isBoolean(input) ? ok(input) : shapeError(path, "expected a boolean");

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

function decodeObjectFields(
  input: Readonly<Dict<unknown>>,
  shape: Record<string, Decoder<unknown>>,
  out: Dict<unknown>,
  path: string
): Result<Dict<unknown>> {
  for (const [key, decoder] of Object.entries(shape)) {
    const value = Object.hasOwn(input, key) ? input[key] : undefined;
    if (value === undefined && isOptionalDecoder(decoder)) {
      Reflect.deleteProperty(out, key);
      continue;
    }
    const decoded = decoder(value, joinPath(path, key));
    if (!decoded.ok) return decoded;
    Object.defineProperty(out, key, { value: decoded.value, enumerable: true, writable: true, configurable: true });
  }
  return ok(out);
}

export function object<S extends Record<string, Decoder<unknown>>>(
  shape: S,
  options: { readonly extra?: "keep" | "reject" } = {}
): Decoder<ShapeResult<S>> {
  const mode = options.extra ?? "keep";
  return (input, path = "") => {
    if (!isObject(input)) return shapeError(path, "expected an object");
    const extra = mode === "reject" ? unexpectedKey(input, shape) : undefined;
    if (extra !== undefined) return shapeError(joinPath(path, extra), `unexpected key "${extra}"`);
    const decoded = decodeObjectFields(input, shape, mode === "keep" ? { ...input } : {}, path);
    return decoded.ok ? ok(decoded.value as ShapeResult<S>) : decoded;
  };
}

export function refine<T>(decoder: Decoder<T>, predicate: (value: T) => boolean, message: string): Decoder<T> {
  return (input, path = "") => {
    const decoded = decoder(input, path);
    if (!decoded.ok) return decoded;
    return predicate(decoded.value) ? decoded : shapeError(path, message);
  };
}

export function guardBy<T>(check: (value: unknown) => string | null): Decoder<T> {
  return (input, path = "") => {
    const problem = check(input);
    return problem === null ? ok(input as T) : shapeError(path, problem);
  };
}
