import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../packages/document-kit/src/markdown.js";
import { MarkdownView } from "../packages/document-kit/src/reader.js";

describe("document-kit nested lists, ordered list start numbering, and MarkdownView reuse", () => {
  it("nests indented sublists inside parent <li> without resetting outer <ol> numbering", () => {
    const md = [
      "1. 补齐 4 篇卡脖子原文 PDF",
      "2. 下一阶段主攻方向拍板：",
      "   - 选项 A（推荐）：启动路线 1",
      "   - 选项 B：转向路线 2",
      "3. 独占裸机 Linux（带 `perf` PMU）环境确认",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toBe(
      [
        "<ol>",
        "<li>补齐 4 篇卡脖子原文 PDF</li>",
        "<li>下一阶段主攻方向拍板：",
        "<ul>",
        "<li>选项 A（推荐）：启动路线 1</li>",
        "<li>选项 B：转向路线 2</li>",
        "</ul>",
        "</li>",
        "<li>独占裸机 Linux（带 <code>perf</code> PMU）环境确认</li>",
        "</ol>",
      ].join("\n"),
    );
  });

  it("preserves <ol start=\"N\"> when an ordered list resumes after non-indented bullets, paragraphs, or code", () => {
    const md = [
      "1. 第一项",
      "2. 第二项：",
      "- 选项 A（未缩进）",
      "- 选项 B（未缩进）",
      "3. 第三项",
      "",
      "中间一段说明。",
      "",
      "4. 第四项",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toContain('<ol start="3">\n<li>第三项</li>\n</ol>');
    expect(html).toContain('<ol start="4">\n<li>第四项</li>\n</ol>');
  });

  it("supports loose lists with blank lines between items and nested multi-level lists", () => {
    const md = [
      "1. 第一项",
      "",
      "2. 第二项：",
      "",
      "   - 子项 A",
      "     1. 孙项 1",
      "     2. 孙项 2",
      "",
      "   - 子项 B",
      "",
      "3. 第三项（含公式 $O(n \\log n)$）",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html.match(/<ol\b/g)).toHaveLength(2);
    expect(html).not.toContain('<ol start="3">');
    expect(html).toContain("<li>子项 A\n<ol>\n<li>孙项 1</li>\n<li>孙项 2</li>\n</ol>\n</li>");
    expect(html).toContain("katex");
    expect(html).toContain("</ul>\n</li>\n<li>第三项");
  });

  it("keeps indented tight continuation lines inside the same <li>", () => {
    const md = [
      "1. 第一行内容",
      "   第二行延续说明",
      "2. 下一条",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html).toBe("<ol>\n<li>第一行内容<br />第二行延续说明</li>\n<li>下一条</li>\n</ol>");
  });

  it("MarkdownView unifies db-prose class, LaTeX, Mermaid placeholder, and passive mode", () => {
    const activeHtml = renderToStaticMarkup(
      React.createElement(MarkdownView, {
        className: "db-g-prose",
        text: "公式 $E=mc^2$\n\n```mermaid\ngraph LR\nA-->B\n```",
      }),
    );
    expect(activeHtml).toContain('class="db-prose db-g-prose"');
    expect(activeHtml).toContain("katex");
    expect(activeHtml).toContain('class="db-md-mermaid"');

    const passiveHtml = renderToStaticMarkup(
      React.createElement(MarkdownView, {
        as: "article",
        passive: true,
        className: "db-role-prose",
        text: "公式 $a+b=c$\n\n1. 首项\n   - 子项\n2. 次项",
      }),
    );
    expect(passiveHtml).toMatch(/^<article class="db-prose db-role-prose">/);
    expect(passiveHtml).toContain("katex");
    expect(passiveHtml).toContain("<ul>\n<li>子项</li>\n</ul>\n</li>\n<li>次项</li>");
  });

  it("renders nested blockquote -> list -> indented fenced code block cleanly", () => {
    const md = [
      "> **回收效果预估**：",
      "> - **不删** `ton-*`/`ms-*`：只压缩当前已清出的 13 GB",
      "> - *压缩命令（需主人以管理员 PowerShell 执行）*：",
      ">   ```powershell",
      ">   wsl --shutdown",
      ">   wsl --manage Ubuntu-22.04 --set-sparse true",
      ">   # 或用 diskpart compact vdisk 立刻收回空块",
      ">   ```",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html.match(/<blockquote>/g)).toHaveLength(1);
    expect(html).toContain("<ul>");
    expect(html).toContain(
      '<pre data-lang="powershell"><code>wsl --shutdown\nwsl --manage Ubuntu-22.04 --set-sparse true\n# 或用 diskpart compact vdisk 立刻收回空块</code></pre>',
    );
    expect(html).not.toContain("```powershell");
  });

  it("supports 4-space and tab indented fenced code blocks inside ordered and nested lists without breaking numbering", () => {
    const md = [
      "1. 安装依赖：",
      "",
      "    ```bash",
      "    npm install",
      "    npm run build",
      "    ```",
      "",
      "2. 嵌套子项：",
      "   - 示例 C++ 代码：",
      "\t```c++",
      "\tint x = 1;",
      "\t  int y = 2;",
      "\t```",
      "3. 完成",
    ].join("\n");
    const html = renderMarkdown(md);
    expect(html.match(/<ol\b/g)).toHaveLength(1);
    expect(html).not.toContain('<ol start="2">');
    expect(html).not.toContain('<ol start="3">');
    expect(html).toContain('<pre data-lang="bash"><code>npm install\nnpm run build</code></pre>');
    expect(html).toContain('<pre data-lang="c++"><code>int x = 1;\n  int y = 2;</code></pre>');
    expect(html).toContain("<li>完成</li>");
  });

  it("supports multi-backtick inline code containing backticks and extended fence language names", () => {
    expect(renderMarkdown("用 `` `code` `` 和 ``` ``a`` ``` 表示代码")).toBe(
      "<p>用 <code>`code`</code> 和 <code>``a``</code> 表示代码</p>",
    );
    expect(renderMarkdown("未闭合反引号 ` 保持原样")).toBe("<p>未闭合反引号 ` 保持原样</p>");
    expect(renderMarkdown("```c#:example\nConsole.WriteLine();\n```")).toBe(
      '<pre data-lang="c#"><code>Console.WriteLine();</code></pre>',
    );
    expect(renderMarkdown("```vue.js {1,3}\n<template/>\n```")).toBe(
      '<pre data-lang="vue.js"><code>&lt;template/&gt;</code></pre>',
    );
  });

  it("renders GFM alerts ([!NOTE]/[!TIP]/[!IMPORTANT]/[!WARNING]/[!CAUTION]) cleanly without raw markers", () => {
    const noteMd = [
      "> [!NOTE]",
      ">",
      "> 检测到 [01-流水线技术-杨晨修改.pptx](01-流水线技术-杨晨修改.pptx) 当前处于锁定状态。",
    ].join("\n");
    const noteHtml = renderMarkdown(noteMd);
    expect(noteHtml).toContain('class="db-md-alert db-md-alert-note"');
    expect(noteHtml).toContain('data-alert-type="note"');
    expect(noteHtml).toContain("<span>说明</span>");
    expect(noteHtml).not.toContain("[!NOTE]");
    expect(noteHtml).toContain('data-rel-href="01-流水线技术-杨晨修改.pptx"');

    const customTitleHtml = renderMarkdown("> [!WARNING] 文件锁定提醒\n> 请先关闭 PowerPoint\n> - 再继续写回");
    expect(customTitleHtml).toContain('class="db-md-alert db-md-alert-warning"');
    expect(customTitleHtml).toContain("<span>文件锁定提醒</span>");
    expect(customTitleHtml).toContain("<ul>\n<li>再继续写回</li>\n</ul>");

    const singleLineHtml = renderMarkdown("> [!TIP] 建议先保存草稿");
    expect(singleLineHtml).toContain('class="db-md-alert db-md-alert-tip"');
    expect(singleLineHtml).toContain("<span>建议</span>");
    expect(singleLineHtml).toContain("<p>建议先保存草稿</p>");

    expect(renderMarkdown("> [!IMPORTANT]\n> 关键约束")).toContain('data-alert-type="important"');
    expect(renderMarkdown("> [!CAUTION]\n> 危险操作")).toContain('data-alert-type="caution"');
    // 普通引用保持原样
    expect(renderMarkdown("> 普通引用文字")).toBe("<blockquote>普通引用文字</blockquote>");
  });

  it("supports GFM task lists, table column alignment, kbd, and bold-italic without mangling snake_case", () => {
    const taskHtml = renderMarkdown("- [x] 已完成验收\n  - [ ] 子项待办\n- [ ] 待处理");
    expect(taskHtml).toContain('class="db-md-task-item is-checked" data-checked="true"');
    expect(taskHtml).toContain('class="db-md-task-item" data-checked="false"');
    expect(taskHtml).not.toContain("[x]");
    expect(taskHtml).not.toContain("[ ]");

    const tableHtml = renderMarkdown("| 项目 | 状态 | 数值 |\n| :--- | :---: | ---: |\n| A | OK | 42 |");
    expect(tableHtml).toContain('<th>项目</th><th class="db-md-align-center">状态</th><th class="db-md-align-right">数值</th>');
    expect(tableHtml).toContain('<td>A</td><td class="db-md-align-center">OK</td><td class="db-md-align-right">42</td>');

    expect(renderMarkdown("按 <kbd>Ctrl</kbd>+<kbd>C</kbd>，保留 snake_case_var，支持 __加粗__ 和 ***粗斜体***")).toBe(
      "<p>按 <kbd>Ctrl</kbd>+<kbd>C</kbd>，保留 snake_case_var，支持 <strong>加粗</strong> 和 <strong><em>粗斜体</em></strong></p>",
    );
    expect(renderMarkdown("## 章节标题 ##")).toContain(">章节标题</h2>");
  });
});
