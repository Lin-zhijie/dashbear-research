import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

// Keep scientific PDFs usable offline, including embedded CJK character maps.
export function pdfAssets() {
  const base = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  // An already mounted plugin imports its PDF chunk only on first use. A build
  // replaces dist-ui while those documents are still open. Carry one generation
  // of hashed PDF resources forward, never the old app entry or a whole dist.
  let output;
  let previous;
  const pdfChunk = /^assets\/pdf-[A-Za-z0-9_-]+\.(js|css)$/;
  return {
    name: "dashbear-pdf-assets",
    enforce: "post",
    configResolved(config) {
      output = path.resolve(config.root, config.build.outDir);
    },
    buildStart() {
      previous = new Map();
      const assets = path.join(output, "assets");
      if (!fs.existsSync(assets) || !fs.lstatSync(assets).isDirectory()) return;
      const record = path.join(output, "pdfjs/chunks.json");
      let entries;
      try {
        // The first upgrade predates the manifest.
        entries = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, "utf8"))
          : fs.readdirSync(assets).map(name => "assets/" + name).filter(name => pdfChunk.test(name));
        if (!Array.isArray(entries) || entries.length > 2) return;
        for (const name of entries) {
          if (typeof name !== "string" || !pdfChunk.test(name)) continue;
          const file = path.join(output, name);
          const stat = fs.lstatSync(file);
          if (stat.isFile() && stat.size < 8 * 1024 * 1024) previous.set(name, fs.readFileSync(file));
        }
      } catch { /* First build or incomplete previous output. */ }
    },
    apply: "build",
    generateBundle(_, bundle) {
      const current = Object.keys(bundle).filter(name => pdfChunk.test(name));
      this.emitFile({ type: "asset", fileName: "pdfjs/chunks.json", source: JSON.stringify(current) });
      for (const [fileName, source] of previous) {
        if (!bundle[fileName]) this.emitFile({ type: "asset", fileName, source });
      }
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
