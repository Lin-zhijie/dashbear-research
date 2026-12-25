import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../packages/document-kit/src/markdown.js";

describe("document-kit Mermaid rendering", () => {
  it("将 mermaid 围栏代码块输出为待水合的图表容器并保留原始转义代码", () => {
    const md = [
      "```mermaid",
      'flowchart LR',
      '  A["主机 <X>"] --> B["网卡"]',
      "```",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toContain('class="db-md-mermaid"');
    expect(html).toContain('data-mermaid-pending="1"');
    expect(html).toContain('class="db-md-mermaid-source"');
    expect(html).toContain("A[&quot;主机 &lt;X&gt;&quot;] --&gt; B[&quot;网卡&quot;]");
  });

  it("passive 模式降级为普通代码块，普通代码围栏保留 data-lang 且不受影响", () => {
    const md = [
      "```mermaid",
      "graph TD",
      "  A --> B",
      "```",
      "",
      "```python",
      "print(1)",
      "```",
    ].join("\n");
    const passive = renderMarkdown(md, { passive: true });
    expect(passive).not.toContain('data-mermaid-pending="1"');
    expect(passive).toContain('data-lang="mermaid"');

    const normal = renderMarkdown(md);
    expect(normal).toContain('class="db-md-mermaid"');
    expect(normal).toContain('<pre data-lang="python"><code>print(1)</code></pre>');
  });
});
