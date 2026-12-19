import path from "node:path";
import { build } from "vite";
import { expect, it } from "vitest";

it("keeps first terminal open independent of a rebuilt session UI", async () => {
  // An open Electron window still holds the old entry after Vite replaces dist.
  // Any import back into that entry also changes the lazy chunk's filename.
  const result = await build({
    configFile: path.resolve("desktop/vite.config.ts"),
    logLevel: "error",
    build: {
      write: false,
      rollupOptions: { input: path.resolve("desktop/renderer-src/views/Sessions.tsx") },
    },
  });
  const bundle = Array.isArray(result) ? result[0] : result;
  if (!bundle || !("output" in bundle)) throw new Error("Expected a single Vite build");
  const { output } = bundle;
  const terminal = output.find(
    (file) => file.type === "chunk" && file.moduleIds.some((id) => id.includes("@xterm/xterm/")),
  );
  expect(terminal).toMatchObject({ isDynamicEntry: true, imports: [] });
}, 45000);
