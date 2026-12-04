import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { S3Client } from "@aws-sdk/client-s3";
import type { Bank } from "../src/client/core/types.ts";
import { isObject, parseJson } from "../src/shared/decode.ts";
import { loadCourse } from "./lib/course.ts";
import { formatReport, migrateDirectory, migrateS3Bucket } from "./lib/migrate-progress-v7-batch.ts";
import { migrateCustomBankDocument, migrateProgressDocument } from "./lib/migrate-progress-v7.ts";

const usage = `usage:
  node scripts/migrate-progress-v7.ts --source-dir <dir> [--out-dir <dir>] [--apply]
  node scripts/migrate-progress-v7.ts --bucket <name> [--region <region>] [--apply]
  node scripts/migrate-progress-v7.ts --backup <file> --out-file <new file>

Batch migration is dry-run by default. Pass --apply to write. A corrupt document or write conflict makes the batch exit with status 1.
Point --source-dir at a snapshot containing profiles/ or at the profiles directory itself. Preflight blocks all writes if any path or document is corrupt.

Backup conversion runs offline and writes a new file ready to import. The output must not exist.`;

function readProgressBackup(source: string) {
  const parsed = parseJson(readFileSync(source, "utf8"));
  if (!parsed.ok || !isObject(parsed.value)) throw new Error("Invalid progress backup JSON.");
  const { bank, schemaVersion, records, reviewSettings, sampling } = parsed.value;
  if (typeof bank !== "string" || bank.trim() === "" || schemaVersion !== 1 || !isObject(records)) {
    throw new Error("Invalid progress backup. Expected a schemaVersion 1 file with a bank ID and records.");
  }
  return { bank, schemaVersion, document: { revision: 1, records, reviewSettings, sampling } };
}

function writeMigratedBackup(source: string, destination: string, courseBank: Bank): void {
  const { bank, schemaVersion, document } = readProgressBackup(source);
  const migrated =
    bank === courseBank.id ? migrateProgressDocument(document, courseBank) : migrateCustomBankDocument(document);
  const { records, reviewSettings, sampling } = migrated.document;
  const output = JSON.stringify({ schemaVersion, bank, records, reviewSettings, sampling });
  writeFileSync(destination, output, { flag: "wx", mode: 0o600 });
  console.log(`Converted progress backup to ${destination}.`);
}

function parseCliOptions() {
  return parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      apply: { type: "boolean", default: false },
      "source-dir": { type: "string" },
      "out-dir": { type: "string" },
      bucket: { type: "string" },
      region: { type: "string" },
      backup: { type: "string" },
      "out-file": { type: "string" }
    }
  }).values;
}

type CliOptions = ReturnType<typeof parseCliOptions>;

function validCliOptions(values: CliOptions): boolean {
  const { backup, bucket, region, apply, "source-dir": sourceDir, "out-dir": outDir, "out-file": outFile } = values;
  const sourceCount = [backup, sourceDir, bucket].filter(source => source !== undefined).length;
  return (
    sourceCount === 1 &&
    (backup === undefined) === (outFile === undefined) &&
    (outDir === undefined || sourceDir !== undefined) &&
    (region === undefined || bucket !== undefined) &&
    (backup === undefined || !apply)
  );
}

async function runBatch(values: CliOptions, bank: Bank): Promise<void> {
  const { bucket, region, apply, "source-dir": sourceDir, "out-dir": outDir } = values;
  const report =
    sourceDir !== undefined
      ? migrateDirectory({ sourceDir, ...(outDir !== undefined && { outDir }), apply, bank })
      : await migrateS3Bucket({
          client: new S3Client({ region: region ?? "eu-north-1" }),
          bucket: bucket ?? "",
          apply,
          bank
        });
  console.log(formatReport(report));
  if (report.corrupt.length > 0 || report.conflicts.length > 0) process.exitCode = 1;
}

async function runCli(): Promise<void> {
  const values = parseCliOptions();
  if (values.help) {
    console.log(usage);
    return;
  }
  if (!validCliOptions(values)) {
    console.error(usage);
    process.exitCode = 2;
    return;
  }
  const { bank } = loadCourse();
  const { backup, "out-file": outFile } = values;
  if (backup !== undefined && outFile !== undefined) writeMigratedBackup(backup, outFile, bank);
  else await runBatch(values, bank);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runCli();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
