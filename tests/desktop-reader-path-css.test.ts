import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const shellCssPath = path.resolve(import.meta.dirname, "../desktop/renderer-src/shell.css");

describe("reader path toolbar CSS scoping", () => {
  it("scopes monospace muted styling to direct child path span so toolbar buttons keep UI font", () => {
    const css = fs.readFileSync(shellCssPath, "utf8");
    expect(css).toMatch(/\.db-reader-path\s*>\s*span\s*\{/);
    expect(css).not.toMatch(/\.db-reader-path\s+span\s*\{/);
    expect(css).toMatch(/\.db-reader-path\s+\.db-doc-mode-toggle\s*\{[^}]*height:\s*24px/);
  });
});
