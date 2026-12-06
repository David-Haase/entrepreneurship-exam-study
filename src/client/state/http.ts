import { err, ok, type Result } from "../../shared/decode.ts";
import type { Http, HttpFailure, HttpRequest, HttpResponse } from "./ports.ts";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

function wrapResponse(response: Response): HttpResponse {
  return {
    ok: response.ok,
    status: response.status,
    async json(): Promise<Result<unknown, HttpFailure>> {
      try {
        const body: unknown = await response.json();
        return ok(body);
      } catch (error) {
        return err({ message: errorMessage(error) });
      }
    }
  };
}

function buildInit({ method, headers, body, keepalive, timeoutMs }: HttpRequest): RequestInit {
  const init: RequestInit = { cache: "no-store" };
  if (method) init.method = method;
  if (timeoutMs !== undefined) init.signal = AbortSignal.timeout(timeoutMs);
  if (headers) init.headers = headers;
  if (body !== undefined) init.body = body;
  if (keepalive !== undefined) init.keepalive = keepalive;
  return init;
}

export const browserHttp: Http = {
  async send(url, request = {}) {
    try {
      return ok(wrapResponse(await fetch(url, buildInit(request))));
    } catch (error) {
      return err({ message: errorMessage(error) });
    }
  }
};

export async function fetchText(url: string): Promise<Result<string, HttpFailure>> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return response.ok ? ok(await response.text()) : err({ message: `HTTP ${String(response.status)}` });
  } catch (error) {
    return err({ message: errorMessage(error) });
  }
}
