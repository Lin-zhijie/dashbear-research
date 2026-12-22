import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { archiveOutputSchema } from "../src/tools/archive-tools.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const noTrace = { traceId: "archive-unblocked", step() {} };

function caller(k: TestKernel) {
  return {
    id: "agent-a",
    kind: "external-agent" as const,
  };
}

async function createTopic(k: TestKernel): Promise<string> {
  const topic = (await k.service.createTopic(caller(k), {
    title: "归档畅通测试",
    goal: "验证归档不设前置门禁",
    workspaceRoot: k.workspaceA,
    preferences: {},
    idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
  }, noTrace)).topic;
  return topic.id;
}

async function createRun(k: TestKernel, topicId: string, title: string) {
  return structuredContent<{ run: { id: string; version: number; directoryPath: string } }>(
    await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId,
        runType: "change",
        title,
        goal: "验证归档不因 README、版本或目标冲突而拒绝",
        workspaceMode: "none",
        idempotencyKey: `run-${Date.now()}-${Math.random()}`,
      },
    }),
  );
}

describe("归档链接影响", () => {
  it("预演和实迁使用顺延后的同一目标，保留根、兄弟和自身文档字节及链接后缀", async () => {
    const k = kernel = await startTestKernel();
    const topicId = await createTopic(k);
    const { run } = await createRun(k, topicId, "迁移目标");
    const { run: other } = await createRun(k, topicId, "并行实验");
    const slug = path.basename(run.directoryPath);
    const before = "runs/change/" + slug;
    const after = "runs/archive/adopted/" + slug + "-2";
    const sibling = "runs/change/" + path.basename(other.directoryPath);
    const put = async (file: string, contents: string) => {
      const absolute = path.join(k.workspaceA, file);
      await fs.mkdir(path.dirname(absolute), { recursive: true });
      await fs.writeFile(absolute, contents);
    };
    await fs.mkdir(path.join(k.workspaceA, "runs/archive/adopted", slug), { recursive: true });
    await put(before + "/evidence/a b.png", "image");
    await put(before + "/tmp/debug.md", "[临时](../../../../README.md)");
    await put(sibling + "/tmp/log.md", "[不扫描](../../" + slug + "/README.md)");
    // 原链接在新目录恰好命中同名文件时仍然改变了引用对象。
    await put("notes.md", "正式依据");
    await put("runs/notes.md", "另一份材料");
    const home = "# 课题\r\n\r\n[结果](" + before + "/README.md#结论)  \r\n"
      + "[不存在](" + before + "/missing.md) [临时](" + before + "/tmp/debug.md)\r\n"
      + "[绝对](/" + before + "/README.md) [外部](https://example.org/doc)\r\n"
      + "```md\r\n[示例](" + before + "/README.md)\r\n```\r\n";
    const incoming = "../../" + slug + "/evidence/a%20b.png?v=2#img";
    const peer = "记录\n![图](" + incoming + ")\n";
    const moved = "## 依据\n[原资料](../../../../notes.md#原文)\n"
      + "[同目录](../README.md) [同页](#依据)\n[旧断链](../../../../missing.md)\n";
    await put("README.md", home);
    await put(sibling + "/docs/ref.MD", peer);
    await put(before + "/docs/source.markdown", moved);
    const archive = async (dryRun: boolean) => archiveOutputSchema.parse(structuredContent(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: run.id, category: "adopted", dryRun },
    })));
    const preview = await archive(true);
    expect(preview.archivePath).toBe(path.join(k.workspaceA, after));
    expect(preview.linkImpact).toEqual({
      incoming: [
        { source: "README.md", sourceAfter: "README.md", line: 3,
          originalTarget: before + "/README.md#结论", suggestedTarget: after + "/README.md#结论" },
        { source: sibling + "/docs/ref.MD", sourceAfter: sibling + "/docs/ref.MD", line: 2,
          originalTarget: incoming, suggestedTarget: "../../../archive/adopted/" + slug + "-2/evidence/a%20b.png?v=2#img" },
      ],
      outgoing: [
        { source: before + "/docs/source.markdown", sourceAfter: after + "/docs/source.markdown", line: 2,
          originalTarget: "../../../../notes.md#原文", suggestedTarget: "../../../../../notes.md#原文" },
      ],
    });
    expect(await fs.readFile(path.join(run.directoryPath, "docs/source.markdown"), "utf8")).toBe(moved);
    await expect(fs.stat(preview.archivePath!)).rejects.toMatchObject({ code: "ENOENT" });
    const actual = await archive(false);
    expect(actual.linkImpact).toEqual(preview.linkImpact);
    const manifest = JSON.parse(await fs.readFile(path.join(actual.archivePath!, "manifest.json"), "utf8"));
    expect(manifest.linkImpact).toEqual(actual.linkImpact);
    expect(await fs.readFile(path.join(k.workspaceA, "README.md"), "utf8")).toBe(home);
    expect(await fs.readFile(path.join(other.directoryPath, "docs/ref.MD"), "utf8")).toBe(peer);
    expect(await fs.readFile(path.join(actual.archivePath!, "docs/source.markdown"), "utf8")).toBe(moved);
    expect((await archive(false)).linkImpact).toBeUndefined();
  });

  it("只含稳定内部链接、旧断链及归档兄弟的引用时省略清单", async () => {
    const k = kernel = await startTestKernel();
    const topic = await createTopic(k);
    const { run } = await createRun(k, topic, "内部引用");
    const { run: old } = await createRun(k, topic, "历史引用");
    const archived = structuredContent<{ archivePath: string }>(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: old.id, category: "daily" },
    }));
    const target = "runs/change/" + path.basename(run.directoryPath);
    await fs.writeFile(path.join(archived.archivePath, "README.md"), "[旧](../../../../" + target + "/README.md)");
    await fs.writeFile(path.join(k.workspaceA, "README.md"), "`[例](" + target + "/README.md)`");
    await fs.writeFile(path.join(run.directoryPath, "README.md"), "一个独立结果[说明](contract.json)和[无关断链](../../../missing.md)。");
    for (const dryRun of [true, false]) {
      const result = structuredContent<{ archivePath: string }>(await k.client.invoke({
        name: "research_archive_run", arguments: { runId: run.id, category: "adopted", dryRun },
      }));
      expect(result).not.toHaveProperty("linkImpact");
      if (!dryRun) expect(JSON.parse(await fs.readFile(path.join(result.archivePath, "manifest.json"), "utf8")))
        .not.toHaveProperty("linkImpact");
    }
  });

  it("自动归档把首页入向与跨目录出向记录到清单，保持用户原文和目录尾斜线", async () => {
    const k = kernel = await startTestKernel();
    const topicId = await createTopic(k);
    const { run } = await createRun(k, topicId, "自动归档影响");
    const slug = path.basename(run.directoryPath);
    const home = "[目录](runs/change/" + slug + "/)";
    await fs.writeFile(path.join(k.workspaceA, "README.md"), home);
    await fs.writeFile(path.join(run.directoryPath, "README.md"), "[课题首页](../../../README.md)\n");
    const sweep = await k.autoArchiveService.sweep({ topicIds: [topicId], now: new Date("2099-01-01") });
    const archived = sweep.archived.find(row => row.runId === run.id)!;
    expect(archived.linkImpact).toMatchObject({
      incoming: [{ suggestedTarget: "runs/archive/adopted/" + slug + "/" }],
      outgoing: [{ suggestedTarget: "../../../../README.md" }],
    });
    const manifest = JSON.parse(await fs.readFile(path.join(archived.archivePath!, "manifest.json"), "utf8"));
    expect(manifest.linkImpact).toEqual(archived.linkImpact);
    expect(await fs.readFile(path.join(k.workspaceA, "README.md"), "utf8")).toBe(home);
  });

  it("课题首页和兄弟目录读取异常时保留已知影响，仍归档并明示未核查范围", async () => {
    const k = kernel = await startTestKernel();
    const topic = await createTopic(k);
    const { run } = await createRun(k, topic, "异常首页");
    const { run: peer } = await createRun(k, topic, "无法读取");
    await fs.rename(peer.directoryPath, peer.directoryPath + "-backup");
    await fs.writeFile(peer.directoryPath, "目录被普通文件替代");
    await fs.writeFile(path.join(run.directoryPath, "README.md"), "[参考](../../../source.md)");
    await fs.writeFile(path.join(k.workspaceA, "source.md"), "有效材料");
    await fs.mkdir(path.join(k.workspaceA, "README.md"));
    const result = structuredContent<{ archivePath: string }>(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: run.id, category: "daily" },
    }));
    expect(result).toMatchObject({ linkImpact: {
      unchecked: ["README.md", "runs/change/" + path.basename(peer.directoryPath)],
      outgoing: [{ originalTarget: "../../../source.md", suggestedTarget: "../../../../source.md" }],
    } });
    await expect(fs.stat(path.join(result.archivePath, "manifest.json"))).resolves.toBeTruthy();
  });
});

describe("归档不设前置门禁", () => {
  it("进展、预演和实际归档共享报告演化事实，lessons 提醒不覆盖用户正文", async () => {
    const k = kernel = await startTestKernel();
    const run = (await createRun(k, await createTopic(k), "外推检验")).run;
    const report = path.join(run.directoryPath, "README.md");
    const draft = "# 初步计划\n\n拟比较联合留出样本，核查规则变化是否影响结果，计划下一阶段记录证据。";
    await fs.writeFile(report, draft);
    const update = () => k.client.invoke({ name: "research_update_run_progress",
      arguments: { runId: run.id, mode: "append", summary: "观察当前报告" } });
    await update();
    await fs.mkdir(path.join(run.directoryPath, "evidence"), { recursive: true });
    await fs.writeFile(path.join(run.directoryPath, "evidence/test.txt"), "observed");
    const result = structuredContent<{ reportingGuidance: { hint: string } }>(await update());
    expect(result.reportingGuidance.hint).toContain("首次观察一致");
    expect(result.reportingGuidance).toMatchObject({ facts: { evolution: "unchanged" } });
    for (const dryRun of [true, false]) {
      const archived = structuredContent<{ archivePath: string; reportingGuidance: { hint: string }; readmePending: unknown[] }>(
        await k.client.invoke({ name: "research_archive_run", arguments: { runId: run.id, category: "lessons", dryRun } }));
      expect(archived.reportingGuidance.hint).toContain("否定或未采纳依据");
      expect(archived.reportingGuidance.hint).toContain("首次观察一致");
      expect(archived.readmePending).toHaveLength(1);
      expect(await fs.readFile(dryRun ? report : path.join(archived.archivePath, "README.md"), "utf8")).toBe(draft);
    }
  });

  it("自动归档保留报告缺口，更新有效大纲与证据入口后提醒消退", async () => {
    const k = kernel = await startTestKernel();
    const topicId = await createTopic(k);
    for (const finished of [false, true]) {
      const { run } = await createRun(k, topicId, finished ? "已有结果" : "仅开局");
      const report = path.join(run.directoryPath, "README.md");
      const start = "# 调研\n\n计划对照重复运行结果和基线，关注是否能够在真实样本中复现。";
      await fs.writeFile(report, start);
      await k.client.invoke({ name: "research_get_run", arguments: { runId: run.id } });
      await fs.mkdir(path.join(run.directoryPath, "artifacts/deep"), { recursive: true });
      await fs.writeFile(path.join(run.directoryPath, "artifacts/deep/result.md"), "结果");
      if (finished) await fs.writeFile(report, start + "\n## 结论\n样本不足，见[实测结果](artifacts/deep/result.md)。");
      const sweep = await k.autoArchiveService.sweep({ topicIds: [topicId], now: new Date("2099-01-01") });
      const moved = sweep.archived.find(row => row.runId === run.id)!;
      expect(moved).toBeDefined();
      expect(Boolean(moved.reportingGuidance)).toBe(!finished);
      const manifest = JSON.parse(await fs.readFile(path.join(moved.archivePath!, "manifest.json"), "utf8"));
      expect(manifest.reportingGuidance).toEqual(moved.reportingGuidance);
    }
  });

  it("README 不完整与过期版本号都不阻塞归档，缺失事实如实记录", async () => {
    kernel = await startTestKernel();
    const topicId = await createTopic(kernel);
    const created = await createRun(kernel, topicId, "归档畅通");

    const archived = structuredContent<{
      archivePath: string;
      warnings: string[];
      readmePending?: unknown[];
      ignoredExpectedVersion?: { expectedVersion: number; currentVersion: number };
    }>(await kernel.client.invoke({
      name: "research_archive_run",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.run.version + 99,
        category: "daily",
        summary: "带缺失归档",
      },
    }));

    expect(archived.archivePath).toContain(path.join("runs", "archive", "daily"));
    expect(archived.warnings.join("\n")).toContain("README");
    expect(archived.warnings.join("\n")).toContain("expectedVersion");
    expect(archived.readmePending?.length ?? 0).toBeGreaterThan(0);
    expect(archived.ignoredExpectedVersion?.expectedVersion).toBe(created.run.version + 99);
    await expect(fs.stat(path.join(archived.archivePath, "manifest.json"))).resolves.toBeTruthy();
  });

  it("已归档 Run 再次归档是幂等事实，不重复移动目录", async () => {
    kernel = await startTestKernel();
    const topicId = await createTopic(kernel);
    const created = await createRun(kernel, topicId, "重复归档");

    const first = structuredContent<{ archivePath: string }>(await kernel.client.invoke({
      name: "research_archive_run",
      arguments: { runId: created.run.id, category: "daily", summary: "首次归档" },
    }));
    const again = structuredContent<{ archivePath: string; alreadyArchived?: boolean; warnings: string[] }>(
      await kernel.client.invoke({
        name: "research_archive_run",
        arguments: { runId: created.run.id, category: "daily", summary: "再次归档" },
      }),
    );

    expect(again.alreadyArchived).toBe(true);
    expect(again.archivePath).toBe(first.archivePath);
    expect(again.warnings.join("\n")).toContain("已经归档");
  });

  it("归档目标已存在时顺延编号而不是拒绝", async () => {
    kernel = await startTestKernel();
    const topicId = await createTopic(kernel);
    const created = await createRun(kernel, topicId, "目标冲突");

    const occupied = path.join(
      kernel.workspaceA,
      "runs",
      "archive",
      "daily",
      path.basename(created.run.directoryPath),
    );
    await fs.mkdir(occupied, { recursive: true });

    const archived = structuredContent<{ archivePath: string; warnings: string[]; renamedFrom?: string }>(
      await kernel.client.invoke({
        name: "research_archive_run",
        arguments: { runId: created.run.id, category: "daily", summary: "目标冲突归档" },
      }),
    );

    expect(path.basename(archived.archivePath)).toBe(`${path.basename(created.run.directoryPath)}-2`);
    expect(archived.warnings.join("\n")).toContain("顺延");
    expect(archived.renamedFrom).toBe(occupied);
  });

  it.each([false, true])("归档和恢复只更新明确标记的索引，保留同名标题下的正文和换行，受管=%s", async managed => {
    const k = kernel = await startTestKernel();
    const { run } = await createRun(k, await createTopic(k), "作者写的一级资产");
    const intro = "# 复核\r\n\r\n## 一级资产\r\n\r\n需要保留这条[历史链接](missing.txt)和说明。\r\n";
    const tail = "\r\n## 限制\r\n保留这段话及末尾空格  ";
    const table = managed ? "<!-- dashbear-run-index:start -->\r\n| 资产 | 用途 |\r\n|---|---|\r\n<!-- dashbear-run-index:end -->" : "";
    await fs.writeFile(path.join(run.directoryPath, "README.md"), intro + table + tail);
    const archived = structuredContent<{ archivePath: string }>(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: run.id, category: "lessons" },
    }));
    const after = await fs.readFile(path.join(archived.archivePath, "README.md"), "utf8");
    if (managed) expect(after).toContain("(manifest.json)");
    else expect(after).toBe(intro + tail);
    const restored = structuredContent<{ run: { directoryPath: string } }>(await k.client.invoke({
      name: "research_resume_run", arguments: { runId: run.id },
    }));
    const text = await fs.readFile(path.join(restored.run.directoryPath, "README.md"), "utf8");
    expect(text.startsWith(intro)).toBe(true);
    expect(text.endsWith(tail)).toBe(true);
    if (managed) expect(text).toContain("(manifest-history/)");
    else expect(text).toBe(intro + tail);
  });

  it("归档自由叙事 Run README 时不注入 ## 一级资产", async () => {
    kernel = await startTestKernel();
    const topicId = await createTopic(kernel);
    const created = await createRun(kernel, topicId, "自由叙事归档");

    const narrative = [
      "# 自由叙事归档",
      "",
      "本次任务直接以自由叙事说明问题背景、采用方案与验证结果，没有手工维护一级资产表。",
      "",
      "## 验证结果",
      "",
      "已完成关键路径核对，相关文件直接通过右侧实时文件树浏览。",
      "",
    ].join("\n");
    await fs.writeFile(path.join(created.run.directoryPath, "README.md"), narrative, "utf8");

    const archived = structuredContent<{ archivePath: string; readmePending?: unknown[] }>(
      await kernel.client.invoke({
        name: "research_archive_run",
        arguments: { runId: created.run.id, category: "adopted", summary: "自由叙事归档完成" },
      }),
    );

    expect(archived.readmePending).toBeUndefined();
    const finalReadme = await fs.readFile(path.join(archived.archivePath, "README.md"), "utf8");
    expect(finalReadme).toBe(narrative);
    expect(finalReadme).not.toContain("## 一级资产");
  });
});
