const MAX_BODY_BYTES = 1024 * 1024;
const MAX_RECORDS = 4096;
const MAX_ID_LENGTH = 256;
const MAX_SIGNATURE_LENGTH = 1024;
const INVALID_ID_CHARACTERS = /[\p{Cc}\p{Cs}]/u;
const OBJECT_PROPERTY_NAMES = new Set(Object.getOwnPropertyNames(Object.prototype));
const utf8 = new TextEncoder();

const responseHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff"
};

function jsonError(status, error, headers = {}) {
  return Response.json({ error }, { status, headers: { ...responseHeaders, ...headers } });
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isId(value) {
  return typeof value === "string" && value.length <= MAX_ID_LENGTH &&
    value.trim().length > 0 && !INVALID_ID_CHARACTERS.test(value);
}

function isValidProgress(value) {
  if (!isObject(value) || Object.keys(value).length !== 2 ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      value.revision >= Number.MAX_SAFE_INTEGER || !isObject(value.records)) {
    return false;
  }

  const records = Object.entries(value.records);
  return records.length <= MAX_RECORDS && records.every(([id, entry]) =>
    isId(id) && !OBJECT_PROPERTY_NAMES.has(id) && isObject(entry) &&
    Object.keys(entry).length === 2 && typeof entry.signature === "string" &&
    entry.signature.length > 0 && entry.signature.length <= MAX_SIGNATURE_LENGTH &&
    isObject(entry.record)
  );
}

async function readProgress(request) {
  if (request.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return { error: jsonError(415, "expected_json") };
  }
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) {
    return { error: jsonError(413, "progress_too_large") };
  }
  if (!request.body) return { error: jsonError(400, "invalid_progress") };

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return { error: jsonError(413, "progress_too_large") };
      }
      text += decoder.decode(value, { stream: true });
    }
    const progress = JSON.parse(text + decoder.decode());
    return isValidProgress(progress) ? { progress } : { error: jsonError(400, "invalid_progress") };
  } catch {
    return { error: jsonError(400, "invalid_progress") };
  } finally {
    reader.releaseLock();
  }
}

async function profileHash(key) {
  const digest = await crypto.subtle.digest("SHA-256", utf8.encode(key));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function handleProgress(request, store, url) {
  if (request.method !== "GET" && request.method !== "PUT") {
    return jsonError(405, "method_not_allowed", { Allow: "GET, PUT" });
  }
  const authorization = /^(\S+) ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") || "");
  if (authorization?.[1].toLowerCase() !== "bearer") {
    return jsonError(401, "invalid_sync_key", { "WWW-Authenticate": "Bearer" });
  }
  const key = authorization[2];

  const banks = url.searchParams.getAll("bank");
  if (banks.length !== 1 || !isId(banks[0])) return jsonError(400, "invalid_bank");
  const [bank] = banks;
  try {
    const profile = await profileHash(key);
    if (request.method === "GET") {
      const progress = await store.read(profile, bank, request.signal) ?? { revision: 0, records: {} };
      return Response.json(progress, { headers: responseHeaders });
    }

    const { error, progress } = await readProgress(request);
    if (error) return error;

    const { revision, records } = progress;
    let recordsJson;
    try {
      recordsJson = JSON.stringify(records);
    } catch {
      return jsonError(400, "invalid_progress");
    }
    if (utf8.encode(recordsJson).byteLength > MAX_BODY_BYTES) {
      return jsonError(413, "progress_too_large");
    }

    const saved = await store.write(profile, bank, revision, recordsJson, request.signal);
    if (saved === "frozen") return jsonError(503, "progress_unavailable", { "Retry-After": "30" });
    if (!saved) return jsonError(409, "revision_conflict");
    return Response.json({ revision: revision + 1, records }, { headers: responseHeaders });
  } catch {
    return jsonError(503, "progress_unavailable");
  }
}

// Real profile hashes are exactly 64 hexadecimal characters.
const frozenProfile = "@study-progress-cutover";
const freezeCheck = "SELECT 1 FROM study_progress WHERE profile_hash = ? AND bank_id = ''";

function d1ProgressStore(database) {
  return {
    async read(profile, bank) {
      const row = await database.prepare(`
        SELECT revision, records FROM study_progress WHERE profile_hash = ? AND bank_id = ?
      `).bind(profile, bank).first();
      return row ? { revision: row.revision, records: JSON.parse(row.records) } : null;
    },
    async write(profile, bank, revision, records) {
      // Check the cutover flag and compare the profile revision in the same statement as the write.
      const result = revision === 0
        ? await database.prepare(`
            INSERT INTO study_progress (profile_hash, bank_id, revision, records)
            SELECT ?, ?, 1, ? WHERE NOT EXISTS (${freezeCheck})
            ON CONFLICT (profile_hash, bank_id) DO NOTHING
          `).bind(profile, bank, records, frozenProfile).run()
        : await database.prepare(`
            UPDATE study_progress SET revision = revision + 1, records = ?
            WHERE profile_hash = ? AND bank_id = ? AND revision = ? AND NOT EXISTS (${freezeCheck})
          `).bind(records, profile, bank, revision, frozenProfile).run();
      if (result.meta.changes > 0) return true;
      return await database.prepare(freezeCheck).bind(frozenProfile).first() ? "frozen" : false;
    }
  };
}

function migrationAuthorized(request, secret) {
  if (!/^[a-f0-9]{64}$/.test(secret || "")) return false;
  const supplied = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("Authorization") || "")?.[1];
  if (!supplied) return false;
  let difference = 0;
  for (let index = 0; index < secret.length; index += 1) {
    difference |= secret.charCodeAt(index) ^ supplied.charCodeAt(index);
  }
  return difference === 0;
}

async function handleMigration(request, env, url) {
  if (!migrationAuthorized(request, env.ESHIP_MIGRATION_KEY)) return jsonError(404, "not_found");
  if (request.method !== "GET" && request.method !== "POST") {
    return jsonError(405, "method_not_allowed", { Allow: "GET, POST" });
  }
  try {
    if (request.method === "POST") {
      const action = url.searchParams.get("action");
      if (action === "freeze") {
        await env.DB.prepare(`
          INSERT INTO study_progress (profile_hash, bank_id, revision, records)
          VALUES (?, '', 1, '{}') ON CONFLICT (profile_hash, bank_id) DO NOTHING
        `).bind(frozenProfile).run();
      } else if (action === "thaw") {
        await env.DB.prepare("DELETE FROM study_progress WHERE profile_hash = ? AND bank_id = ''")
          .bind(frozenProfile).run();
      } else {
        return jsonError(400, "invalid_migration_action");
      }
    }
    const frozen = Boolean(await env.DB.prepare(freezeCheck).bind(frozenProfile).first());
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM study_progress WHERE profile_hash <> ?")
      .bind(frozenProfile).first();
    if (request.method === "POST" || !url.searchParams.has("page")) {
      return Response.json({ frozen, count: count.count }, { headers: responseHeaders });
    }
    const profile = url.searchParams.get("profile") ?? "";
    const bank = url.searchParams.get("bank") ?? "";
    if ((profile || bank) && (!/^[a-f0-9]{64}$/.test(profile) || !isId(bank))) {
      return jsonError(400, "invalid_migration_cursor");
    }
    const { results: rows } = await env.DB.prepare(`
      SELECT profile_hash, bank_id, revision, records FROM study_progress
      WHERE profile_hash <> ? AND (profile_hash, bank_id) > (?, ?)
      ORDER BY profile_hash, bank_id LIMIT 4
    `).bind(frozenProfile, profile, bank).all();
    const last = rows.at(-1);
    const next = last ? { profile: last.profile_hash, bank: last.bank_id } : null;
    return Response.json({ frozen, rows, next }, { headers: responseHeaders });
  } catch {
    return jsonError(503, "progress_unavailable");
  }
}

function serve(request, body, contentType) {
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { ...responseHeaders, "Content-Type": contentType }
  });
}

export function createWorker(appHtml, questionBank, figures = {}, assetPaths = [], scenarioVariants = null) {
  const assets = new Set(assetPaths);
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/api/progress") return handleProgress(request, d1ProgressStore(env.DB), url);
      if (url.pathname === "/api/progress-migration") return handleMigration(request, env, url);
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return jsonError(404, "not_found");
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonError(405, "method_not_allowed", { Allow: "GET, HEAD" });
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        return serve(request, appHtml, "text/html; charset=utf-8");
      }
      if (url.pathname === "/questions.json") {
        return serve(request, questionBank, "application/json; charset=utf-8");
      }
      if (url.pathname === "/variants_patch.json" && scenarioVariants !== null) {
        return serve(request, scenarioVariants, "application/json; charset=utf-8");
      }
      const figure = Object.hasOwn(figures, url.pathname) ? figures[url.pathname] : undefined;
      if (env.ASSETS && (figure || assets.has(url.pathname))) {
        const asset = await env.ASSETS.fetch(request);
        if (asset.status !== 404 || !figure) return asset;
      }
      if (figure) {
        const bytes = request.method === "GET" ? Uint8Array.from(atob(figure.data), char => char.charCodeAt(0)) : null;
        return serve(request, bytes, figure.type);
      }
      return jsonError(404, "not_found");
    }
  };
}
