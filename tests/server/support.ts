import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { ProgressStore } from "../../src/server/progress/api.ts";
import { createMemoryProgressStore } from "../../src/server/progress/memory-store.ts";
import {
  currentBank,
  currentProgressVersion,
  type ProgressDocument,
  type ProgressEntry
} from "../../src/shared/progress.ts";

export const { id: bankId, revision: bankRevision } = currentBank;
export const bank = "Études am Montag 📝";

export const newKey = () => randomBytes(32).toString("hex");
export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** The stored profile behind a resume key: the proxy derives an upstream key, which the API hashes again. */
export const storedProfile = (key: string) => sha256(sha256(`study-progress-v2:${key}`));

/** One byte more than the 1 MiB body limit, sent in chunks without a Content-Length. */
export function oversizedBody(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    }
  });
}

export async function readProgress(response: Response): Promise<ProgressDocument> {
  assert.equal(response.status, 200);
  return (await response.json()) as ProgressDocument;
}

export function entryOf(progress: ProgressDocument, id: string): ProgressEntry {
  const entry = progress.records[id];
  assert.ok(entry, `missing record ${id}`);
  return entry;
}

/** A memory store that also lists the profile and bank of every accepted write. */
export function recordingStore(): { store: ProgressStore; saved: { profile: string; bank: string }[] } {
  const store = createMemoryProgressStore();
  const saved: { profile: string; bank: string }[] = [];
  return {
    saved,
    store: {
      read: (...args) => store.read(...args),
      async write(slot, ...rest) {
        const accepted = await store.write(slot, ...rest);
        if (accepted) saved.push({ ...slot });
        return accepted;
      }
    }
  };
}

type Api = (request: Request) => Promise<Response>;

/** Talks to a progress proxy like the current study app on the main bank, except for the `query` overrides. */
export function studyClient(
  api: Api,
  key: string,
  query: Record<string, string> = {}
): (body?: unknown) => Promise<Response> {
  const url = new URL("https://study.example/api/progress");
  url.search = new URLSearchParams({
    bank: bankId,
    bankRevision,
    progressVersion: currentProgressVersion,
    ...query
  }).toString();
  return body =>
    api(
      new Request(url, {
        method: body === undefined ? "GET" : "PUT",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) })
      })
    );
}

/** Sets environment variables for one test and restores the previous values afterwards. */
export function useEnvironment(t: TestContext, values: Record<string, string | undefined>): void {
  const previous = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(entries)) {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    }
  };
  apply(values);
  t.after(() => {
    apply(previous);
  });
}

export interface StoredObject {
  body: string;
  /** Left out to store an object S3 would never return. */
  etag?: string;
}

function readMockObject(stored: StoredObject | undefined) {
  if (!stored) return Promise.reject(Object.assign(new Error("missing"), { name: "NoSuchKey" }));
  return Promise.resolve({ Body: { transformToString: () => Promise.resolve(stored.body) }, ETag: stored.etag });
}

function putPreconditionFailed(
  input: { IfMatch?: string | undefined; IfNoneMatch?: string | undefined },
  stored: StoredObject | undefined
): boolean {
  if (input.IfNoneMatch === "*" && stored) return true;
  return Boolean(input.IfMatch) && input.IfMatch !== stored?.etag;
}

/**
 * An in-memory S3 bucket named `test-bucket` behind `S3Client.prototype.send`, with ETags and the conditional writes
 * of the S3 store. `fail` makes every later call reject.
 */
export function mockS3Bucket(t: TestContext) {
  const objects = new Map<string, StoredObject>();
  const puts: {
    Key?: string | undefined;
    IfMatch?: string | undefined;
    IfNoneMatch?: string | undefined;
    ContentType?: string | undefined;
  }[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  let version = 0;
  let failure: Error | undefined;
  t.mock.method(S3Client.prototype, "send", (command: unknown, options?: { abortSignal?: AbortSignal }) => {
    signals.push(options?.abortSignal);
    if (failure) return Promise.reject(failure);
    assert.ok(command instanceof GetObjectCommand || command instanceof PutObjectCommand);
    assert.equal(command.input.Bucket, "test-bucket");
    const { Key = "" } = command.input;
    const stored = objects.get(Key);
    if (command instanceof GetObjectCommand) return readMockObject(stored);
    const { Body, IfMatch, IfNoneMatch, ContentType } = command.input;
    puts.push({ Key, IfMatch, IfNoneMatch, ContentType });
    if (putPreconditionFailed(command.input, stored)) {
      return Promise.reject(Object.assign(new Error("precondition"), { $metadata: { httpStatusCode: 412 } }));
    }
    assert.ok(typeof Body === "string");
    objects.set(Key, { body: Body, etag: String(++version) });
    return Promise.resolve({});
  });
  return { objects, puts, signals, fail: (error: Error) => (failure = error) };
}

/** Keeps the AWS SDK on dummy credentials, away from local AWS configuration. */
export const isolatedAwsEnvironment = {
  AWS_ACCESS_KEY_ID: "test-access-key",
  AWS_SECRET_ACCESS_KEY: "test-secret-key",
  AWS_SESSION_TOKEN: undefined,
  AWS_PROFILE: undefined,
  AWS_ENDPOINT_URL: undefined,
  AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: undefined,
  AWS_CONFIG_FILE: "/nonexistent/aws-config",
  AWS_SHARED_CREDENTIALS_FILE: "/nonexistent/aws-credentials",
  AWS_EC2_METADATA_DISABLED: "true"
};

export const blobsContext = {
  deployID: "testdeploy",
  siteID: "testsite",
  token: "blob-test-token",
  primaryRegion: "eu-central-1",
  edgeURL: "https://cached.example",
  uncachedEdgeURL: "https://uncached.example"
};
export const blobsEnvironment = { NETLIFY_BLOBS_CONTEXT: Buffer.from(JSON.stringify(blobsContext)).toString("base64") };
/** Where `@netlify/blobs` reads the Lambda invoke credentials of the test deploy. */
export const invokeCredentialsUrl =
  "https://uncached.example/region:eu-central-1/testsite/deploy:testdeploy:study-sync-private/aws-lambda-invoke";

export interface StubRequest {
  method: string;
  url: URL;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface StubResponse {
  status: number;
  headers?: OutgoingHttpHeaders;
  body?: string;
}

/**
 * Serves `respond` on a local port in place of an AWS endpoint and returns its origin.
 * A failed assertion inside `respond` answers 599 and fails the test once it ends.
 */
export async function startStub(t: TestContext, respond: (request: StubRequest) => StubResponse): Promise<string> {
  let failure: Error | undefined;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const { method = "", headers } = request;
      try {
        const answer = respond({
          method,
          url: new URL(request.url ?? "/", "http://stub.invalid"),
          headers,
          body: Buffer.concat(chunks)
        });
        response.writeHead(answer.status, answer.headers).end(answer.body);
      } catch (error) {
        failure ??= error instanceof Error ? error : new Error(String(error));
        response.writeHead(599).end();
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (failure !== undefined) throw failure;
  });
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}
