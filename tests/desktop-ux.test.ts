import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isImeKey } from "../desktop/renderer-src/ime.js";
import { domainProfile } from "../desktop/renderer-src/views/page-chat/profile.js";

it("protects both native and React key events during composition and the final 229 keystroke", () => {
  for (const [isComposing, keyCode, expected] of [[true, 13, true], [false, 229, true], [false, 13, false]] as const) {
    const nativeEvent = { isComposing, keyCode };
    expect(isImeKey(nativeEvent)).toBe(expected);
    expect(isImeKey({ nativeEvent })).toBe(expected);
  }
});

it("uses public expert metadata and falls back independently for older plugins", () => {
  const fallback = domainProfile();
  expect(domainProfile("核对来源", ["", "核验资料", "核验资料"])).toEqual({
    tagline: "核对来源", starters: ["请结合当前材料，协助我完成「核验资料」。"],
  });
  expect(domainProfile("检查材料", []).starters).toEqual(fallback.starters);
  expect(domainProfile("  ", ["整理数据"]).tagline).toBe(fallback.tagline);
});

function luminance(hex: string) {
  const rgb = hex.match(/../g)!.map(pair => parseInt(pair, 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}

it("keeps primary and quiet text legible on shared surfaces in both themes and system dark mode", () => {
  const css = readFileSync("packages/ui-tokens/tokens.css", "utf8");
  const blocks = css.split("}").filter(block => block.includes("--faint:"));
  expect(blocks).toHaveLength(3);
  for (const block of blocks) {
    const colors = Object.fromEntries(Array.from(block.matchAll(/--([\w-]+): #([a-f\d]{6});/gi),
      ([, key, value]) => [key, luminance(value!)]));
    for (const fg of ["fg", "muted", "faint"]) for (const bg of ["bg", "card", "card-2", "sidebar-bg"]) {
      const a = colors[fg]!, b = colors[bg]!;
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

it("distinguishes the current topic from background work in every accent and theme", () => {
  const shell = readFileSync("desktop/renderer-src/shell.css", "utf8");
  const workspace = readFileSync("desktop/renderer-src/workspace.css", "utf8");
  const active = shell.match(/\.db-tab\.is-active\s*\{([^}]+)\}/)?.[1];
  expect(active).toContain("background: var(--db-bg-elevated)");
  expect(active).toContain("color: var(--db-ink)");
  const marker = shell.match(/\.db-tab\.is-active::after\s*\{([^}]+)\}/)?.[1];
  expect(marker).toContain("height: 2px");
  expect(marker).toContain("background: var(--db-accent)");
  expect(marker).toContain("pointer-events: none");
  expect(shell + workspace).not.toMatch(/\.db-tab[^{]*\[data-(?:working|completed)[^\]]*\]/);

  const tokens = readFileSync("packages/ui-tokens/tokens.css", "utf8");
  const themes = tokens.split("}").filter(block => block.includes("--accent-fg:"));
  expect(themes.length).toBeGreaterThanOrEqual(6);
  for (const block of themes) {
    const ink = luminance(block.match(/--accent-fg: #([a-f\d]{6})/i)![1]!);
    const fill = luminance(block.match(/--accent: #([a-f\d]{6})/i)![1]!);
    expect((Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});
