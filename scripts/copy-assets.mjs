import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";
import path from "node:path";

const source = path.resolve("src/storage/migrations");
const target = path.resolve("dist/storage/migrations");

await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true, force: true });

// document-kit 暴露 TypeScript 源码。内核只打包无 UI 的解析入口，兼容不直接加载 TS 的 Node。
await build({
  entryPoints: ["src/application/report-markdown.ts"],
  outfile: "dist/application/report-markdown.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
});
