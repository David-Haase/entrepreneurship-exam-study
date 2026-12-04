import type { Result } from "../../shared/decode.ts";

export interface StorageFailure {
  readonly message: string;
}

export interface KeyValueStore {
  read(key: string): Result<string | null, StorageFailure>;
  write(key: string, value: string): Result<null, StorageFailure>;
  remove(key: string): Result<null, StorageFailure>;
  keys(): Result<readonly string[], StorageFailure>;
}

export type ExclusiveRunner = (name: string, task: () => void) => Promise<Result<null, unknown>>;

export interface BrowserStorage {
  readonly local: KeyValueStore;
  readonly session: KeyValueStore;
  readonly exclusive: ExclusiveRunner;
}

export interface Clock {
  now(): number;
  date(): Date;
  preciseNow(): number;
}

export interface RandomSource {
  next(): number;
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
  readonly timeoutMs?: number;
}

export interface HttpResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<Result<unknown, HttpFailure>>;
}

export interface Http {
  send(url: string, request?: HttpRequest): Promise<Result<HttpResponse, HttpFailure>>;
}
