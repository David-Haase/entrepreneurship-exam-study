import { createHash } from "node:crypto";

export const maxBodyBytes = 1024 * 1024;

export const responseHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
} as const;

export function jsonError(status: number, error: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error }, { status, headers: { ...responseHeaders, ...headers } });
}

/** The sync key from `Authorization: Bearer <64 lowercase hex characters>`, or the 401 that refuses the request. */
export function syncKey(request: Request): string | Response {
  const [, key] = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.get("Authorization") ?? "") ?? [];
  return key ?? jsonError(401, "invalid_sync_key", { "WWW-Authenticate": "Bearer" });
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonMediaType(contentType: string | null): boolean {
  return contentType?.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Returns the body, empty if there is none, or null once it exceeds `maxBodyBytes`. */
export async function readBoundedBody(request: Request): Promise<Uint8Array | null> {
  if (Number(request.headers.get("Content-Length")) > maxBodyBytes) return null;
  if (!request.body) return new Uint8Array();

  const reader: ReadableStreamDefaultReader<Uint8Array> = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}
