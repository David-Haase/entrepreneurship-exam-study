import { Buffer } from "node:buffer";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

export function progressObjectKey(profileHash, bank) {
  return `profiles/${profileHash}/${Buffer.from(bank, "utf8").toString("base64url")}.json`;
}

export function createS3ProgressStore(client, bucket) {
  async function load(Key, abortSignal) {
    try {
      const { Body, ETag } = await client.send(new GetObjectCommand({ Bucket: bucket, Key }), { abortSignal });
      const progress = JSON.parse(await Body.transformToString());
      if (!ETag || !Number.isSafeInteger(progress.revision) || progress.revision <= 0 ||
          !progress.records || typeof progress.records !== "object" || Array.isArray(progress.records)) {
        throw new Error("Invalid saved progress");
      }
      return { progress, ETag };
    } catch (error) {
      if (error.name === "NoSuchKey") return null;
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
        await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key,
          ContentType: "application/json",
          Body: `{"revision":${revision + 1},"records":${recordsJson}}`,
          ...(before ? { IfMatch: before.ETag } : { IfNoneMatch: "*" })
        }), { abortSignal });
        return true;
      } catch (error) {
        if ([409, 412].includes(error.$metadata?.httpStatusCode)) return false;
        throw error;
      }
    }
  };
}
