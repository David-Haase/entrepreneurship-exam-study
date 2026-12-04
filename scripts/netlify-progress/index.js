import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createLambdaUpstream, provisionProgressInvokeCredential } from "../../src/server/progress/lambda-transport.ts";
import { currentBank } from "../../src/shared/progress.ts";

async function verifyProgress() {
  const upstream = createLambdaUpstream();
  const query = new URLSearchParams({ bank: currentBank.id }).toString();
  const headers = { Authorization: `Bearer ${randomBytes(32).toString("hex")}` };
  const signal = AbortSignal.timeout(10_000);
  const [read, writeGuard] = await Promise.all([
    upstream({ method: "GET", query, headers, signal }),
    // Missing Content-Type exercises the candidate release gate without writing a profile.
    upstream({ method: "PUT", query, headers, signal })
  ]);
  return read.status === 200 && writeGuard.status === 415
    ? null
    : `AWS progress returned GET ${read.status} and write probe ${writeGuard.status}.`;
}

export async function onPostBuild({ utils }) {
  if (process.env.CONTEXT !== "production" || process.env.BRANCH !== "main") {
    utils.build.failBuild("Production progress can only be provisioned from main.");
    return;
  }
  let step = "verify the approved Lambda bundle and attach the invoke credential";
  let failure;
  try {
    const bundle = await readFile("dist/lambda/aws/progress.mjs");
    const sha256 = createHash("sha256").update(bundle).digest("hex");
    await provisionProgressInvokeCredential(sha256);
    step = "reach the progress Lambda";
    failure = await verifyProgress();
  } catch {
    failure = `The build could not ${step}.`;
  }
  if (failure) utils.build.failBuild(`${failure} Publication blocked. See docs/deployment.md.`);
  else console.log("The production candidate can read progress and its release is accepted by Lambda.");
}
