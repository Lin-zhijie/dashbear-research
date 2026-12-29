import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FileEditors, SessionFiles } from "../desktop/renderer-src/views/file-editors.js";

const view = (file: string) => readFileSync(new URL("../desktop/renderer-src/views/" + file, import.meta.url), "utf8");
const filesModule = "../desktop/renderer-src/views/TopicFilesView.js";
const { TopicFilesView } = await import(filesModule);

function renderFiles(overrides: object) {
  return renderToStaticMarkup(createElement(TopicFilesView, {
    topic: { id: "reader", title: "阅读", workspaceRoot: "/test" },
    path: "", refreshToken: 0, visible: true, onNavigate() {}, onToast() {}, ...overrides,
  }));
}

describe("正文与右侧导航", () => {
  it("文件台、会话编辑和只读预览保持相同的正文、文件树顺序", () => {
    const embedded = { editors: new FileEditors(), treeOpen: true, onToggleTree() {} };
    for (const props of [{}, { embedded }, { side: new SessionFiles() }]) {
      const html = renderFiles(props);
      expect(html).toMatch(/db-files-workspace.*db-files-list/s);
      expect(html).toContain("从右侧选择文件");
      expect(html.match(/class="db-files-list"/g)).toHaveLength(1);
    }
    expect(view("session-files.css")).not.toContain("row-reverse");
  });

  it("恢复已打开的文件时，测量前不让文件树覆盖阅读区", () => {
    const editors = new FileEditors();
    const path = "notes.md";
    const tab = editors.open(path);
    tab.previewTop = 250;
    const html = renderFiles({ path, embedded: { editors, treeOpen: true, onToggleTree() {} } });
    expect(html).toContain('aria-label="展开文件目录" aria-expanded="false"');
    expect(html).toMatch(/<aside[^>]+hidden=""/);
    expect(tab.previewTop).toBe(250);
    expect(view("topic-files.css")).toMatch(/is-tree-overlay > .db-files-list[^}]*inset: 0 0 0 auto/);
  });

  it("报告只有一个右栏，窄屏仍可打开章节、交付件和引用", () => {
    const report = view("TopicReportsView.tsx");
    expect(report.match(/<aside /g)).toHaveLength(1);
    expect(report).toMatch(/<\/main>.*<aside .*db-rpt-rail-right.*db-rpt-toc.*selectedItem.assets.*groupedRefs.map.*<\/aside>/s);
    expect(report).toContain("aria-expanded={railOpen}");
    expect(view("topic-reports.css")).toMatch(/is-compact .db-rpt-rail-right[^}]*inset: 0 0 0 auto/);
  });

  it("共享 PDF 阅读器先呈现正文，书签按需从右边打开", () => {
    const pdf = view("../../../packages/document-kit/src/pdf.tsx");
    const css = view("../../../packages/document-kit/src/pdf.css");
    expect(pdf).toMatch(/className="db-pdf-pages".*outlineOpen && hasOutline.*className="db-pdf-outline"/s);
    expect(pdf).not.toContain("setOutlineOpen(true)");
    expect(pdf).toContain("aria-expanded={outlineOpen}");
    expect(pdf).toMatch(/aria-label="PDF 页码".*applyZoom\(1\).*className="db-pdf-reader-actions".*>原生<\/button>.*data-pdf-outline-toggle/s);
    expect(css).toMatch(/is-outline-overlay \.db-pdf-outline\s*\{[^}]*right:\s*0/);
  });

  it("文档、指令、提交与补丁的局部目录都排在阅读区后面", () => {
    expect(view("ToolsView.tsx")).toMatch(/<\/article>\s*<aside aria-label="工具与文档目录"/);
    expect(view("guidance/RoleSystem.tsx")).toMatch(/<InstructionSection .*<nav aria-label="助手指令目录"/s);
    expect(view("guidance/L1Inspector.tsx")).toMatch(/<BlockDiff .*<nav aria-label="区块定位"/s);
    for (const page of ["TasksView", "GitHistoryView", "SettingsView", "guidance/PersonalExperienceView",
      "guidance/PlaybookLibraryView", "guidance/PluginStandardsView", "guidance/UsageStandardsView"]) {
      const layout = view(page + ".tsx");
      expect(layout).toMatch(/db-split-content.*db-split-index/s);
      expect(layout).not.toContain("db-split-left");
    }
    expect(view("../shell.css")).toMatch(/@container indexed [^{]*\{\s*\.db-split > \.db-split-index[^}]*grid-column: 1/);
  });
});
