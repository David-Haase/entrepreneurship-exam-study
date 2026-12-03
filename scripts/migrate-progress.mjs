import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { progressObjectKey } from "../netlify/functions/lib/progress-s3.mjs";

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

async function source(params = {}, method = "GET") {
  const endpoint = new URL("/api/progress-migration", required("ESHIP_SITES_ORIGIN"));
  if (endpoint.protocol !== "https:" && endpoint.hostname !== "127.0.0.1") {
    throw new Error("The migration endpoint must use HTTPS");
  }
  endpoint.search = new URLSearchParams(params);
  const response = await fetch(endpoint, {
    method,
    headers: { Authorization: `Bearer ${required("ESHIP_MIGRATION_KEY")}` },
    redirect: "error",
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error(`Source replied with HTTP ${response.status}`);
  return response.json();
}

function serializeRows(rows) {
  const keys = new Set();
  return rows.map(({ profile_hash, bank_id, revision, records }) => {
    if (!/^[a-f0-9]{64}$/.test(profile_hash) || typeof bank_id !== "string" || !bank_id ||
        !Number.isSafeInteger(revision) || revision <= 0 || typeof records !== "string") {
      throw new Error("Invalid source row");
    }
    const parsed = JSON.parse(records);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid saved records");
    const key = progressObjectKey(profile_hash, bank_id);
    if (keys.has(key)) throw new Error("Duplicate source profile and bank");
    keys.add(key);
    return { key, body: `{"revision":${revision},"records":${records}}` };
  });
}

function checksum(objects) {
  const hash = createHash("sha256");
  for (const { key, body } of objects) hash.update(key).update("\0").update(body).update("\n");
  return hash.digest("hex");
}

export async function exportSnapshot(filename, requireFrozen, readSource = source) {
  const start = await readSource();
  if (requireFrozen && !start.frozen) throw new Error("Freeze the source before taking the cutover snapshot");
  let cursor = {};
  const rows = [];
  for (;;) {
    const result = await readSource({ page: "1", ...cursor });
    if (requireFrozen && !result.frozen) throw new Error("The source was unfrozen during export");
    rows.push(...result.rows);
    if (!result.next) break;
    cursor = result.next;
  }
  const end = await readSource();
  if (requireFrozen && (!end.frozen || start.count !== rows.length || end.count !== rows.length)) {
    throw new Error("Source counts changed during export");
  }
  const objects = serializeRows(rows);
  await writeFile(filename, JSON.stringify({ frozen: requireFrozen, hash: checksum(objects), rows }), { flag: "wx", mode: 0o600 });
  return objects.length;
}

export async function importSnapshot(filename, s3, Bucket) {
  const snapshot = JSON.parse(await readFile(filename, "utf8"));
  if (!snapshot.frozen) throw new Error("Only a frozen cutover snapshot may be imported");
  const objects = serializeRows(snapshot.rows);
  if (checksum(objects) !== snapshot.hash) throw new Error("Snapshot checksum mismatch");
  async function copy({ key: Key, body: Body }) {
    try {
      await s3.send(new PutObjectCommand({ Bucket, Key, Body, ContentType: "application/json", IfNoneMatch: "*" }));
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 412) throw error;
    }
    const check = await s3.send(new GetObjectCommand({ Bucket, Key }));
    if (await check.Body.transformToString() !== Body) {
      throw new Error("An existing destination profile differs from the source snapshot");
    }
  }
  for (let index = 0; index < objects.length; index += 8) {
    await Promise.all(objects.slice(index, index + 8).map(copy));
  }
  return objects.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, filename, mode] = process.argv.slice(2);
  try {
    if (action === "status") console.log(await source());
    else if (action === "freeze" || action === "thaw") console.log(await source({ action }, "POST"));
    else if (action === "export" && filename && (!mode || mode === "--frozen")) {
      const count = await exportSnapshot(filename, mode === "--frozen");
      console.log(`Exported ${count} profile/bank rows (${mode ? "cutover" : "rolling backup"}).`);
    } else if (action === "import" && filename && !mode) {
      const client = new S3Client({ region: required("ESHIP_S3_REGION") });
      const count = await importSnapshot(filename, client, required("ESHIP_S3_BUCKET"));
      console.log(`Uploaded and checked all ${count} profile/bank rows byte for byte.`);
    } else {
      throw new Error("Usage: node scripts/migrate-progress.mjs <status|freeze|thaw|export FILE [--frozen]|import FILE>");
    }
  } catch (error) {
    // Neither the export body nor AWS request details belong in deployment logs.
    console.error(error.$metadata ? `AWS storage request failed (HTTP ${error.$metadata.httpStatusCode ?? "unknown"})` : error.message);
    process.exitCode = 1;
  }
}
