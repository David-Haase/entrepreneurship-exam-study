// Platform interfaces for the state services. The browser effect homes implement them in production and unit tests
// supply fakes, keeping services free of direct platform globals.
import type { Result } from "../../shared/decode.ts";

export interface StorageFailure {
  readonly message: string;
}

/** One Web Storage area. Storage can be disabled or full, so every call reports failure instead of throwing. */
export interface KeyValueStore {
  read(key: string): Result<string | null, StorageFailure>;
  write(key: string, value: string): Result<null, StorageFailure>;
  remove(key: string): Result<null, StorageFailure>;
}

/**
 * Runs `task` while this tab holds the named lock so tabs never interleave a read and a write of the same key;
 * browsers without Web Locks run `task` at once. Never rejects: an error thrown by `task` comes back as `err`.
 */
export type ExclusiveRunner = (name: string, task: () => void) => Promise<Result<null, unknown>>;

export interface BrowserStorage {
  readonly local: KeyValueStore;
  readonly session: KeyValueStore;
  readonly exclusive: ExclusiveRunner;
}

export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Current local Date. */
  date(): Date;
  /** High-resolution epoch milliseconds for draft ordering. */
  preciseNow(): number;
}

export interface RandomSource {
  /** A number in [0, 1). */
  next(): number;
  /** `bytes` cryptographically random bytes as lowercase hex. */
  hex(bytes: number): string;
}

export interface HttpFailure {
  readonly message: string;
}

export interface HttpRequest {
  readonly method?: "GET" | "PUT";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly keepalive?: boolean;
  /** Abort the request after this many milliseconds. */
  readonly timeoutMs?: number;
}

export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<Result<unknown, HttpFailure>>;
}

/** Uncached requests; network failures, timeouts and unreadable JSON bodies return `err` instead of rejecting. */
export interface Http {
  send(url: string, request?: HttpRequest): Promise<Result<HttpResponse, HttpFailure>>;
}
