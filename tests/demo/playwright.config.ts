import path from "node:path";
import { defineConfig } from "@playwright/test";
import suite from "../../playwright.config.ts";

// The suite's browser settings, pointed at the demo learner. Run it through scripts/demo-account.ts.
const outDir = process.env["DEMO_OUT"];
if (!outDir) throw new Error("Run the demo learner with: node scripts/demo-account.ts");

export default defineConfig({
  ...suite,
  testDir: import.meta.dirname,
  testMatch: "showcase.spec.ts",
  outputDir: path.join(outDir, "artifacts"),
  reporter: [["list"]],
  projects: [{ name: "desktop", use: { viewport: { width: 1280, height: 800 } } }],
  use: { ...suite.use, trace: "retain-on-failure", screenshot: "only-on-failure" }
});
