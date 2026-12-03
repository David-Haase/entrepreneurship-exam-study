import mainBank from "../../../content/courses/tum-entrepreneurship/questions.json" with { type: "json" };
import { currentProgressVersion } from "../../shared/progress.ts";
import { isJsonMediaType, jsonError, readBoundedBody, responseHeaders, sha256Hex, syncKey } from "./http.ts";

export interface UpstreamRequest {
  method: "GET" | "PUT";
  /** The forwarded `bank` parameters; everything else stays at the proxy. */
  query: string;
  headers: { Authorization: string; "Content-Type": string };
  body?: Uint8Array;
  signal: AbortSignal;
}

export type Upstream = (request: UpstreamRequest) => Promise<Response>;

export interface ProgressTransport {
  /** Resolves upstream access once for every proxied request. */
  connect(): Promise<Upstream>;
}

const upstreamTimeout = 6000;

/** Saving needs the current app: its progress version on every bank, and its bank revision on the main bank (D15). */
function isCurrentApp(search: URLSearchParams): boolean {
  return (
    search.get("progressVersion") === currentProgressVersion &&
    (search.get("bank") !== mainBank.id || search.get("bankRevision") === mainBank.revision)
  );
}

export function createProgressProxy(transport: ProgressTransport): (request: Request) => Promise<Response> {
  return async request => {
    const { method } = request;
    if (method !== "GET" && method !== "PUT") return jsonError(405, "method_not_allowed", { Allow: "GET, PUT" });
    const key = syncKey(request);
    if (key instanceof Response) return key;
    const search = new URL(request.url).searchParams;
    // Reads stay open to every app version, because apps before phase C show a 410 on GET as an outage (F6).
    if (method === "PUT" && !isCurrentApp(search)) return jsonError(410, "reload_after_bank_update");

    try {
      const body = method === "PUT" ? await readBoundedBody(request) : undefined;
      if (body === null) return jsonError(413, "progress_too_large");
      const upstream = await transport.connect();
      const response = await upstream({
        method,
        query: new URLSearchParams(search.getAll("bank").map((bank): [string, string] => ["bank", bank])).toString(),
        headers: {
          // Keep existing resume links valid while using a separate upstream profile for the reset.
          Authorization: `Bearer ${sha256Hex(`study-progress-v2:${key}`)}`,
          "Content-Type": request.headers.get("Content-Type") || "application/json"
        },
        body,
        signal: AbortSignal.timeout(upstreamTimeout)
      });
      if (!isJsonMediaType(response.headers.get("Content-Type"))) throw new Error("Invalid progress response");
      return new Response(response.body, {
        status: response.status,
        headers: { ...responseHeaders, "Content-Type": "application/json; charset=utf-8" }
      });
    } catch {
      return jsonError(503, "progress_unavailable");
    }
  };
}
