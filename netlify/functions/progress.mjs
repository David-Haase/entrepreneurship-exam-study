const progressEndpoint = "https://entrepreneurship-study.johannakrickow.chatgpt.site/api/progress";
const maxBody = 1024 * 1024;
const responseHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export const config = { path: "/api/progress" };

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
  const target = new URL(progressEndpoint);
  target.search = search.toString();
  try {
    // Keep existing resume links valid while using a separate upstream profile for the reset.
    const profile = new TextEncoder().encode(`study-progress-v2:${authorization.slice(7)}`);
    const digest = await crypto.subtle.digest("SHA-256", profile);
    const upstreamKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const body = request.method === "PUT" ? await request.arrayBuffer() : undefined;
    if (body && body.byteLength > maxBody) {
      return Response.json({ error: "progress_too_large" }, { status: 413, headers: responseHeaders });
    }
    const upstream = await fetch(target, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${upstreamKey}`,
        "Content-Type": request.headers.get("Content-Type") || "application/json"
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(6000)
    });
    if (!upstream.headers.get("Content-Type")?.startsWith("application/json")) throw new Error("Invalid progress response");
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...responseHeaders, "Content-Type": "application/json; charset=utf-8" }
    });
  } catch {
    return Response.json({ error: "progress_unavailable" }, { status: 503, headers: responseHeaders });
  }
}
