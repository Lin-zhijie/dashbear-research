import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../packages/document-kit/src/markdown.js";

describe("document-kit KaTeX math rendering", () => {
  it("renders inline formulas inside tables and prose (exact screenshot cases)", () => {
    const md = [
      "| 指标 | 要求 |",
      "| --- | --- |",
      "| 效能 | 有效带宽利用率（$\\ge 80\\%$）、吞吐（$\\ge 720\\text{ Gbps}$）、P99 $\\le 8\\,\\mu\\text{s}$ |",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("$\\ge 80\\%$");
    expect(html).not.toContain("$\\ge 720\\text{ Gbps}$");
    expect(html).not.toContain("$\\le 8\\,\\mu\\text{s}$");
    expect(html).toContain("80%");
    expect(html).toContain("720");
    expect(html).toContain("Gbps");
  });

  it("renders display math blocks for $$...$$ and \\[...\\]", () => {
    const md = [
      "$$",
      "E = mc^2",
      "$$",
      "",
      "$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$",
      "",
      "\\[",
      "\\alpha + \\beta = \\gamma",
      "\\]",
      "",
      "Inline \\(x^2 + 1\\) works too.",
    ].join("\n");
    const html = renderMarkdown(md);
    expect((html.match(/class="db-md-math-block"/g) || []).length).toBe(3);
    expect(html).toContain("katex-display");
    expect(html).toContain('class="katex"');
  });

  it("preserves code spans, code fences, escaped dollars, and prices", () => {
    const md = [
      "Price is $100 today, range $5 and $10.",
      "Escaped \\$x+1$ stays text.",
      "Inline code `\\$a$` and `$b$` stay literal.",
      "",
      "```latex",
      "$$x + y$$",
      "```",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).not.toContain('class="katex"');
    expect(html).toContain("$100");
    expect(html).toContain("$5 and $10");
    expect(html).toContain("<code>$b$</code>");
    expect(html).toContain("$$x + y$$");
  });

  it("keeps bold emphasis intact around inline math without mangling underscores", () => {
    const html = renderMarkdown("核心指标 **$\\alpha_1 + \\beta_2$** 达标");
    expect(html).toContain("<strong>");
    expect(html).toContain('class="katex"');
    expect(html).not.toContain("<em>");
  });
});
