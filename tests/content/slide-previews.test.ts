import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { coursePaths, loadCourse } from "../../scripts/lib/course.ts";

const script = fileURLToPath(new URL("../../scripts/render-slide-previews.ts", import.meta.url));

// The committed previews are this script's output byte for byte. A @hyzyla/pdfium or @jsquash/webp upgrade that
// changes the pixels fails here instead of in the next regeneration of every preview.
test("render-slide-previews reproduces the committed previews byte for byte", () => {
  const { publicDir } = coursePaths();
  const directory = mkdtempSync(path.join(tmpdir(), "slide-previews-"));
  try {
    symlinkSync(path.join(publicDir, "slides"), path.join(directory, "slides"));
    // Plain text; a photo under an underlined heading; two underlined lines (where PDFium builds differ most).
    const questions = [
      { lecture: 1, page: 27 },
      { lecture: 6, page: 29 },
      { lecture: 6, page: 41 }
    ];
    const bank = path.join(directory, "bank.json");
    writeFileSync(path.join(directory, "course.json"), JSON.stringify({ sourceFiles: loadCourse().meta.sourceFiles }));
    writeFileSync(bank, JSON.stringify({ questions }));
    execFileSync(process.execPath, [script, bank, directory]);
    const rendered = path.join(directory, "slide-previews");
    assert.deepEqual(readdirSync(rendered).sort(), ["L1-27.webp", "L6-29.webp", "L6-41.webp"]);
    for (const file of readdirSync(rendered)) {
      const committed = readFileSync(path.join(publicDir, "slide-previews", file));
      assert.ok(
        readFileSync(path.join(rendered, file)).equals(committed),
        `${file} differs from the committed preview`
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
