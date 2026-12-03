import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipFunctions } from "@netlify/zip-it-and-ship-it";
import { readJson } from "../../scripts/lib/json.ts";
import type { LambdaProgressEvent, LambdaProgressResult } from "../../src/server/progress/lambda-transport.ts";
import {
  bankId,
  blobsEnvironment,
  invokeCredentialsUrl,
  isolatedAwsEnvironment,
  newKey,
  readProgress,
  sha256,
  startStub,
  studyClient,
  useEnvironment
} from "./support.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const functionName = "study-progress";
const credentials = { accessKeyId: "test-invoke-key", secretAccessKey: "test-invoke-secret" };

/** The `[functions] included_files` list that Netlify hands to zip-it-and-ship-it. */
function includedFiles(): string[] {
  const toml = readFileSync(path.join(root, "netlify.toml"), "utf8");
  const [, list = assert.fail("netlify.toml has no [functions] included_files")] =
    /^\[functions\]\n\s*included_files = (\[[^\]]*\])/m.exec(toml) ?? [];
  return JSON.parse(list) as string[];
}

/** Zips netlify/functions the way a Netlify build does, unpacks the archive and returns the function's main file. */
async function unpackedFunction(t: TestContext): Promise<{ unpacked: string; main: string }> {
  const out = realpathSync(mkdtempSync(path.join(tmpdir(), "progress-netlify-")));
  t.after(() => {
    rmSync(out, { recursive: true, force: true });
  });
  const results = await zipFunctions([path.join(root, "netlify/functions")], path.join(out, "zip"), {
    basePath: root,
    repositoryRoot: root,
    config: { "*": { includedFiles: includedFiles() } }
  });
  assert.equal(results.length, 1);
  const [result] = results;
  assert.ok(result);
  // V2 functions always use NFT, which leaves `@aws-sdk/*` to the runtime unless netlify.toml includes it.
  assert.deepEqual([result.name, result.bundler, result.runtimeAPIVersion], ["progress", "nft", 2]);

  const unpacked = path.join(out, "function");
  execFileSync("unzip", ["-q", result.path, "-d", unpacked]);
  const entryPoint = readFileSync(path.join(unpacked, result.entryFilename), "utf8");
  const [, mainFile = assert.fail(`unexpected entry point ${entryPoint}`)] =
    /getLambdaHandler\('([^']+)'\)/.exec(entryPoint) ?? [];
  return { unpacked, main: path.join(unpacked, mainFile) };
}

/** A Lambda endpoint that records each invocation and answers like the progress Lambda. */
async function lambdaStub(t: TestContext): Promise<{ endpoint: string; invocations: LambdaProgressEvent[] }> {
  const invocations: LambdaProgressEvent[] = [];
  let saved = { revision: 0, records: {} };
  const endpoint = await startStub(t, ({ method, url, headers, body }) => {
    assert.equal(method, "POST");
    assert.equal(url.pathname, `/2015-03-31/functions/${functionName}/invocations`);
    assert.equal(headers["x-amz-invocation-type"], "RequestResponse");
    assert.match(
      String(headers.authorization),
      /^AWS4-HMAC-SHA256 Credential=test-invoke-key\/\d{8}\/eu-north-1\/lambda\//
    );
    const event = JSON.parse(body.toString("utf8")) as LambdaProgressEvent;
    invocations.push(event);
    if (event.requestContext.http.method === "PUT") {
      const { revision, records } = JSON.parse(Buffer.from(event.body ?? "", "base64").toString("utf8")) as {
        revision: number;
        records: object;
      };
      saved = { revision: revision + 1, records };
    }
    const answer: LambdaProgressResult = {
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(saved),
      isBase64Encoded: false
    };
    return { status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(answer) };
  });
  return { endpoint, invocations };
}

test("Netlify's archive ships the pinned AWS client without the question bank", async t => {
  const { unpacked, main } = await unpackedFunction(t);
  const { dependencies } = readJson(path.join(root, "package.json")) as { dependencies: Record<string, string> };
  for (const name of ["@aws-sdk/client-lambda", "@netlify/blobs"]) {
    const manifest = readJson(path.join(unpacked, "node_modules", name, "package.json")) as { version: string };
    assert.equal(manifest.version, dependencies[name], name);
    assert.ok(
      createRequire(main)
        .resolve(name)
        .startsWith(unpacked + path.sep),
      `${name} resolves outside the archive`
    );
  }
  assert.equal(existsSync(path.join(unpacked, "node_modules/@aws-sdk/client-s3")), false);
  // The proxy needs only the bank's id and revision (currentBank); the 500 KB bank stays out of the function.
  assert.ok(statSync(main).size < 100_000, `${path.basename(main)} is ${String(statSync(main).size)} bytes`);
});

test("Netlify's archive invokes the Lambda with the pinned AWS client", async t => {
  const { main } = await unpackedFunction(t);
  const { endpoint, invocations } = await lambdaStub(t);
  useEnvironment(t, {
    ...isolatedAwsEnvironment,
    ...blobsEnvironment,
    AWS_ENDPOINT_URL_LAMBDA: endpoint,
    ESHIP_AWS_PROGRESS_FUNCTION: functionName,
    ESHIP_AWS_PROGRESS_REGION: "eu-north-1"
  });
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(new Request(input, init).url, invokeCredentialsUrl, "only the Blobs store may be fetched");
    return Promise.resolve(Response.json(credentials));
  });

  const { default: progress } = (await import(pathToFileURL(main).href)) as {
    default: (request: Request) => Promise<Response>;
  };
  const key = newKey();
  const sync = studyClient(progress, key);
  const records = { "W23-24": { signature: "v1", record: { recallAttempts: 1 } } };
  assert.deepEqual(await readProgress(await sync()), { revision: 0, records: {} });
  assert.deepEqual(await readProgress(await sync({ revision: 0, records })), { revision: 1, records });

  const Authorization = `Bearer ${sha256(`study-progress-v2:${key}`)}`;
  assert.deepEqual(
    invocations.map(({ requestContext, headers, rawQueryString }) => [
      requestContext.http.method,
      rawQueryString,
      headers
    ]),
    [
      ["GET", new URLSearchParams({ bank: bankId }).toString(), { Authorization }],
      ["PUT", new URLSearchParams({ bank: bankId }).toString(), { Authorization, "Content-Type": "application/json" }]
    ]
  );
});
