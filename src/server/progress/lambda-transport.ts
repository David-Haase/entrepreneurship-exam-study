import { Buffer } from "node:buffer";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { getDeployStore } from "@netlify/blobs";
import { progressApiPath } from "../../shared/progress.ts";
import { isObject } from "./http.ts";
import type { ProgressTransport, UpstreamRequest } from "./proxy.ts";

export interface LambdaProgressEvent {
  rawPath: string;
  rawQueryString?: string;
  requestContext: { http: { method: string } };
  headers?: Record<string, string>;
  body?: string | null;
  isBase64Encoded?: boolean;
}

export interface LambdaProgressResult {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  isBase64Encoded: false;
}

interface Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isCredentials(value: unknown): value is Credentials {
  return isObject(value) && isFilled(value.accessKeyId) && isFilled(value.secretAccessKey);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every(item => typeof item === "string");
}

function isLambdaResult(value: unknown): value is Partial<LambdaProgressResult> & { statusCode: number; body: string } {
  return (
    isObject(value) &&
    Number.isInteger(value.statusCode) &&
    typeof value.body === "string" &&
    value.isBase64Encoded === false &&
    (value.headers === undefined || isStringRecord(value.headers))
  );
}

async function invoke(client: LambdaClient, functionName: string, request: UpstreamRequest): Promise<Response> {
  const { method, query, headers, body, signal } = request;
  const event: LambdaProgressEvent = {
    rawPath: progressApiPath,
    rawQueryString: query,
    requestContext: { http: { method } },
    headers,
    ...(body && { body: Buffer.from(body).toString("base64"), isBase64Encoded: true })
  };
  const { StatusCode, FunctionError, Payload } = await client.send(
    new InvokeCommand({
      FunctionName: functionName,
      InvocationType: "RequestResponse",
      Payload: Buffer.from(JSON.stringify(event))
    }),
    { abortSignal: signal }
  );
  if (StatusCode !== 200 || FunctionError || !Payload) throw new Error("AWS progress invocation failed");

  const result: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Payload));
  if (!isLambdaResult(result)) throw new Error("Invalid AWS progress response");
  return new Response(result.body, { status: result.statusCode, headers: result.headers });
}

/** Invokes the private progress Lambda with the invoke-only credentials kept in the deploy's Blobs store. */
export function createLambdaTransport(): ProgressTransport {
  let cached: (Credentials & { region: string; client: LambdaClient }) | undefined;

  function clientFor(region: string, { accessKeyId, secretAccessKey }: Credentials): LambdaClient {
    if (cached?.region !== region || cached.accessKeyId !== accessKeyId || cached.secretAccessKey !== secretAccessKey) {
      // Release the sockets of the client for the previous credentials; Lambda runs one request per instance at a time.
      cached?.client.destroy();
      const client = new LambdaClient({ region, credentials: { accessKeyId, secretAccessKey } });
      cached = { region, accessKeyId, secretAccessKey, client };
    }
    return cached.client;
  }

  return {
    async connect() {
      const { ESHIP_AWS_PROGRESS_FUNCTION: functionName, ESHIP_AWS_PROGRESS_REGION: region } = process.env;
      if (!functionName) throw new Error("AWS progress function is not configured");
      if (!region) throw new Error("AWS progress invocation region is missing");

      const store = getDeployStore({ name: "study-sync-private", consistency: "strong" });
      const credentials: unknown = await store.get("aws-lambda-invoke", { type: "json" });
      if (!isCredentials(credentials)) throw new Error("AWS progress invocation credentials are missing");
      const client = clientFor(region, credentials);
      return request => invoke(client, functionName, request);
    }
  };
}
