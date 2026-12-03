import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const layer = (files, patterns) => ({ files, rules: { "no-restricted-imports": ["error", { patterns }] } });

export default defineConfig(
  globalIgnores(["dist/", "content/", "playwright-report/", "test-results/", ".evidence/", "src/client/main.js"]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    rules: {
      // node:test tracks the promises of its own test and suite calls.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [{ from: "package", package: "node:test", name: ["test", "describe", "it", "suite"] }]
        }
      ]
    }
  },
  {
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.json", "./tsconfig.node.json", "./tsconfig.e2e.json"],
        tsconfigRootDir: import.meta.dirname
      }
    }
  },
  { files: ["**/*.js", "**/*.mjs"], extends: [tseslint.configs.disableTypeChecked] },
  { files: ["src/client/**"], languageOptions: { globals: globals.browser } },
  {
    files: ["src/server/**", "netlify/**", "aws/**", "scripts/**", "tests/**", "*.config.*"],
    languageOptions: { globals: globals.node }
  },
  layer(["src/client/core/**"], ["**/app/**", "**/ui/**"]),
  layer(["src/client/app/**"], ["**/ui/**"]),
  layer(["src/server/**", "src/shared/**"], ["**/client/**"])
);
