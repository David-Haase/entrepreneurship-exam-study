import { currentBank, currentProgressVersion, type BankIdentity } from "../../shared/progress.ts";
import {
  isJsonMediaType,
  jsonError,
  logError,
  progressMethod,
  readBoundedBody,
  responseHeaders,
  sha256Hex,
  syncKey,
  unavailable,
  type ErrorReporter
} from "./http.ts";

export interface UpstreamRequest {
  method: "GET" | "PUT";
  /** The forwarded `bank` parameters; everything else stays at the proxy. */
  query: string;
  /** `Content-Type` only on a PUT that sent one; the API refuses a missing or wrong one with 415. */
  headers: { Authorization: string; "Content-Type"?: string };
  body?: Uint8Array;
  signal: AbortSignal;
}

/** Sends one request to the progress API behind the proxy, resolving whatever access it needs on each call. */
export type Upstream = (request: UpstreamRequest) => Promise<Response>;

export interface ProxyOptions {
  /** The main bank, whose saves need its current revision. */
  bank?: BankIdentity;
  onError?: ErrorReporter;
}

const upstreamTimeout = 6000;

/** Saving needs the current app: its progress version on every bank, and its bank revision on the main bank (D15). */
function isCurrentApp(search: URLSearchParams, bank: BankIdentity): boolean {
  return (
    search.get("progressVersion") === currentProgressVersion &&
    (search.get("bank") !== bank.id || search.get("bankRevision") === bank.revision)
  );
}

/** The method and sync key of a request the proxy forwards, or the 405, 401 or 410 that refuses it. */
function admit(request: Request, bank: BankIdentity): { method: "GET" | "PUT"; key: string } | Response {
  const method = progressMethod(request.method);
  if (method instanceof Response) return method;
  const key = syncKey(request);
  if (key instanceof Response) return key;
  // Reads stay open to every app version, because apps before phase C show a 410 on GET as an outage (F6).
  if (method === "PUT" && !isCurrentApp(new URL(request.url).searchParams, bank)) {
    return jsonError(410, "reload_after_bank_update");
  }
  return { method, key };
}

/** The request for the upstream, or null once the body exceeds the limit. A body stream that fails to read throws. */
async function upstreamRequest(request: Request, method: "GET" | "PUT", key: string): Promise<UpstreamRequest | null> {
  const body = method === "PUT" ? await readBoundedBody(request) : undefined;
  if (body === null) return null;
  const banks = new URL(request.url).searchParams.getAll("bank");
  const contentType = method === "PUT" ? request.headers.get("Content-Type") : null;
  return {
    method,
    query: new URLSearchParams(banks.map((bank): [string, string] => ["bank", bank])).toString(),
    headers: {
      // Keep existing resume links valid while using a separate upstream profile for the reset.
      Authorization: `Bearer ${sha256Hex(`study-progress-v2:${key}`)}`,
      ...(contentType !== null && { "Content-Type": contentType })
    },
    ...(body !== undefined && { body }),
    signal: AbortSignal.timeout(upstreamTimeout)
  };
}

/** The upstream's status and JSON body under the proxy's own headers; anything but JSON is an outage. */
function relay(response: Response): Response {
  if (!isJsonMediaType(response.headers.get("Content-Type"))) throw new Error("Invalid progress response");
  return new Response(response.body, {
    status: response.status,
    headers: { ...responseHeaders, "Content-Type": "application/json; charset=utf-8" }
  });
}

async function proxy(
  request: Request,
  upstream: Upstream,
  { bank, onError }: Required<ProxyOptions>
): Promise<Response> {
  const admitted = admit(request, bank);
  if (admitted instanceof Response) return admitted;
  try {
    const forwarded = await upstreamRequest(request, admitted.method, admitted.key);
    if (!forwarded) return jsonError(413, "progress_too_large");
    return relay(await upstream(forwarded));
  } catch (error) {
    return unavailable(error, onError);
  }
}

/** The public progress endpoint: refuses what it can, then forwards to `upstream` under a derived key. */
export function createProgressProxy(
  upstream: Upstream,
  { bank = currentBank, onError = logError }: ProxyOptions = {}
): (request: Request) => Promise<Response> {
  return request => proxy(request, upstream, { bank, onError });
}
