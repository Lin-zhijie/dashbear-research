import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  REPORTS_DIR,
  parseMarkdownSummary,
  parseDateAndFallbackTitle,
  listTopicReports,
  ensureReportsDir,
} = require("../desktop/lib/topic-reports.cjs");
const { composeInstructions } = require("../desktop/lib/chat/bot-context.cjs");

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-reports-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("topic-reports scanner", () => {
  it("returns empty non-existent payload when reports/ does not exist", async () => {
    const root = await makeWorkspace();
    const res = await listTopicReports(root);
    expect(res.exists).toBe(false);
    expect(res.directory).toBe(REPORTS_DIR);
    expect(res.items).toEqual([]);
    expect(res.summary.total).toBe(0);
    expect(res.summary.latestDate).toBeNull();
  });

  it("extracts frontmatter-stripped title, excerpt, outline, word count, stats and references", () => {
    const md = [
      "\uFEFF---",
      "author: main-bot",
      "---",
      "",
      "# 2026 Q4 关键实验总报告",
      "",
      "这是一份面向导师的阶段性重大汇报，汇总了三组核心实验结论与下一步路线。",
      "",
      "## 核心结论",
      "",
      "详情见 [主实验 Run](../runs/change/2026-12-20-rdma-tune/README.md) 以及 [架构图](dashbear://plugin/diagram/diagram/main)。",
      "",
      "![吞吐曲线](assets/throughput.png)",
      "",
      "| 方案 | 吞吐 |",
      "| --- | --- |",
      "| 基线 | 100 |",
      "",
      "### 误差来源分析",
      "参考 [论文链接](https://arxiv.org/abs/2401.00001) 与 [补充表](tables/summary.csv)。",
    ].join("\n");

    const meta = parseMarkdownSummary(md);
    expect(meta.title).toBe("2026 Q4 关键实验总报告");
    expect(meta.excerpt).toContain("面向导师的阶段性重大汇报");
    expect(meta.outline.map((o: any) => o.text)).toEqual(["核心结论", "误差来源分析"]);
    expect(meta.wordCount).toBeGreaterThan(20);
    expect(meta.readingMinutes).toBeGreaterThanOrEqual(1);
    expect(meta.stats.images).toBe(1);
    expect(meta.stats.tables).toBe(1);
    expect(meta.stats.runs).toBe(1);
    expect(meta.stats.plugins).toBe(1);
    expect(meta.stats.external).toBe(1);
    expect(meta.stats.files).toBe(1);
    expect(meta.references.some((r: any) => r.kind === "run")).toBe(true);
    expect(meta.references.some((r: any) => r.kind === "plugin")).toBe(true);
  });

  it("报告把不同材料按任务身份计数，明确的源文件链接仍是文件", () => {
    const meta = parseMarkdownSummary([
      "[证据](dashbear://run/run_abc?topic=top_test&path=evidence%2Ftable.md#result)",
      "[报告](dashbear://run/run_abc?topic=top_test)",
      "[源文件](dashbear://file/runs/change/test/README.md)",
    ].join("\n"));
    expect(meta.stats).toMatchObject({runs:1,files:1});
    expect(meta.references.map((r: any) => r.kind)).toEqual(["run","run","file"]);
  });

  it("parses date prefix and fallback title cleanly", () => {
    const dated = parseDateAndFallbackTitle("2026-12-24-midterm-review.md", "2026-11-01T00:00:00.000Z");
    expect(dated).toEqual({
      date: "2026-12-24",
      hasExplicitDate: true,
      fallbackTitle: "midterm review",
    });

    const undated = parseDateAndFallbackTitle("final_deck.pptx", "2026-12-10T08:00:00.000Z");
    expect(undated).toEqual({
      date: "2026-12-10",
      hasExplicitDate: false,
      fallbackTitle: "final deck",
    });
  });

  it("scans single files and folder bundles, chooses primary entry, sorts newest first, and computes summary", async () => {
    const root = await makeWorkspace();
    const reportsDir = path.join(root, REPORTS_DIR);
    await fs.mkdir(path.join(reportsDir, "2026-12-24-annual-summary", "assets"), { recursive: true });

    await fs.writeFile(
      path.join(reportsDir, "2026-12-24-annual-summary", "README.md"),
      "# 年度重大成果汇报\n\n这是年度总结正文内容，涵盖所有关键突破。\n\n## 实验回顾\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(reportsDir, "2026-12-24-annual-summary", "assets", "fig1.png"),
      Buffer.from("png"),
    );
    await fs.writeFile(
      path.join(reportsDir, "2026-12-24-annual-summary", "slides.pptx"),
      Buffer.from("pptx"),
    );
    await fs.writeFile(path.join(reportsDir, "2026-11-15-review.pdf"), Buffer.from("%PDF-1.4"));
    await fs.writeFile(
      path.join(reportsDir, "2026-10-03-kickoff.md"),
      "# 立项汇报\n\n明确课题边界与里程碑。\n",
      "utf8",
    );
    // Ignored hidden files
    await fs.writeFile(path.join(reportsDir, ".DS_Store"), "ignore");

    const res = await listTopicReports(root);
    expect(res.exists).toBe(true);
    expect(res.items.map((i: any) => i.date)).toEqual(["2026-12-24", "2026-11-15", "2026-10-03"]);

    const bundle = res.items[0];
    expect(bundle.isBundle).toBe(true);
    expect(bundle.primaryPath).toBe("reports/2026-12-24-annual-summary/README.md");
    expect(bundle.title).toBe("年度重大成果汇报");
    expect(bundle.assets.length).toBe(2);
    expect(bundle.imageAssetCount).toBe(1);

    expect(res.summary.total).toBe(3);
    expect(res.summary.markdownCount).toBe(2);
    expect(res.summary.pdfCount).toBe(1);
    expect(res.summary.bundleCount).toBe(1);
    expect(res.summary.latestDate).toBe("2026-12-24");
    expect(res.summary.months).toEqual([
      { month: "2026-10", count: 1 },
      { month: "2026-11", count: 1 },
      { month: "2026-12", count: 1 },
    ]);
  });

  it("ignores symlink escapes outside topicRoot/reports/", async () => {
    const root = await makeWorkspace();
    const outside = await makeWorkspace();
    const secretFile = path.join(outside, "secret.md");
    await fs.writeFile(secretFile, "# SECRET\nshould not leak", "utf8");

    const reportsDir = path.join(root, REPORTS_DIR);
    await fs.mkdir(reportsDir, { recursive: true });
    await fs.writeFile(path.join(reportsDir, "2026-12-01-safe.md"), "# Safe Report\n\nNormal text.", "utf8");

    let created = false;
    try {
      await fs.symlink(secretFile, path.join(reportsDir, "2026-12-25-escape.md"));
      created = true;
    } catch {
      // On Windows without symlink privilege, skip symlink creation assertion
    }

    const res = await listTopicReports(root);
    expect(res.items.map((i: any) => i.title)).toEqual(["Safe Report"]);
    if (created) {
      expect(res.items.some((i: any) => i.title.includes("SECRET"))).toBe(false);
    }
  });

  it("creates reports/ directory via ensureReportsDir safely", async () => {
    const root = await makeWorkspace();
    const dir = await ensureReportsDir(root);
    expect(dir).toBe(REPORTS_DIR);
    const stat = await fs.stat(path.join(root, REPORTS_DIR));
    expect(stat.isDirectory()).toBe(true);
  });
});

describe("major reports dual-layer guidance", () => {
  it("registers gent_usage_major_report pointing to an existing guidance file", async () => {
    const manifestPath = path.resolve(__dirname, "../config/guidance/manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const entry = manifest.entries.find((e: any) => e.id === "gent_usage_major_report");
    expect(entry).toBeDefined();
    expect(entry.categoryId).toBe("gcat_dashbear_usage");
    const docPath = path.resolve(__dirname, "../config/guidance", entry.file);
    const doc = await fs.readFile(docPath, "utf8");
    expect(doc).toContain("reports/");
    expect(doc).toContain("YYYY-MM-DD-<简短主题>");
  });

  it("mentions reports/ convention in work-philosophy.md and coreSeat/workerSeat", async () => {
    const philPath = path.resolve(__dirname, "../config/guidance/work-philosophy.md");
    const phil = await fs.readFile(philPath, "utf8");
    expect(phil).toContain("reports/");
    expect(phil).toContain("gent_usage_major_report");

    const home = composeInstructions({ role: "home", topicId: "topic_1", cwd: "/tmp/t" });
    const worker = composeInstructions({ role: "subchat", topicId: "topic_1", cwd: "/tmp/w" });
    expect(home.text).toContain("reports/");
    expect(home.text).toContain("gent_usage_major_report");
    expect(worker.text).toContain("reports/");
  });
});
