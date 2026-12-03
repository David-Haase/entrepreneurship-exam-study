import { Buffer } from "node:buffer";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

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

let store;
export function configuredS3ProgressStore() {
  if (store) return store;
  const { ESHIP_S3_BUCKET, ESHIP_S3_REGION, ESHIP_S3_ACCESS_KEY_ID, ESHIP_S3_SECRET_ACCESS_KEY } = process.env;
  if (![ESHIP_S3_BUCKET, ESHIP_S3_REGION, ESHIP_S3_ACCESS_KEY_ID, ESHIP_S3_SECRET_ACCESS_KEY].every(Boolean)) {
    throw new Error("S3 progress storage is not configured");
  }
  const client = new S3Client({
    region: ESHIP_S3_REGION,
    credentials: { accessKeyId: ESHIP_S3_ACCESS_KEY_ID, secretAccessKey: ESHIP_S3_SECRET_ACCESS_KEY }
  });
  store = createS3ProgressStore(client, ESHIP_S3_BUCKET);
  return store;
}
