import { Buffer } from "node:buffer";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { getDeployStore } from "@netlify/blobs";
import { questionBankId, questionBankRevision, retiredQuestionIds, revisedQuestionSignatures } from "./lib/retired-questions.mjs";

const legacyProgressEndpoint = "https://entrepreneurship-study.johannakrickow.chatgpt.site/api/progress";
const maxBody = 1024 * 1024;
const responseHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
};
const scenarioRecordId = "@study/scenario-samples";
const scenarioSignature = "study-scenario-samples/v1";

export const config = { path: "/api/progress" };

function withoutObsoleteRecords(progress) {
  const records = progress?.records;
  if (!records || typeof records !== "object" || Array.isArray(records)) return progress;
  const obsolete = Object.keys(records).filter(id =>
    retiredQuestionIds.has(id) || (revisedQuestionSignatures.has(id) &&
      records[id]?.signature !== revisedQuestionSignatures.get(id))
  );
  if (!obsolete.length) return progress;
  const retained = { ...records };
  for (const id of obsolete) delete retained[id];
  return { ...progress, records: retained };
}

let invokeClient;

async function configuredLambda() {
  const {
    ESHIP_AWS_PROGRESS_FUNCTION: functionName,
    ESHIP_AWS_PROGRESS_REGION: region
  } = process.env;
  if (!functionName) return null;
  if (!region) throw new Error("AWS progress invocation region is missing");

  const store = getDeployStore({ name: "study-sync-private", consistency: "strong" });
  const { accessKeyId, secretAccessKey } = await store.get("aws-lambda-invoke", { type: "json" }) ?? {};
  if (![accessKeyId, secretAccessKey].every(value => typeof value === "string" && value.trim())) {
    throw new Error("AWS progress invocation credentials are missing");
  }
  if (invokeClient?.region !== region || invokeClient.accessKeyId !== accessKeyId ||
      invokeClient.secretAccessKey !== secretAccessKey) {
    invokeClient = {
      region,
      accessKeyId,
      secretAccessKey,
      client: new LambdaClient({ region, credentials: { accessKeyId, secretAccessKey } })
    };
  }
  return { functionName, client: invokeClient.client };
}

async function invokeProgress({ client, functionName }, bankQuery, { method, headers, body, signal }) {
  const event = {
    rawPath: "/api/progress",
    rawQueryString: bankQuery.toString(),
    requestContext: { http: { method } },
    headers
  };
  if (body !== undefined) {
    event.body = Buffer.from(body).toString("base64");
    event.isBase64Encoded = true;
  }
  const { StatusCode, FunctionError, Payload } = await client.send(new InvokeCommand({
    FunctionName: functionName,
    InvocationType: "RequestResponse",
    Payload: Buffer.from(JSON.stringify(event))
  }), { abortSignal: signal });
  if (StatusCode !== 200 || FunctionError || !Payload) throw new Error("AWS progress invocation failed");

  const response = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Payload));
  if (!Number.isInteger(response?.statusCode) || typeof response.body !== "string" || response.isBase64Encoded !== false) {
    throw new Error("Invalid AWS progress response");
  }
  return new Response(response.body, { status: response.statusCode, headers: response.headers });
}

async function readBody(request) {
  if (Number(request.headers.get("Content-Length")) > maxBody) return null;
  if (!request.body) return new ArrayBuffer(0);

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return new Blob(chunks).arrayBuffer();
      size += value.byteLength;
      if (size > maxBody) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function relay(upstream) {
  const type = upstream.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") throw new Error("Invalid progress response");
  const headers = { ...responseHeaders, "Content-Type": "application/json; charset=utf-8" };
  for (const name of ["Allow", "Retry-After", "WWW-Authenticate"]) {
    if (upstream.headers.has(name)) headers[name] = upstream.headers.get(name);
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}

async function withoutUnsupportedAnalytics(response, version) {
  if (!response.ok) return response;
  const progress = await response.json();
  for (const { record } of Object.values(progress.records || {})) {
    delete record.activityByDay;
    if (version !== "3") {
      delete record.everIncorrect;
      delete record.firstRecallByDay;
    }
  }
  return Response.json(progress, { status: response.status, headers: response.headers });
}

function preserveAnalytics(progress, stored, version, legacyAnalytics) {
  for (const [id, entry] of Object.entries(progress.records || {})) {
    const previous = stored.records?.[id];
    if (!previous?.record || !entry?.record || typeof entry.record !== "object" ||
        Array.isArray(entry.record) || entry.signature !== previous.signature) continue;
    const storedCount = previous.record.practiceCount;
    if (Number.isSafeInteger(storedCount) && storedCount > 0) {
      const attemptsAdded = (Number(entry.record.recallAttempts) || 0) - (Number(previous.record.recallAttempts) || 0);
      const activityAdded = Object.entries(entry.record.activityByDay || {}).reduce((total, [day, events]) =>
        total + Object.keys(events || {}).filter(id => !Object.hasOwn(previous.record.activityByDay?.[day] || {}, id)).length, 0);
      const knownCount = storedCount + Math.max(0, attemptsAdded, activityAdded);
      if (Number.isSafeInteger(knownCount)) entry.record.practiceCount = knownCount;
    }
    if (!legacyAnalytics) continue;
    if (previous.record.activityByDay) entry.record.activityByDay = previous.record.activityByDay;
    if (version !== "3") {
      if (previous.record.everIncorrect || previous.record.lastResult === "incorrect") {
        entry.record.everIncorrect = true;
      }
      if (previous.record.firstRecallByDay) entry.record.firstRecallByDay = previous.record.firstRecallByDay;
    }
  }
}

async function pruneStoredProgress(upstream, send) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = relay(upstream);
    if (!response.ok) return response;
    const stored = await response.json();
    const retained = withoutObsoleteRecords(stored);
    if (retained === stored) return Response.json(stored, { status: response.status, headers: response.headers });

    // The existing revision check prevents the cleanup from overwriting a concurrent save.
    const saved = await send("PUT", JSON.stringify(retained), "application/json");
    if (saved.status !== 409) return relay(saved);
    if (attempt < 2) upstream = await send("GET");
  }
  return Response.json({ error: "progress_unavailable" }, { status: 503, headers: responseHeaders });
}

export default async function progress(request) {
  if (request.method !== "GET" && request.method !== "PUT") {
    return Response.json({ error: "method_not_allowed" }, {
      status: 405, headers: { ...responseHeaders, Allow: "GET, PUT" }
    });
  }

  const authorization = request.headers.get("Authorization");
  if (!/^Bearer [0-9a-f]{64}$/i.test(authorization || "")) {
    return Response.json({ error: "invalid_sync_key" }, {
      status: 401, headers: { ...responseHeaders, "WWW-Authenticate": "Bearer" }
    });
  }

  const search = new URL(request.url).searchParams;
  if (search.get("generation") !== "2") {
    return Response.json({ error: "reload_after_progress_reset" }, { status: 410, headers: responseHeaders });
  }
  const prune = search.getAll("bank").length === 1 && search.get("bank") === questionBankId;
  const version = search.get("progressVersion");
  const legacyAnalytics = !["4", "5", "6"].includes(version);
  const legacyScenarios = prune && !["5", "6"].includes(version);
  const currentClient = search.get("bankRevision") === questionBankRevision && ["2", "3", "4", "5", "6"].includes(version);
  if (prune && request.method === "PUT" && !currentClient) {
    return Response.json({ error: "reload_after_bank_update" }, { status: 410, headers: responseHeaders });
  }
  try {
    const bankQuery = new URLSearchParams();
    for (const bank of search.getAll("bank")) bankQuery.append("bank", bank);
    const target = new URL(legacyProgressEndpoint);
    target.search = bankQuery.toString();
    // Keep existing resume links valid while using a separate upstream profile for the reset.
    const profile = new TextEncoder().encode(`study-progress-v2:${authorization.slice(7)}`);
    const digest = await crypto.subtle.digest("SHA-256", profile);
    const upstreamKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    let body = request.method === "PUT" ? await readBody(request) : undefined;
    if (body === null) {
      return Response.json({ error: "progress_too_large" }, { status: 413, headers: responseHeaders });
    }
    const lambda = await configuredLambda();
    const contentType = request.headers.get("Content-Type") || "application/json";
    const signal = AbortSignal.timeout(6000);
    const send = (method, body, type = contentType) => {
      const init = {
        method,
        headers: {
          Authorization: `Bearer ${upstreamKey}`,
          "Content-Type": type
        },
        body,
        redirect: "error",
        signal
      };
      return lambda ? invokeProgress(lambda, bankQuery, init) : fetch(target, init);
    };
    const olderClient = version !== "6";
    if ((prune || olderClient) && body && contentType.split(";", 1)[0].trim().toLowerCase() === "application/json") {
      let progress;
      try {
        progress = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
      } catch { /* Leave invalid payloads for the upstream validator. */ }
      if (progress?.records && typeof progress.records === "object" && Number.isSafeInteger(progress.revision)) {
        const retained = prune ? withoutObsoleteRecords(progress) : progress;
        if (olderClient) {
          // A legacy client may send the whole profile without fields it cannot read.
          const previous = await send("GET");
          if (!previous.ok) return relay(previous);
          const stored = await previous.json();
          if (stored.revision === retained.revision) {
            preserveAnalytics(retained, stored, version, legacyAnalytics);
            if (legacyScenarios && stored.records?.[scenarioRecordId]?.signature === scenarioSignature) {
              retained.records[scenarioRecordId] = stored.records[scenarioRecordId];
            }
          }
          body = JSON.stringify(retained);
        }
        else if (retained !== progress) body = JSON.stringify(retained);
      }
    }
    const upstream = await send(request.method, body);
    const response = prune && request.method === "GET" ? await pruneStoredProgress(upstream, send) : relay(upstream);
    return legacyAnalytics ? await withoutUnsupportedAnalytics(response, version) : response;
  } catch {
    return Response.json({ error: "progress_unavailable" }, { status: 503, headers: responseHeaders });
  }
}
