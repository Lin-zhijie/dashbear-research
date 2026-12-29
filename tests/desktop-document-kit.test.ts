import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  DocumentModes, MarkdownReader, imageLoader, prepareMarkdown, renderMarkdown, resolveRunRelativeImagePath,
  collectMarkdownImageSources, inspectMarkdown, renderMarkdownWithToc,
} from "@dashbear/document-kit";
import { revealAnchor } from "../desktop/renderer-src/document-link.js";

describe("shared document components", () => {
  it("renders a report command with either kind of code fence", () => {
    const command = "node ../../../experiment/transfer.mjs artifacts";
    for (const fence of ["~~~", "```"]) {
      const md = [fence + "sh", command, fence, "下一步"].join("\r\n");
      expect(prepareMarkdown(md, "README.md").html).toBe(`<pre data-lang="sh"><code>${command}</code></pre>\n<p>下一步</p>`);
    }
  });

  it("keeps literal examples out of the outline, references and image requests", () => {
    const md = [
      "<!--", "~~~sh", "-->", "  ~~~~md", "  # 示例", "~~~", "```", "~~~~ text",
      "<!--原样-->", "![图](skip.png) [链接](skip.md)", " ~~~~~  ", "# 正文", "![图](show.png)",
    ].join("\n");
    const { html, toc } = renderMarkdownWithToc(md);
    expect(html).toContain('<pre data-lang="md"><code># 示例\n~~~\n```\n~~~~ text\n&lt;!--原样--&gt;\n![图](skip.png) [链接](skip.md)</code></pre>');
    expect(toc.map(h => h.text)).toEqual(["正文"]);
    expect(collectMarkdownImageSources(md)).toEqual([{ src: "show.png", alt: "图" }]);
    expect(inspectMarkdown(md)).toEqual({
      headings: [{ line: 12, level: 1, text: "正文" }],
      references: [{ line: 13, target: "show.png", kind: "image" }],
    });
  });

  it("keeps an unterminated block separate from the previous table", () => {
    const md = ["a | b", "--|--", "1 | 2", "````sh", "cat file | head", "```", "~~~", "# literal"].join("\n");
    expect(renderMarkdown(md)).toContain('</table>\n<pre data-lang="sh"><code>cat file | head\n```\n~~~\n# literal</code></pre>');
    expect(inspectMarkdown(md).headings).toEqual([]);
  });

  it("keeps inline code literal inside emphasis", () => {
    expect(renderMarkdown("**复用当天的 `daily` Run**"))
      .toBe("<p><strong>复用当天的 <code>daily</code> Run</strong></p>");
    expect(renderMarkdown("<code/> **`**` 和 `<x>`**"))
      .toBe("<p>&lt;code/&gt; <strong><code>**</code> 和 <code>&lt;x&gt;</code></strong></p>");
  });

  it("renders emphasis wrapping links cleanly and classifies link kinds for icons", () => {
    const boldLink = renderMarkdown("**[点击打开博士成果首页](README.md)**");
    expect(boldLink).toContain('<strong><a href="#rel:README.md" data-rel-href="README.md" data-link-kind="doc">点击打开博士成果首页</a></strong>');
    expect(boldLink).not.toContain("**");
    expect(renderMarkdown("[曲线](report/chart.html)")).toContain('data-link-kind="code"');
    expect(renderMarkdown("[原始数据](data/raw.csv)")).toContain('data-link-kind="data"');
    expect(renderMarkdown("[论文](papers/effitree.pdf)")).toContain('data-link-kind="pdf"');
    expect(renderMarkdown("[示意图](fig/arch.png)")).toContain('data-link-kind="media"');
    expect(renderMarkdown("[目录](runs/exp/)")).toContain('data-link-kind="folder"');
    expect(renderMarkdown("[文献](dashbear://plugin/literature/item/k1)")).toContain('data-link-kind="pdf"');
    expect(renderMarkdown("[图示](dashbear://plugin/diagram/item/d1)")).toContain('data-link-kind="media"');
    expect(renderMarkdown("[官网](https://example.org)")).toContain('data-link-kind="external"');
  });

  it("linkifies bare URLs and angle-bracket autolinks in tables, lists, and prose safely", () => {
    const tableAndList = [
      "| 顺序 | 论文 | 官方下载入口 |",
      "| --- | --- | --- |",
      "| 1 | PT-Tree | https://doi.org/10.1109/tnet.2023.3289029 |",
      "| 2 | DynamicTuple | https://doi.org/10.1016/j.comnet.2021.108630 （ScienceDirect: https://www.sciencedirect.com/science/article/abs/pii/S1389128621005193 ） |",
      "",
      "- **CRP**（ToN 2021）：https://doi.org/10.1109/tnet.2021.3100114",
      "- 维基：(见 https://en.wikipedia.org/wiki/Packet_(networking)).",
      "- 尖括号：<https://ieeexplore.ieee.org/abstract/document/10934909>",
      "- 强调：**https://doi.org/10.1109/tnet.2024.3452780**",
      "- 站内：dashbear://plugin/literature/item/k1?topic=top_1",
    ].join("\n");
    const html = renderMarkdown(tableAndList);
    expect(html).toContain('href="https://doi.org/10.1109/tnet.2023.3289029" data-external-href="https://doi.org/10.1109/tnet.2023.3289029" data-link-kind="external">https://doi.org/10.1109/tnet.2023.3289029</a>');
    expect(html).toContain('data-external-href="https://www.sciencedirect.com/science/article/abs/pii/S1389128621005193"');
    expect(html).toContain('data-external-href="https://doi.org/10.1109/tnet.2021.3100114"');
    expect(html).toContain('data-external-href="https://en.wikipedia.org/wiki/Packet_(networking)" data-link-kind="external">https://en.wikipedia.org/wiki/Packet_(networking)</a>).');
    expect(html).toContain('data-external-href="https://ieeexplore.ieee.org/abstract/document/10934909"');
    expect(html).toContain('<strong><a href="https://doi.org/10.1109/tnet.2024.3452780" data-external-href="https://doi.org/10.1109/tnet.2024.3452780" data-link-kind="external">https://doi.org/10.1109/tnet.2024.3452780</a></strong>');
    expect(html).toContain('data-rel-href="dashbear://plugin/literature/item/k1?topic=top_1" data-link-kind="pdf"');

    // 独立行内代码 URL（常见于模型输出登录/授权链接）保留代码胶囊并可点击；命令/模板/嵌套链接/非法地址/passive 不误转
    expect(renderMarkdown("点此授权：`https://login.tailscale.com/a/g7a80c02fa3a2c5ac`")).toBe(
      '<p>点此授权：<a href="https://login.tailscale.com/a/g7a80c02fa3a2c5ac" data-external-href="https://login.tailscale.com/a/g7a80c02fa3a2c5ac" data-link-kind="external"><code>https://login.tailscale.com/a/g7a80c02fa3a2c5ac</code></a></p>',
    );
    expect(renderMarkdown("命令 `curl https://code.example.com` 与模板 `https://api.example.com/{id}` 不转换")).toBe(
      "<p>命令 <code>curl https://code.example.com</code> 与模板 <code>https://api.example.com/{id}</code> 不转换</p>",
    );
    expect(renderMarkdown("`https://login.tailscale.com/a/1`", { passive: true })).toBe(
      "<p><code>https://login.tailscale.com/a/1</code></p>",
    );
    const nestedCode = renderMarkdown("[`https://label.example.com`](https://target.example.com)");
    expect(nestedCode.match(/<a\b/g)).toHaveLength(1);
    expect(nestedCode).toContain('data-external-href="https://target.example.com" data-link-kind="external"><code>https://label.example.com</code></a>');
    const nested = renderMarkdown("[https://label.example.com](https://target.example.com)");
    expect(nested.match(/<a\b/g)).toHaveLength(1);
    expect(nested).toContain('data-external-href="https://target.example.com"');
    expect(renderMarkdown("无效 https:// 与 http://user:pass@evil.test 不转换")).not.toContain("<a ");
    expect(renderMarkdown("https://doi.org/10.1109/tnet.2023.3289029", { passive: true })).toBe(
      "<p>https://doi.org/10.1109/tnet.2023.3289029</p>",
    );
  });

  it("renders outline and image placeholders once, without fetching on render", () => {
    const loadImage = vi.fn(() => "/never");
    const path = "reports/intro.md";
    const prepared = prepareMarkdown("# 标题\n![图](../assets/a%20b.png)\n\n![远程](https://example.org/a.png)\n\n结论", path);
    expect(prepared.toc[0]?.text).toBe("标题");
    const html = renderToStaticMarkup(React.createElement(MarkdownReader, { path, prepared, loadImage }));
    expect(html).toContain("db-md-image-pending");
    expect(html).toContain("打开外部链接");
    expect(html).toContain("结论");
    expect(html).not.toContain("<img");
    expect(loadImage).not.toHaveBeenCalled();
    expect(renderMarkdown("![图](local.png)", { passive: true })).toBe("<p>图</p>");
  });

  it("decodes file names once and rejects encoded escapes, schemes and absolute paths", () => {
    expect(resolveRunRelativeImagePath("docs/a.md", "./中%20文%23.png?x=2")).toBe("docs/中 文#.png");
    for (const value of ["%2e%2e/%2e%2e/a", "%2Fsecret", "%5Csecret", "file%3A///a", "D:/x", "%00png"]) {
      expect(resolveRunRelativeImagePath("docs/a.md", value)).toBeNull();
    }
  });

  it("shares pending reads, retries failures, bounds storage and isolates scopes", async () => {
    const load = vi.fn(async (key: string) => "A/" + key);
    const read = imageLoader(load);
    expect(await Promise.all([read("a"), read("a")])).toEqual(["A/a", "A/a"]);
    expect(await read("a")).toBe("A/a");
    expect(load).toHaveBeenCalledTimes(1);
    expect(await imageLoader(key => "B/" + key)("a")).toBe("B/a");
    for (let i = 0; i < 40; i++) await read(String(i));
    await read("a");
    expect(load).toHaveBeenCalledTimes(42);
    load.mockRejectedValueOnce(Error("retry"));
    await expect(read("new")).rejects.toThrow("retry");
    expect(await read("new")).toBe("A/new");
  });

  it("renders a single preview/edit toggle button with no split mode", () => {
    const modes = (mode: "preview" | "edit", prefix?: string) => renderToStaticMarkup(React.createElement(DocumentModes, {
      mode, change: () => {}, ...(prefix ? { prefix } : {}),
    }));
    const previewHtml = modes("preview");
    expect(previewHtml.match(/<button\b/g)).toHaveLength(1);
    expect(previewHtml).toContain('data-file-mode="edit"');
    expect(previewHtml).toContain('data-doc-mode="preview"');
    expect(previewHtml).toContain(">编辑<");
    expect(previewHtml).not.toContain("双栏");
    expect(previewHtml).not.toContain("split");

    const editHtml = modes("edit", "topic-agents");
    expect(editHtml.match(/<button\b/g)).toHaveLength(1);
    expect(editHtml).toContain('data-testid="topic-agents-mode-toggle"');
    expect(editHtml).toContain('data-doc-mode="edit"');
    expect(editHtml).toContain(">预览<");
    expect(editHtml).not.toContain("data-file-mode");
  });

  it("reveals headings by generated md-h id, raw text, and punctuation-stripped markdown slugs", () => {
    const scrolled: string[] = [];
    const makeHeading = (id: string, text: string) => ({
      id,
      innerText: text,
      textContent: text,
      scrollIntoView: () => scrolled.push(id),
    });
    const headings = [
      makeHeading("md-h-2", "一、博士大论文现状与四线真实家底体检"),
      makeHeading("md-h-3", "1.2 四条成果线真实水位表"),
      makeHeading("md-h-8", "四、后续最可行的三条工作路线（按投入产出比与毕业确定性排序）"),
      makeHeading("md-h-9", "核心结论"),
      makeHeading("md-h-10", "核心结论"),
    ];
    const root = {
      querySelectorAll: () => headings,
      querySelector: () => null,
    } as unknown as HTMLElement;
    const toast = vi.fn();

    // 1. 精确命中 renderMarkdownWithToc 生成的 md-h-N（可区分同名标题）
    expect(revealAnchor(root, "md-h-10", toast)).toBe(true);
    expect(scrolled.at(-1)).toBe("md-h-10");

    // 2. 兼容去掉中英文标点的 GitHub / outline slug
    expect(revealAnchor(root, "四后续最可行的三条工作路线按投入产出比与毕业确定性排序", toast)).toBe(true);
    expect(scrolled.at(-1)).toBe("md-h-8");
    expect(revealAnchor(root, "12-四条成果线真实水位表", toast)).toBe(true);
    expect(scrolled.at(-1)).toBe("md-h-3");

    // 3. 兼容带标点的原始标题文本
    expect(revealAnchor(root, "1.2 四条成果线真实水位表", toast)).toBe(true);
    expect(scrolled.at(-1)).toBe("md-h-3");
    expect(toast).not.toHaveBeenCalled();

    // 4. 找不到时返回 false 并给出提示
    expect(revealAnchor(root, "不存在的章节", toast)).toBe(false);
    expect(toast).toHaveBeenCalledWith("文件已打开，未找到指定位置");
  });
});
