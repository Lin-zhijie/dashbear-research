import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

const require = createRequire(import.meta.url);
const { readRunDocument, listRunFiles, resolveRunFilePath, listTopicFiles, readTopicFile, saveTopicFile } = require("../desktop/lib/run-documents.cjs") as {
  listTopicFiles: (root: string, relativePath: string) => Promise<Array<{ name: string; directory: boolean }>>;
  saveTopicFile: (root: string, request: { relativePath: string; content: string; expectedHash: unknown }) => Promise<{ hash: string }>;
  readTopicFile: (root: string, relativePath: string, options?: { forceText?: boolean; full?: boolean }) => Promise<Record<string, unknown>>;
  listRunFiles: (runDir: string, folder?: string, recursive?: boolean) => Promise<Array<{ relativePath: string; directory: boolean }>>;
  readRunDocument: (runDir: string, relativePath?: string, includeReports?: boolean) => Promise<Record<string, unknown>>;
  resolveRunFilePath: (runDir: string, relativePath?: string) => Promise<Record<string, unknown>>;
};

let kernel: TestKernel | undefined;
const tempDirs: string[] = [];

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

interface ReportingGuidanceView {
  readmePath: string;
  readmeStatus: string;
  progressVersion: number;
  scenario: "new-run" | "existing-run";
  writeCount: number;
  narrativeFocus: string;
  recommendedGuidanceIds: string[];
  nextRead?: Array<{ tool: "research_get_guidance"; arguments: { entryId: string } | { entryIds: string[] }; reason: string }>;
  reportPhases: Array<{ phase: string; when: string; mustCover: string[] }>;
  appendPolicy: string[];
  reportContentContract: string[];
  taskReportResponsibilities: string[];
  structuredAnnotationResponsibilities: string[];
  hint: string;
  updateProgressTemplate?: {
    tool: "research_update_run_progress";
    arguments: {
      runId: string;
      expectedVersion: number;
      summary: string;
    };
  };
}

describe("任务报告（README 化）与第四层 reportingGuidance 即时引导", { timeout: 60000 }, () => {
  it("新 Run 生成叙事型 README 模板，并在 create/get/resume 返回体按收敛条件提供 reportingGuidance", async () => {
    kernel = await startTestKernel();
    const k = kernel;

    const topic = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "任务报告与第四层引导测试",
        goal: "验证 README 模板、reportingGuidance 职责说明与收敛条件",
        workspaceRoot: k.workspaceA,
        preferences: {},
        idempotencyKey: `rg-topic-${Date.now()}-${Math.random()}`,
      },
    })).topic;

    // 1. 新建 Run：返回 reportingGuidance，讲清任务报告与结构化标注的双层职责
    const created = structuredContent<{
      run: { id: string; directoryPath: string; relativeDirectory: string };
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "任务报告样板验证",
        goal: "验证 README 脚手架与第四层 reportingGuidance",
        workspaceMode: "direct",
        idempotencyKey: `rg-run-${Date.now()}-${Math.random()}`,
      },
    }));

    expect(created.reportingGuidance).toBeDefined();
    const guidance = created.reportingGuidance!;
    expect(guidance.readmeStatus).toBe("pending");
    expect(guidance.progressVersion).toBe(1);
    // 新建 Run：两次写作（开局 + 收口），提供自由叙事要求、Playbook 推荐、直改/追加规则与内容契约
    expect(guidance.scenario).toBe("new-run");
    expect(guidance.writeCount).toBe(2);
    expect(guidance.narrativeFocus).toContain("书面汇报");
    expect(guidance.narrativeFocus).toContain("前因后果");
    expect(guidance.recommendedGuidanceIds).toEqual([
      "gent_wf_code_change",
      "gent_usage_narrative_report",
    ]);
    expect(guidance.nextRead).toEqual([
      {
        tool: "research_get_guidance",
        arguments: { entryIds: ["gent_wf_code_change", "gent_usage_narrative_report"] },
        reason: expect.any(String),
      },
    ]);
    expect(guidance.reportPhases.map(item => item.phase)).toEqual(["开局（动手前）", "收口（全部做完后）"]);
    expect(guidance.reportPhases[0]!.mustCover.join("\n")).toContain("前因后果");
    expect(guidance.reportPhases[1]!.mustCover.join("\n")).toContain("结果与依据");
    expect(guidance.appendPolicy.join("\n")).toContain("直接改写");
    expect(guidance.appendPolicy.join("\n")).toContain("追加");
    expect(guidance.reportContentContract.join("\n")).toContain("自主组织结构");
    expect(guidance.hint).toContain("自由叙事");
    expect(guidance).not.toHaveProperty("recommendedSections");
    expect(guidance.taskReportResponsibilities.join("\n")).toContain("「文件」页");
    expect(guidance.taskReportResponsibilities.join("\n")).toContain("前因后果");
    expect(guidance.taskReportResponsibilities.join("\n")).toContain("实时文件树");
    expect(guidance.taskReportResponsibilities.join("\n")).toContain("对人阅读引导");
    expect(guidance.structuredAnnotationResponsibilities.join("\n")).toContain("research_update_run_progress");
    expect(guidance.structuredAnnotationResponsibilities.join("\n")).toContain("progress.json");
    expect(guidance.updateProgressTemplate?.tool).toBe("research_update_run_progress");
    expect(guidance.updateProgressTemplate?.arguments.runId).toBe(created.run.id);
    expect(guidance.updateProgressTemplate?.arguments).not.toHaveProperty("status");

    // 验证磁盘脚手架 README.md 为极简自由叙事起手式（不再强塞 9 个固定空标题与一级资产表）
    const scaffoldReadme = await fs.readFile(path.join(created.run.directoryPath, "README.md"), "utf8");
    expect(scaffoldReadme).toContain("<!-- dashbear-readme:pending -->");
    expect(scaffoldReadme).toContain("给 AI 的汇报要求");
    expect(scaffoldReadme).toContain("前因后果");
    expect(scaffoldReadme).toContain("在做什么、做到哪了");
    expect(scaffoldReadme).toContain("目前的结果与依据");
    expect(scaffoldReadme).toContain("禁止机械堆砌固定小标题");
    expect(scaffoldReadme).not.toContain("## 朴素需求");
    expect(scaffoldReadme).not.toContain("## 报告索引");
    expect(scaffoldReadme).not.toContain("## 一级资产");

    // 2. README 仍处于 pending 时，research_get_run 附带 reportingGuidance
    const detailBefore = structuredContent<{
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(detailBefore.reportingGuidance).toBeDefined();
    expect(detailBefore.reportingGuidance!.readmeStatus).toBe("pending");

    // 3. 用自由叙事补全任务报告 README.md（不写固定章节名，也不写「## 一级资产」）并更新结构化进展标注
    await fs.writeFile(
      path.join(created.run.directoryPath, "README.md"),
      [
        "# 任务报告样板验证",
        "",
        "## 为什么做这件事",
        "",
        "为了验证自由叙事汇报在移除固定章节和一级资产表后仍能被内核正确判定为完成并收敛提示。",
        "",
        "## 最终验证与结论",
        "",
        "已写入完整自由叙事正文并核对 [contract.json](contract.json)，确认无需手工抄写文件树即可通过检查。",
        "",
      ].join("\n"),
      "utf8",
    );
    await k.client.invoke({
      name: guidance.updateProgressTemplate!.tool,
      arguments: guidance.updateProgressTemplate!.arguments,
    });

    // 4. README 完整后，即使存在内核临时目录 tmp/（含空壳 tmp/README.md），也不应触发 missingAssets 或 README_OR_INDEX_DRIFT
    await fs.mkdir(path.join(created.run.directoryPath, "tmp"), { recursive: true });
    await fs.writeFile(path.join(created.run.directoryPath, "tmp", "README.md"), "# Run 临时目录\n", "utf8");
    const detailAfter = structuredContent<{
      readmes: Array<{ scope: string; status: string; missingAssets: string[]; path: string }>;
      summary: { attentionReasons: string[] };
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(detailAfter.reportingGuidance).toBeUndefined();
    const runRootReadme = detailAfter.readmes.find(item => item.scope === "run");
    expect(runRootReadme?.status).toBe("complete");
    expect(runRootReadme?.missingAssets).toEqual([]);
    expect(detailAfter.readmes.some(item => item.path.replaceAll("\\", "/").includes("/tmp/"))).toBe(false);
    expect(detailAfter.summary.attentionReasons).not.toContain("README_OR_INDEX_DRIFT");

    // 5. 管理台 UI 遵循「正常即安静」：不渲染易变「待补全」徽章与横幅，也不在任务详情标签上显示笼统的「异常」
    const appJs = await fs.readFile(path.resolve("desktop/renderer-src/views/TasksView.tsx"), "utf8");
    expect(appJs).not.toContain("待补全");
    expect(appJs).not.toContain("run-doc-pending-banner");
    expect(appJs).not.toContain("hasChecklistFail");

    // 5. active 且 README 完整、progress 已更新时，普通 resume 同样收敛；从归档拉起时重新附带引导
    const resumedActive = structuredContent<{
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "常规继续" },
    }));
    expect(resumedActive.reportingGuidance).toBeUndefined();

    await k.client.invoke({
      name: "research_archive_run",
      arguments: { runId: created.run.id, category: "adopted", summary: "归档测试" },
    });
    const archivedGet = structuredContent<{
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(archivedGet.reportingGuidance).toBeUndefined();

    const resumedFromArchive = structuredContent<{
      restoredFromArchive: boolean;
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "从归档拉起续写" },
    }));
    expect(resumedFromArchive.restoredFromArchive).toBe(true);
    expect(resumedFromArchive.reportingGuidance).toBeDefined();
  });

  it("已有 Run 上继续改时只要求一次写作，并给出直改与追加规则", async () => {
    kernel = await startTestKernel();
    const k = kernel;

    const topic = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "已有 Run 写作节奏测试",
        goal: "验证 existing-run 场景只要求一次写作并区分直改与追加",
        workspaceRoot: k.workspaceA,
        preferences: {},
        idempotencyKey: `rg2-topic-${Date.now()}-${Math.random()}`,
      },
    })).topic;

    const created = structuredContent<{
      run: { id: string };
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "已有 Run 多轮修改",
        goal: "验证第二轮只写一次报告",
        workspaceMode: "direct",
        idempotencyKey: `rg2-run-${Date.now()}-${Math.random()}`,
      },
    }));
    expect(created.reportingGuidance?.scenario).toBe("new-run");

    // 只更新结构化标注、报告仍未完成：说明已离开「动手之前」，进入已有 Run 的多轮修改
    await k.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.reportingGuidance!.progressVersion,
        summary: "开局报告已写，进入实现",
      },
    });

    const resumed = structuredContent<{
      reportingGuidance?: ReportingGuidanceView;
    }>(await k.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "第二轮继续" },
    }));
    expect(resumed.reportingGuidance).toBeDefined();
    const second = resumed.reportingGuidance!;
    expect(second.scenario).toBe("existing-run");
    expect(second.writeCount).toBe(1);
    expect(second.reportPhases).toHaveLength(1);
    expect(second.appendPolicy.join("\n")).toContain("直接改写");
    expect(second.appendPolicy.join("\n")).toContain("追加");
    expect(second.hint).toContain("只写一次");
  });
});

describe("管理台 Run 文档安全读取模块（desktop/lib/run-documents.cjs）", () => {
  it("只保存完整文本，保留 BOM 和换行，拒绝外部改动、越界、二进制和截断版本", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-editor-"));
    tempDirs.push(root);
    const relativePath = "代码 #1.ts";
    const file = path.join(root, relativePath);
    await fs.writeFile(file, "\uFEFF// 测试\r\nconst a = 1;\r\n");
    const original = await readTopicFile(root, relativePath);
    expect(original).toMatchObject({ content: "// 测试\nconst a = 1;\n", eol: "CRLF", bom: true });
    const input = { relativePath, content: "const b = 2;\n", expectedHash: original.hash };
    const saved = await saveTopicFile(root, input);
    expect(await fs.readFile(file, "utf8")).toBe("\uFEFFconst b = 2;\r\n");
    expect((await readTopicFile(root, relativePath)).hash).toBe(saved.hash);
    await expect(saveTopicFile(root, input)).rejects.toThrow(/修改/);
    await fs.writeFile(file, "外部改动");
    await expect(saveTopicFile(root, { ...input, expectedHash: saved.hash })).rejects.toThrow(/修改/);
    expect(await fs.readFile(file, "utf8")).toBe("外部改动");
    await expect(saveTopicFile(root, { ...input, relativePath: "../outside.txt" })).rejects.toThrow(/边界/);
    await fs.writeFile(file, Buffer.from([0xff, 0x01, 0x22]));
    expect((await readTopicFile(root, relativePath)).kind).toBe("binary");
    const forced = await readTopicFile(root, relativePath, { forceText: true });
    expect(forced.kind).toBe("code");
    expect(forced.hash).toBeUndefined();
    await expect(saveTopicFile(root, input)).rejects.toThrow();
    await fs.writeFile(file, "x".repeat(600000));
    expect((await readTopicFile(root, relativePath)).hash).toBeUndefined();
    expect((await readTopicFile(root, relativePath, { full: true })).hash).toBeTruthy();
    expect(await fs.readdir(root)).toEqual([relativePath]);
  });

  it("课题文件逐层列举隐藏项和深层路径，保留真实文件名，拒绝越界链接", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-topic-files-"));
    tempDirs.push(base);
    const root = path.join(base, "topic");
    const deep = "runs/tmp/node_modules/四/五/六";
    await fs.mkdir(path.join(root, deep), { recursive: true });
    await fs.mkdir(path.join(root, ".git"));
    await fs.writeFile(path.join(root, ".hidden"), "hello");
    await fs.writeFile(path.join(root, deep, "数据 #1.csv"), "a,b\n1,2");
    await fs.writeFile(path.join(root, "raw.bin"), Buffer.from([0, 1, 2]));
    await fs.writeFile(path.join(root, "report.docx"), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    await fs.writeFile(path.join(root, "legacy.doc"), Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    await fs.writeFile(path.join(root, "big.txt"), "x".repeat(600000));
    const names = (await listTopicFiles(root, ".")).map(e => e.name);
    expect(names.sort()).toEqual([".git", ".hidden", "big.txt", "legacy.doc", "raw.bin", "report.docx", "runs"]);
    expect((await listTopicFiles(root, deep))[0]?.name).toBe("数据 #1.csv");
    expect(await readTopicFile(root, deep + "/数据 #1.csv")).toMatchObject({ kind: "code", content: "a,b\n1,2" });
    expect(await readTopicFile(root, "raw.bin")).toMatchObject({ kind: "binary" });
    expect(await readTopicFile(root, "report.docx")).toMatchObject({ kind: "docx", relativePath: "report.docx" });
    expect(await readTopicFile(root, "legacy.doc")).toMatchObject({ kind: "binary", reason: expect.stringContaining(".doc") });
    expect(await readTopicFile(root, "big.txt")).toMatchObject({ truncated: true });
    await expect(listTopicFiles(root, "..")).rejects.toThrow(/边界/);
    await expect(readTopicFile(root, path.join(root, ".hidden"))).rejects.toThrow(/相对路径/);
    const outside = path.join(base, "other");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "outside.txt"), "other topic");
    await fs.symlink(outside, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    await expect(listTopicFiles(root, "linked")).rejects.toThrow(/符号链接/);
    await expect(readTopicFile(root, "linked/outside.txt")).rejects.toThrow(/符号链接/);
  });

  it("支持读取 README、自动发现专题与历史主报告、目录解析、代码/图片/缺失降级，并拦截路径逃逸", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-run-docs-"));
    tempDirs.push(base);
    const runDir = path.join(base, "run-demo");
    const outsideFile = path.join(base, "secret.txt");
    await fs.mkdir(path.join(runDir, "docs"), { recursive: true });
    await fs.mkdir(path.join(runDir, "evidence"), { recursive: true });
    await fs.writeFile(outsideFile, "TOP_SECRET", "utf8");
    await fs.writeFile(
      path.join(runDir, "README.md"),
      [
        "# 演示任务报告",
        "",
        "## 报告索引",
        "",
        "| 报告 | 路径 |",
        "|---|---|",
        "| 规划 | [docs/plan.md](docs/plan.md) |",
      ].join("\n"),
      "utf8",
    );
    await fs.writeFile(path.join(runDir, "docs/plan.md"), "# 完整规划报告\n\n正文内容。\n", "utf8");
    await fs.writeFile(path.join(runDir, "docs/report.md"), "# 历史主报告\n\n旧期叙述。\n", "utf8");
    await fs.writeFile(path.join(runDir, "docs/README.md"), "# Run 文档\n\n索引说明。\n", "utf8");
    await fs.writeFile(path.join(runDir, "contract.json"), '{"objective":"demo"}', "utf8");
    await fs.writeFile(path.join(runDir, "evidence/shot.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    await fs.writeFile(path.join(runDir, "evidence/raw.bin"), Buffer.from([0, 1, 2, 3]));

    // 1. 根 README 读取与报告发现（历史主报告排最前）
    const rootDoc = await readRunDocument(runDir);
    expect(rootDoc.kind).toBe("markdown");
    expect(rootDoc.title).toBe("演示任务报告");
    expect(rootDoc.isPending).toBe(false);
    const reports = rootDoc.discoveredReports as Array<{ relativePath: string; title: string; isLegacyMainReport: boolean }>;
    expect(reports.length).toBe(2);
    expect(reports[0]).toEqual({
      relativePath: "docs/report.md",
      title: "历史主报告",
      isLegacyMainReport: true,
    });
    expect(reports[1]).toEqual({
      relativePath: "docs/plan.md",
      title: "完整规划报告",
      isLegacyMainReport: false,
    });

    // 快速读取不附带其他报告或 PDF 字节。独立报告列表支持中文和大小写混合的扩展名。
    await fs.writeFile(path.join(runDir, "docs/图 表.PDF"), "%PDF-1.4");
    const pdf = await readRunDocument(runDir, "docs/图 表.PDF", false);
    expect(pdf).toMatchObject({ kind: "pdf", relativePath: "docs/图 表.PDF", discoveredReports: [] });
    expect(pdf).not.toHaveProperty("content");
    expect(pdf).not.toHaveProperty("dataUrl");
    await fs.writeFile(path.join(runDir, "other.md"), "根目录的其他文件");
    await fs.writeFile(path.join(runDir, "evidence/log.md"), "证据");
    await fs.appendFile(path.join(runDir, "README.md"), "\n[记录](evidence/log.md)\n");
    await fs.mkdir(path.join(runDir, "docs/专题"));
    await fs.writeFile(path.join(runDir, "docs/专题/说明.markdown"), "嵌套报告");
    await fs.writeFile(path.join(runDir, "docs/internal.json"), "{}");
    const rootFiles = (await listRunFiles(runDir)).map(item => item.relativePath);
    expect(rootFiles[0]).toBe("README.md");
    expect(rootFiles).toEqual(expect.arrayContaining(["docs", "other.md", "evidence"]));
    expect(rootFiles).not.toContain("docs/internal.json");
    expect((await listRunFiles(runDir, "docs")).map(item => item.relativePath).sort())
      .toEqual(["docs/README.md", "docs/internal.json", "docs/plan.md", "docs/report.md", "docs/专题", "docs/图 表.PDF"]);
    expect(await listRunFiles(runDir, "docs/专题")).toEqual([
      { relativePath: "docs/专题/说明.markdown", title: "说明.markdown", directory: false },
    ]);
    const deep = "artifacts/一/二/三/四/五";
    await fs.mkdir(path.join(runDir, deep), { recursive: true });
    await fs.writeFile(path.join(runDir, deep, "数据 #1.csv"), "a,b");
    expect(await listRunFiles(runDir, deep)).toMatchObject([{ relativePath: deep + "/数据 #1.csv" }]);
    expect(await readRunDocument(runDir, deep + "/数据 #1.csv", false)).toMatchObject({ content: "a,b" });
    expect((await listRunFiles(runDir, "", true)).map(item => item.relativePath))
      .toEqual(expect.arrayContaining([deep + "/数据 #1.csv", "docs/internal.json", "other.md"]));
    await expect(listRunFiles(runDir, "../outside")).rejects.toThrow(/Run/);
    expect((await readRunDocument(runDir, "README.md", false)).discoveredReports).toEqual([]);

    // 2. 点击有 README 的目录自动解析为 <dir>/README.md
    const docsDirDoc = await readRunDocument(runDir, "docs/");
    expect(docsDirDoc.kind).toBe("markdown");
    expect(docsDirDoc.relativePath).toBe("docs/README.md");
    expect(docsDirDoc.resolvedFromDirectory).toBe("docs");

    // 3. 点击无 README 的目录降级为 directory-listing
    const evidenceListing = await readRunDocument(runDir, "evidence");
    expect(evidenceListing.kind).toBe("directory-listing");
    const entryNames = (evidenceListing.entries as Array<{ name: string }>).map(item => item.name);
    expect(entryNames).toEqual(["log.md", "raw.bin", "shot.png"]);

    // 4. JSON 代码预览（单行自动美化）、图片预览、二进制降级、缺失文件优雅返回
    const jsonDoc = await readRunDocument(runDir, "contract.json");
    expect(jsonDoc.kind).toBe("code");
    expect(jsonDoc.language).toBe("json");
    expect(String(jsonDoc.content)).toContain('\n  "objective": "demo"\n');

    const imgDoc = await readRunDocument(runDir, "evidence/shot.png");
    expect(imgDoc.kind).toBe("image");
    expect(String(imgDoc.dataUrl)).toMatch(/^data:image\/png;base64,/);

    const binDoc = await readRunDocument(runDir, "evidence/raw.bin");
    expect(binDoc.kind).toBe("binary");

    const missingDoc = await readRunDocument(runDir, "docs/not-found.md");
    expect(missingDoc.kind).toBe("missing");
    expect(missingDoc.exists).toBe(false);

    // 5. 安全边界：阻止目录穿越与绝对路径
    await expect(resolveRunFilePath(runDir, "../secret.txt")).rejects.toThrow(/边界/);
    await expect(resolveRunFilePath(runDir, "docs/../../secret.txt")).rejects.toThrow(/边界/);
    await expect(resolveRunFilePath(runDir, outsideFile)).rejects.toThrow(/相对路径/);
    await expect(resolveRunFilePath(runDir, "/etc/passwd")).rejects.toThrow(/相对路径/);
  });
});
