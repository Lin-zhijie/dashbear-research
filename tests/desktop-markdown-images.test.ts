import { describe, expect, it } from "vitest";
import {
  collectMarkdownImageSources,
  renderMarkdownWithToc,
  type MarkdownImageState,
} from "../desktop/renderer-src/markdown.js";

const ready = (url: string): MarkdownImageState => ({ status: "ready", url });

describe("桌面 Markdown 图片渲染", () => {
  it("renders a centered README header and collapsible sections without copying HTML attributes", () => {
    const markdown = [
      '<div align="center" onclick="ignored()">', '',
      '<img src="desktop/assets/dashbear.png" width="88" alt="DashBear 白熊" style="display:none">', '',
      '# DashBear Research', '**工作台**<br/>说明', '</div>', '正文',
      '<details open>', '<summary>**仓库目录**</summary>', '## 一级资产', '</details>',
    ].join("\n");
    const { html, toc } = renderMarkdownWithToc(markdown, { imageState: () => ready("data:image/png;base64,AAAA") });
    expect(html).toContain('<div class="db-md-center">');
    expect(html).toContain('alt="DashBear 白熊" width="88"');
    expect(html).toContain('<strong>工作台</strong><br />说明</p>\n</div>\n<p>正文</p>');
    expect(html).toMatch(/<details open>\s*<summary>\s*<strong>仓库目录<\/strong>\s*<\/summary>/);
    expect(toc.map(h => h.text)).toEqual(["DashBear Research", "一级资产"]);
    expect(html).not.toMatch(/onclick|style=|&lt;\/?(div|details|summary)/);
    const pending = renderMarkdownWithToc(markdown, { imageState: () => ({ status: "pending" }) });
    expect(pending.html).toContain('data-md-width="88"');
  });

  it("handles aligned paragraphs and comments while preserving literal code and escaping unknown HTML", () => {
    const markdown = [
      '<p align=right>![图](a.png)</p>', '<!--', '<img src="hidden.png">', '-->',
      '`<br>`', '```html', '<div align="center">', '<!-- 原文 -->', '</div>', '```',
      '<script>example()</script>',
    ].join("\n");
    const { html } = renderMarkdownWithToc(markdown);
    expect(html).toContain('class="db-md-right"');
    expect(html).not.toContain("hidden.png");
    expect(collectMarkdownImageSources(markdown)).toEqual([{ src: "a.png", alt: "图" }]);
    expect(html).toContain("<code>&lt;br&gt;</code>");
    expect(html).toContain("&lt;div align=&quot;center&quot;&gt;\n&lt;!-- 原文 --&gt;\n&lt;/div&gt;");
    expect(html).toContain("&lt;script&gt;example()&lt;/script&gt;");
  });

  it("就绪状态渲染为可见图片，不再残留感叹号", () => {
    const { html } = renderMarkdownWithToc("![实验结果](evidence/plot.png)", {
      imageState: () => ready("data:image/png;base64,AAAA"),
    });
    expect(html).toContain('<img class="db-md-image" src="data:image/png;base64,AAAA"');
    expect(html).toContain('alt="实验结果"');
    expect(html).not.toContain("![");
  });

  it("加载中与无法显示状态都不产生破损的 img 标签", () => {
    const pending = renderMarkdownWithToc("![图](a.png)", { imageState: () => ({ status: "pending" }) }).html;
    expect(pending).not.toContain("<img");
    expect(pending).toContain("图片加载中");

    const unavailable = renderMarkdownWithToc("![图](a.png)", {
      imageState: () => ({ status: "unavailable", reason: "文件不存在", relativePath: "evidence/a.png" }),
    }).html;
    expect(unavailable).not.toContain("<img");
    expect(unavailable).toContain("图片无法显示");
    expect(unavailable).toContain("文件不存在");
    expect(unavailable).toContain('data-rel-href="evidence/a.png"');

    const external = renderMarkdownWithToc("![图](https://example.com/a.png)", {
      imageState: () => ({ status: "unavailable", reason: "外部图片不内联显示", externalHref: "https://example.com/a.png" }),
    }).html;
    expect(external).toContain('data-external-href="https://example.com/a.png"');
  });

  it("未提供图片状态时降级为链接，不出现破损图标", () => {
    const { html } = renderMarkdownWithToc("![图](evidence/a.png)");
    expect(html).not.toContain("<img");
    expect(html).toContain('data-rel-href="evidence/a.png"');
    expect(html).toContain("图片：图");
  });

  it("围栏代码块与行内代码中的图片语法不被渲染", () => {
    const markdown = [
      "```md",
      "![代码块里的图](a.png)",
      "```",
      "",
      "行内 `![行内代码里的图](b.png)` 结束",
    ].join("\n");
    const { html } = renderMarkdownWithToc(markdown, { imageState: () => ready("data:image/png;base64,BBBB") });
    expect(html).not.toContain("<img");
    expect(html).toContain("![代码块里的图](a.png)");
    expect(collectMarkdownImageSources(markdown)).toEqual([]);
  });

  it("收集图片来源：去重、跳过代码、识别内嵌 img 与尖括号路径", () => {
    const markdown = [
      "![一](evidence/a.png)",
      "![重复](evidence/a.png)",
      "![二](<docs/带 空格.png>)",
      '<img src="evidence/c.png" alt="三" onerror="alert(1)">',
      "[![徽标](badge.png)](https://example.com)",
    ].join("\n");
    expect(collectMarkdownImageSources(markdown).map(item => item.src)).toEqual([
      "evidence/a.png",
      "docs/带 空格.png",
      "evidence/c.png",
      "badge.png",
    ]);
  });

  it("内嵌 img 只取 src 与 alt，丢弃事件属性", () => {
    const { html } = renderMarkdownWithToc('<img src="evidence/c.png" alt="三" onerror="alert(1)">', {
      imageState: () => ready("data:image/png;base64,CCCC"),
    });
    expect(html).toContain("<img");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("alert(1)");
  });

  it("alt 与路径中的尖括号、引号被转义", () => {
    const { html } = renderMarkdownWithToc('![<script>"x"](a.png)', {
      imageState: () => ready("data:image/png;base64,DDDD"),
    });
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;&quot;x&quot;");
  });

  it("图片包在链接里时图片仍可见", () => {
    const { html } = renderMarkdownWithToc("[![徽标](badge.png)](https://example.com)", {
      imageState: () => ready("data:image/png;base64,EEEE"),
    });
    expect(html).toContain("<img");
    expect(html).toContain('data-external-href="https://example.com"');
  });

  it("原有链接、强调与标题渲染保持不变", () => {
    const { html, toc } = renderMarkdownWithToc("# 标题\n\n**粗** 与 *斜* 与 [文档](docs/a.md)");
    expect(toc).toEqual([{ id: "md-h-1", level: 1, text: "标题" }]);
    expect(html).toContain("<strong>粗</strong>");
    expect(html).toContain("<em>斜</em>");
    expect(html).toContain('data-rel-href="docs/a.md"');
  });
});
