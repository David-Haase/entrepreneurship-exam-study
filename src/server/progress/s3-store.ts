import { Buffer } from "node:buffer";
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { isObject } from "../../shared/decode.ts";
import type { ProgressDocument } from "../../shared/progress.ts";
import { parseSavedProgress, savedProgressJson, type ProgressSlot, type ProgressStore } from "./api.ts";

/** What every S3 request of one store call needs. */
interface S3Call {
  client: S3Client;
  bucket: string;
  abortSignal: AbortSignal;
}

export function progressObjectKey(profile: string, bank: string): string {
  return `profiles/${profile}/${Buffer.from(bank, "utf8").toString("base64url")}.json`;
}

const objectKey = ({ profile, bank }: ProgressSlot) => progressObjectKey(profile, bank);

function isMissingObject(error: unknown): boolean {
  return isObject(error) && error.name === "NoSuchKey";
}

function isFailedCondition(error: unknown): boolean {
  const status = isObject(error) && isObject(error.$metadata) ? error.$metadata.httpStatusCode : undefined;
  return status === 409 || status === 412;
}

/** The saved document and the ETag a conditional write must match, or null when nothing is saved. */
async function load(
  { client, bucket, abortSignal }: S3Call,
  Key: string
): Promise<{ progress: ProgressDocument; ETag: string } | null> {
  try {
    const { Body, ETag } = await client.send(new GetObjectCommand({ Bucket: bucket, Key }), { abortSignal });
    if (!Body || !ETag) throw new Error("Invalid saved progress");
    return { progress: parseSavedProgress(await Body.transformToString()), ETag };
  } catch (error) {
    if (isMissingObject(error)) return null;
    throw error;
  }
}

/** Writes `revision + 1` with If-None-Match on a first save and If-Match on the loaded ETag after that. */
async function write(call: S3Call, Key: string, revision: number, recordsJson: string): Promise<boolean> {
  const before = revision === 0 ? null : await load(call, Key);
  if (revision !== 0 && before?.progress.revision !== revision) return false;
  const put = new PutObjectCommand({
    Bucket: call.bucket,
    Key,
    ContentType: "application/json",
    Body: savedProgressJson(revision, recordsJson),
    ...(before ? { IfMatch: before.ETag } : { IfNoneMatch: "*" })
  });
  try {
    await call.client.send(put, { abortSignal: call.abortSignal });
    return true;
  } catch (error) {
    if (isFailedCondition(error)) return false;
    throw error;
  }
}

export function createS3ProgressStore(client: S3Client, bucket: string): ProgressStore {
  return {
    read: async (slot, abortSignal) => (await load({ client, bucket, abortSignal }, objectKey(slot)))?.progress ?? null,
    write: (slot, revision, recordsJson, abortSignal) =>
      write({ client, bucket, abortSignal }, objectKey(slot), revision, recordsJson)
  };
}
