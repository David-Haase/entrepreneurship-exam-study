import path from "node:path";
import { defineConfig } from "@playwright/test";
import suite from "../../playwright.config.ts";

// The suite's config, pointed at one drive spec in an evidence run directory. Run it through drive.ts.
const spec = process.env.VERIFY_DRIVE_SPEC;
if (!spec) throw new Error("Run drives with: node scripts/verify/drive.ts <spec> [--port N]");
const runDir = path.dirname(spec);
const name = path.basename(spec).replace(/\.spec\.(?:m?js|ts)$/, "");

export default defineConfig({
  ...suite,
  testDir: runDir,
  testMatch: path.basename(spec),
  outputDir: path.join(runDir, "artifacts", name),
  reporter: [["list"], ["json", { outputFile: path.join(runDir, `${name}.report.json`) }]],
  updateSnapshots: "none",
  use: { ...suite.use, trace: "on", screenshot: "on" }
});
