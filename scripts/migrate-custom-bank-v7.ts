import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { decodeBank } from "../src/client/core/bank-schema.ts";
import { bankIdentity, questionSignatures } from "../src/client/core/fingerprint.ts";
import { decodeStoredProgress } from "../src/client/core/progress-data.ts";
import type { Bank } from "../src/client/core/types.ts";
import { formatDecodeError, isObject, isString, parseJson, type Dict } from "../src/shared/decode.ts";
import { currentBank, decodeProgressDocument } from "../src/shared/progress.ts";
import { legacySignatureAliases, migrateCustomBankDocument } from "./lib/migrate-progress-v7.ts";

const usage = `Usage: node scripts/migrate-custom-bank-v7.ts <saved-questions.json> <new-questions.json>
  [--progress-backup <export-or-browser-profile.json> --out-progress <new-progress.json> | --bank-only]`;
const retiredFields = new Set([
  "title",
  "examDate",
  "lectureNames",
  "sourceFiles",
  "figureFallbacks",
  "preservedProgressSignatures"
]);
const retiredQuestionFields = ["lectureTitle", "disputed", "disputeNote"];

interface SignatureChange {
  readonly id: string;
  readonly before: string;
  readonly after: string;
}

interface BankConversion {
  readonly bank: Bank;
  readonly originalRevision: string;
  readonly removed: readonly string[];
  readonly changes: readonly SignatureChange[];
}

function readObject(file: string, description: string) {
  const parsed = parseJson(readFileSync(file, "utf8"));
  if (!parsed.ok) throw new Error(`${description} is not valid JSON.`);
  if (!isObject(parsed.value)) throw new Error(`${description} must be a JSON object.`);
  return parsed.value;
}

function usesRetiredQuestionFields(value: unknown): value is Readonly<Dict<unknown>> {
  return isObject(value) && retiredQuestionFields.some(field => Object.hasOwn(value, field));
}

function reviseQuestion(question: Readonly<Dict<unknown>>) {
  const { id, explanation, disputed, disputeNote } = question;
  if (!isString(id) || !isString(explanation)) return null;
  if (disputed !== undefined && typeof disputed !== "boolean") return null;
  if (disputeNote !== undefined && !isString(disputeNote)) return null;
  const fields = Object.fromEntries(
    Object.entries(question).filter(([field]) => !retiredQuestionFields.includes(field))
  );
  return {
    ...fields,
    id,
    ...(disputed === true && { ungraded: true }),
    explanation: disputed && disputeNote ? `${explanation}\n\n${disputeNote}` : explanation
  };
}

function convertQuestion(question: unknown, changes: SignatureChange[]): unknown {
  if (!usesRetiredQuestionFields(question)) return question;
  const revised = reviseQuestion(question);
  if (!revised) return question;
  const { id } = revised;
  changes.push({ id, before: bankIdentity({ id, question }), after: bankIdentity({ id, question: revised }) });
  return revised;
}

function convertBank(source: string): BankConversion {
  const original = readObject(source, "The saved bank");
  const fields = Object.entries(original);
  const removed = fields.map(([field]) => field).filter(field => retiredFields.has(field));
  const candidate = Object.fromEntries(fields.filter(([field]) => !retiredFields.has(field)));
  const changes: SignatureChange[] = [];
  if (Array.isArray(candidate["questions"])) {
    candidate["questions"] = candidate["questions"].map(question => convertQuestion(question, changes));
  }
  const bank = decodeBank(candidate);
  if (!bank.ok) throw new Error(formatDecodeError(bank.error));
  return { bank: bank.value, originalRevision: bankIdentity({ ...original, id: bank.value.id }), removed, changes };
}

function canRemap(id: string, signature: string, conversion: BankConversion, current: string | undefined) {
  return (
    conversion.changes.some(change => change.id === id && change.before === signature && change.after === current) ||
    (conversion.bank.id === currentBank.id && current !== undefined && legacySignatureAliases[signature] === current)
  );
}

function progressBackupDocument(backup: Readonly<Dict<unknown>>, conversion: BankConversion): Readonly<Dict<unknown>> {
  if (Object.hasOwn(backup, "schemaVersion")) {
    if (backup["schemaVersion"] !== 1 || backup["bank"] !== conversion.bank.id)
      throw new Error("Choose a progress backup for the saved bank ID.");
    return backup;
  }
  const decoded = decodeStoredProgress(backup);
  if (!decoded.ok) throw new Error(formatDecodeError(decoded.error));
  const { bankRevision, questionSignatures: signatures, records, reviewSettings } = decoded.value;
  if (bankRevision !== conversion.originalRevision)
    throw new Error("The browser progress does not match the saved bank revision.");
  const signedRecords = Object.fromEntries(
    Object.entries(records).map(([id, record]) => {
      const signature = signatures[id];
      if (!signature) throw new Error(`The browser progress has no signature for question ${id}.`);
      return [id, { signature, record }];
    })
  );
  return { records: signedRecords, reviewSettings };
}

function convertProgress(source: string, conversion: BankConversion) {
  const backup = progressBackupDocument(readObject(source, "The progress backup"), conversion);
  const { document, stats } = migrateCustomBankDocument({ ...backup, revision: 1 });
  if (stats.droppedInvalidEntries) throw new Error("The progress backup contains invalid question records.");

  const current = questionSignatures(conversion.bank.questions);
  const records = Object.fromEntries(
    Object.entries(document.records).map(([id, entry]) => {
      const signature = current[id];
      return [id, signature && canRemap(id, entry.signature, conversion, signature) ? { ...entry, signature } : entry];
    })
  );
  const decoded = decodeProgressDocument({ ...document, records });
  if (!decoded.ok) throw new Error(formatDecodeError(decoded.error));
  const { records: validRecords, reviewSettings, sampling } = decoded.value;
  return {
    schemaVersion: 1,
    bank: conversion.bank.id,
    records: validRecords,
    ...(reviewSettings && { reviewSettings }),
    ...(sampling && { sampling })
  };
}

function writeNewFile(destination: string, data: unknown): void {
  writeFileSync(destination, `${JSON.stringify(data, null, 2)}\n`, { flag: "wx", mode: 0o600 });
}

function ensureNewPaths(paths: readonly string[]): void {
  const resolved = paths.map(p => path.resolve(p));
  if (new Set(resolved).size !== resolved.length)
    throw new Error("Choose different output paths for bank and progress.");
  if (paths.some(file => existsSync(file))) throw new Error("An output file already exists.");
}

interface ConversionRequest {
  readonly source: string;
  readonly destination: string;
  readonly backup: { readonly source: string; readonly destination: string } | null;
  readonly bankOnly: boolean;
}

function runConversion({ source, destination, backup, bankOnly }: ConversionRequest): void {
  const conversion = convertBank(source);
  if (conversion.changes.length && !backup && !bankOnly)
    throw new Error(
      "Some questions use retired fields. Include the v6 progress backup or browser profile, or pass --bank-only to convert without remapping those records."
    );
  const convertedProgress = backup ? convertProgress(backup.source, conversion) : null;
  ensureNewPaths(backup ? [destination, backup.destination] : [destination]);
  writeNewFile(destination, conversion.bank);
  if (backup) writeNewFile(backup.destination, convertedProgress);
  if (conversion.removed.length) console.log(`Removed bank metadata: ${conversion.removed.join(", ")}.`);
  if (conversion.changes.length)
    console.log(`Removed retired fields from ${String(conversion.changes.length)} questions.`);
  console.log("Import the converted bank from Settings.");
  if (backup) console.log("Then import the converted progress from Progress and devices.");
}

function main(args: readonly string[]): void {
  const { positionals, values } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      help: { type: "boolean" },
      "progress-backup": { type: "string" },
      "out-progress": { type: "string" },
      "bank-only": { type: "boolean" }
    }
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const [source, destination] = positionals;
  const progress = values["progress-backup"];
  const outProgress = values["out-progress"];
  if (!source || !destination || positionals.length !== 2 || Boolean(progress) !== Boolean(outProgress))
    throw new Error(usage);
  const bankOnly = values["bank-only"] === true;
  const backup = progress && outProgress ? { source: progress, destination: outProgress } : null;
  if (bankOnly && backup) throw new Error(usage);
  runConversion({ source, destination, backup, bankOnly });
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
