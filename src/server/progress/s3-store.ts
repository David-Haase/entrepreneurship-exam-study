import { Buffer } from "node:buffer";
import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { ProgressDocument } from "../../shared/progress.ts";
import { parseSavedProgress, savedProgressJson, type ProgressStore } from "./api.ts";
import { isObject } from "./http.ts";

export function progressObjectKey(profile: string, bank: string): string {
  return `profiles/${profile}/${Buffer.from(bank, "utf8").toString("base64url")}.json`;
}

function isMissingObject(error: unknown): boolean {
  return isObject(error) && error.name === "NoSuchKey";
}

function isFailedCondition(error: unknown): boolean {
  const status = isObject(error) && isObject(error.$metadata) ? error.$metadata.httpStatusCode : undefined;
  return status === 409 || status === 412;
}

export function createS3ProgressStore(client: S3Client, bucket: string): ProgressStore {
  async function load(
    Key: string,
    abortSignal: AbortSignal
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

  return {
    async read(profile, bank, abortSignal) {
      return (await load(progressObjectKey(profile, bank), abortSignal))?.progress ?? null;
    },
    async write(profile, bank, revision, recordsJson, abortSignal) {
      const Key = progressObjectKey(profile, bank);
      const before = revision === 0 ? null : await load(Key, abortSignal);
      if (revision !== 0 && before?.progress.revision !== revision) return false;
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key,
            ContentType: "application/json",
            Body: savedProgressJson(revision, recordsJson),
            ...(before ? { IfMatch: before.ETag } : { IfNoneMatch: "*" })
          }),
          { abortSignal }
        );
        return true;
      } catch (error) {
        if (isFailedCondition(error)) return false;
        throw error;
      }
    }
  };
}
