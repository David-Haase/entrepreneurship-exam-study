import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { inputFingerprint } from "../../scripts/verify/lib.ts";

test("the preview input fingerprint changes when a file disappears from a watched directory", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-inputs-"));
  try {
    const asset = path.join(root, "assets", "lecture.pdf");
    mkdirSync(path.dirname(asset));
    writeFileSync(asset, "lecture");
    const before = inputFingerprint(root, ["assets", "optional"]);
    assert.equal(inputFingerprint(root, ["optional", "assets"]), before);
    rmSync(asset);
    assert.notEqual(inputFingerprint(root, ["assets", "optional"]), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
