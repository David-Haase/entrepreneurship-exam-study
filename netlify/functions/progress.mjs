import { questionBankId, questionBankRevision, retiredQuestionIds, revisedQuestionSignatures } from "./lib/retired-questions.mjs";
import { configuredS3ProgressStore } from "./lib/progress-s3.mjs";
import { handleProgress } from "../../worker/index.js";

const progressEndpoint = "https://entrepreneurship-study.johannakrickow.chatgpt.site/api/progress";
const maxBody = 1024 * 1024;
const responseHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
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

function relay(upstream) {
  if (!upstream.headers.get("Content-Type")?.startsWith("application/json")) throw new Error("Invalid progress response");
  return new Response(upstream.body, {
    status: upstream.status,
    headers: { ...responseHeaders, "Content-Type": "application/json; charset=utf-8" }
  });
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
  return Response.json(progress, { headers: responseHeaders });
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
    if (!upstream.ok) return relay(upstream);
    const stored = await upstream.json();
    const retained = withoutObsoleteRecords(stored);
    if (retained === stored) return Response.json(stored, { headers: responseHeaders });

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
  search.delete("generation");
  const prune = search.getAll("bank").length === 1 && search.get("bank") === questionBankId;
  const version = search.get("progressVersion");
  const legacyAnalytics = !["4", "5", "6"].includes(version);
  const legacyScenarios = prune && !["5", "6"].includes(version);
  const currentClient = search.get("bankRevision") === questionBankRevision && ["2", "3", "4", "5", "6"].includes(version);
  if (prune && request.method === "PUT" && !currentClient) {
    return Response.json({ error: "reload_after_bank_update" }, { status: 410, headers: responseHeaders });
  }
  search.delete("bankRevision");
  search.delete("progressVersion");
  const target = new URL(progressEndpoint);
  target.search = search.toString();
  try {
    // Keep existing resume links valid while using a separate upstream profile for the reset.
    const profile = new TextEncoder().encode(`study-progress-v2:${authorization.slice(7)}`);
    const digest = await crypto.subtle.digest("SHA-256", profile);
    const upstreamKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    let body = request.method === "PUT" ? await request.arrayBuffer() : undefined;
    if (body && body.byteLength > maxBody) {
      return Response.json({ error: "progress_too_large" }, { status: 413, headers: responseHeaders });
    }
    const contentType = request.headers.get("Content-Type") || "application/json";
    const signal = AbortSignal.timeout(6000);
    const s3 = process.env.ESHIP_PROGRESS_BACKEND === "s3" ? configuredS3ProgressStore() : null;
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
      return s3 ? handleProgress(new Request(target, init), s3, target) : fetch(target, init);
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
