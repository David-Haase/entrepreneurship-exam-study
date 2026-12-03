import { Buffer } from "node:buffer";
import { S3Client } from "@aws-sdk/client-s3";
import { createS3ProgressStore } from "../netlify/functions/lib/progress-s3.mjs";
import { handleProgress } from "../worker/index.js";

const client = new S3Client({});
const responseHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
};

async function lambdaResponse(response) {
  return {
    statusCode: response.status,
    headers: Object.fromEntries(response.headers),
    body: await response.text(),
    isBase64Encoded: false
  };
}

export async function handler(event) {
  if (event.rawPath !== "/api/progress") {
    return lambdaResponse(Response.json({ error: "not_found" }, { status: 404, headers: responseHeaders }));
  }
  const method = event.requestContext.http.method;
  if (method !== "GET" && method !== "PUT") {
    return lambdaResponse(Response.json({ error: "method_not_allowed" }, {
      status: 405, headers: { ...responseHeaders, Allow: "GET, PUT" }
    }));
  }

  const url = new URL("https://progress.invalid/api/progress");
  url.search = event.rawQueryString ?? "";
  const incoming = new Headers(event.headers);
  const headers = new Headers();
  for (const name of ["Authorization", "Content-Type", "Content-Length"]) {
    if (incoming.has(name)) headers.set(name, incoming.get(name));
  }
  const body = method === "PUT" && event.body != null
    ? Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8")
    : undefined;
  const request = new Request(url, { method, headers, body, signal: AbortSignal.timeout(5000) });
  const store = createS3ProgressStore(client, process.env.ESHIP_S3_BUCKET);
  return lambdaResponse(await handleProgress(request, store, url));
}
