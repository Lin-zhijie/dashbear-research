import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Keep scientific PDFs usable offline, including embedded CJK character maps.
export function pdfAssets() {
  const base = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  return {
    name: "dashbear-pdf-assets",
    apply: "build",
    generateBundle() {
      for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
        for (const name of fs.readdirSync(path.join(base, folder))) {
          this.emitFile({ type: "asset", fileName: "pdfjs/" + folder + "/" + name,
            source: fs.readFileSync(path.join(base, folder, name)) });
        }
      }
      this.emitFile({ type: "asset", fileName: "pdfjs/LICENSE", source: fs.readFileSync(path.join(base, "LICENSE")) });
    },
  };
}
