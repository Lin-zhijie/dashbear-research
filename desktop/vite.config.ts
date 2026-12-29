import path from "node:path";
import { fileURLToPath } from "node:url";
import { pdfAssets } from "@dashbear/document-kit/pdf-assets";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(desktopDir, "..");

export default defineConfig({
  root: path.resolve(desktopDir, "renderer-src"),
  base: "./",
  plugins: [react(), pdfAssets()],
  resolve: {
    alias: {
      "@dashbear/plugin-sdk": path.resolve(repoRoot, "packages/plugin-sdk/src/index.ts"),
      "@dashbear/ui-tokens": path.resolve(repoRoot, "packages/ui-tokens"),
    },
  },
  build: {
    commonjsOptions: { include: [/node_modules/, /browser-url\.cjs$/] },
    target: "es2022",
    outDir: path.resolve(desktopDir, "renderer-dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
