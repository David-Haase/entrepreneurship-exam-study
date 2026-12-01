import { questionBankId, questionBankRevision, retiredQuestionIds, revisedQuestionSignatures } from "./lib/retired-questions.mjs";

const progressEndpoint = "https://entrepreneurship-study.johannakrickow.chatgpt.site/api/progress";
const maxBody = 1024 * 1024;
const responseHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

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
  const currentClient = search.get("bankRevision") === questionBankRevision && search.get("progressVersion") === "2";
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
    if (prune && body && contentType.split(";", 1)[0].trim().toLowerCase() === "application/json") {
      try {
        const progress = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
        const retained = withoutObsoleteRecords(progress);
        if (retained !== progress) body = JSON.stringify(retained);
      } catch { /* Leave invalid payloads for the upstream validator. */ }
    }

    const signal = AbortSignal.timeout(6000);
    const send = (method, body, type = contentType) => fetch(target, {
      method,
      headers: {
        Authorization: `Bearer ${upstreamKey}`,
        "Content-Type": type
      },
      body,
      redirect: "error",
      signal
    });
    const upstream = await send(request.method, body);
    return prune && request.method === "GET" ? await pruneStoredProgress(upstream, send) : relay(upstream);
  } catch {
    return Response.json({ error: "progress_unavailable" }, { status: 503, headers: responseHeaders });
  }
}
