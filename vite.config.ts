import { defineConfig } from "vite";
import { courseContent } from "./scripts/vite/course-content.ts";
import { localProgressApi } from "./scripts/vite/progress-api.ts";

export default defineConfig({
  root: "src/client",
  build: {
    outDir: "../../dist/client",
    emptyOutDir: true,
    // Bundled files get content hashes; `/assets/` is already taken by unhashed question figures.
    assetsDir: "static",
    // The font stays inline, as before, so text never renders in a fallback face first.
    assetsInlineLimit: file => (file.endsWith(".woff2") ? true : undefined),
    // Ship the stylesheet as authored: the minifier drops the font licence and rewrites media queries
    // into range syntax that older Safari versions ignore.
    cssMinify: false,
    modulePreload: { polyfill: false }
  },
  plugins: [courseContent(), localProgressApi()]
});
