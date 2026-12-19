import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

describe("归档不设前置门禁", () => {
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
