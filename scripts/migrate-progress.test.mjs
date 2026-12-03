import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createS3ProgressStore } from "../netlify/functions/lib/progress-s3.mjs";
import { createWorker, handleProgress } from "../worker/index.js";
import { createLocalD1 } from "./local-d1.mjs";
import { exportSnapshot, importSnapshot } from "./migrate-progress.mjs";

test("rehearses the complete D1 to S3 transition including retries and failed imports", async t => {
  const directory = await mkdtemp(join(tmpdir(), "study-cutover-"));
  const d1 = createLocalD1();
  t.after(async () => {
    d1.sqlite.close();
    await rm(directory, { recursive: true, force: true });
  });
  const worker = createWorker("", "");
  const secret = "a".repeat(64);
  const env = { DB: d1.binding, ESHIP_MIGRATION_KEY: secret };
  const destination = new Map();
  let version = 0;
  const client = {
    async send(command) {
      const { Key, Body, IfMatch, IfNoneMatch } = command.input;
      const previous = destination.get(Key);
      if (command instanceof GetObjectCommand) {
        if (!previous) throw Object.assign(new Error(), { name: "NoSuchKey" });
        return { ETag: previous.ETag, Body: { transformToString: async () => previous.body } };
      }
      assert.ok(command instanceof PutObjectCommand);
      if ((IfNoneMatch === "*" && previous) || (IfMatch && IfMatch !== previous?.ETag)) {
        throw Object.assign(new Error(), { $metadata: { httpStatusCode: 412 } });
      }
      destination.set(Key, { ETag: String(++version), body: Body });
    }
  };
  const store = createS3ProgressStore(client, "private-fixtures");
  function request(path, credential, params, method, body) {
    const url = new URL(path, "https://study.invalid");
    url.search = new URLSearchParams(params);
    return new Request(url, {
      method,
      headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  }
  const fromD1 = (key, bank, body) => worker.fetch(request(
    "/api/progress", key, { bank }, body === undefined ? "GET" : "PUT", body
  ), env);
  const fromS3 = (key, bank, body) => {
    const req = request("/api/progress", key, { bank }, body === undefined ? "GET" : "PUT", body);
    return handleProgress(req, store, new URL(req.url));
  };
  const source = async (params, method = "GET") => {
    const result = await worker.fetch(request("/api/progress-migration", secret, params, method), env);
    assert.equal(result.status, 200);
    return result.json();
  };

  const fixture = Array.from({ length: 11 }, (_, i) => ({
    key: String(i).padStart(64, "0"),
    bank: i % 2 ? "Practice v6" : "Älterer Kurs",
    revision: 1,
    records: { Q1: {
      signature: "question-1",
      record: { recallCorrect: i, schedule: [2, 4], parked: i === 2, memo: i === 0 ? "é".repeat(120_000) : "" }
    } }
  }));
  for (const { key, bank, records } of fixture) {
    assert.equal((await fromD1(key, bank, { revision: 0, records })).status, 200);
  }
  const rolling = join(directory, "rolling.json");
  const cutover = join(directory, "cutover.json");
  await assert.rejects(exportSnapshot(cutover, true, source), /Freeze the source/);
  assert.equal(await exportSnapshot(rolling, false, source), fixture.length);
  await assert.rejects(importSnapshot(rolling, client, "private-fixtures"), /Only a frozen/);
  assert.equal(destination.size, 0);

  // Capture an active user's last successful old-backend save, including its incremented revision.
  const active = fixture[0];
  active.records.Q1.record.recallCorrect += 1;
  const lastOldSave = await fromD1(active.key, active.bank, { revision: active.revision, records: active.records });
  active.revision = (await lastOldSave.json()).revision;
  assert.equal(active.revision, 2);
  assert.deepEqual(await source({ action: "freeze" }, "POST"), { frozen: true, count: fixture.length });

  const unsynced = structuredClone(active.records);
  unsynced.Q1.record.recallCorrect += 1;
  assert.equal((await fromD1(active.key, active.bank, { revision: active.revision, records: unsynced })).status, 503);
  assert.equal(await exportSnapshot(cutover, true, source), fixture.length);
  assert.equal((await stat(cutover)).mode & 0o777, 0o600);
  assert.equal(await importSnapshot(cutover, client, "private-fixtures"), fixture.length);
  assert.equal(await importSnapshot(cutover, client, "private-fixtures"), fixture.length);
  assert.equal(version, fixture.length);
  for (const { key, bank, revision, records } of fixture) {
    assert.deepEqual(await (await fromS3(key, bank)).json(), { revision, records });
  }

  const retry = await fromS3(active.key, active.bank, { revision: active.revision, records: unsynced });
  assert.deepEqual(await retry.json(), { revision: 3, records: unsynced });
  assert.equal((await fromS3(active.key, active.bank, { revision: active.revision, records: active.records })).status, 409);

  const corrupt = join(directory, "corrupt.json");
  const changed = JSON.parse(await readFile(cutover, "utf8"));
  changed.rows[0].revision += 1;
  await writeFile(corrupt, JSON.stringify(changed), { mode: 0o600 });
  await assert.rejects(importSnapshot(corrupt, client, "private-fixtures"), /checksum mismatch/);
  await assert.rejects(importSnapshot(cutover, client, "private-fixtures"), /destination profile differs/);
  assert.deepEqual(await (await fromS3(active.key, active.bank)).json(), { revision: 3, records: unsynced });
});
