import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git, headCommit } from "../src/infrastructure/git.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

interface ArchiveResult {
  archivePath: string;
  warnings: string[];
}

async function setup() {
  const k = await startTestKernel();
  kernel = k;
  await fs.writeFile(path.join(k.workspaceA, "seed.txt"), "seed\n");
  await git(k.workspaceA, ["init", "-b", "main"]);
  await git(k.workspaceA, ["config", "user.name", "Test"]);
  await git(k.workspaceA, ["config", "user.email", "test@localhost"]);
  await git(k.workspaceA, ["add", "seed.txt"]);
  await git(k.workspaceA, ["commit", "-m", "seed"]);
  const topic = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "归档不提交测试",
      goal: "验证归档与提交解绑：归档不产生任何提交",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `no-commit-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
  return { k, topic };
}

async function createRun(k: TestKernel, topicId: string, title: string) {
  return structuredContent<{ run: { id: string; version: number } }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title,
      goal: "验证归档不提交",
      workspaceMode: "none",
      idempotencyKey: `no-commit-run-${Date.now()}-${Math.random()}`,
    },
  }));
}

async function archive(k: TestKernel, runId: string, extra: Record<string, unknown> = {}) {
  return structuredContent<ArchiveResult>(await k.client.invoke({
    name: "research_archive_run",
    arguments: { runId, category: "adopted", summary: "归档不提交测试", ...extra },
  }));
}

describe("归档与提交解绑", { timeout: 60000 }, () => {
  it("归档不产生任何提交", async () => {
    const { k, topic } = await setup();
    const run = await createRun(k, topic.id, "归档不提交");
    const before = await headCommit(k.workspaceA);

    const archived = await archive(k, run.run.id);

    expect(await headCommit(k.workspaceA)).toBe(before);
    // 归档返回体不再带提交收据：既不假装提交过，也不报告被跳过。
    expect(archived).not.toHaveProperty("commit");
    expect(archived).not.toHaveProperty("delivery");
    await expect(fs.stat(path.join(archived.archivePath, "manifest.json"))).resolves.toBeTruthy();
  });

  it("传入提交说明也不会触发提交", async () => {
    const { k, topic } = await setup();
    const run = await createRun(k, topic.id, "提交说明被忽略");
    const before = await headCommit(k.workspaceA);

    const archived = await archive(k, run.run.id, { commitMessage: "不应出现" });

    expect(await headCommit(k.workspaceA)).toBe(before);
    expect(archived).not.toHaveProperty("commit");
  });

  it("提交钩子失败不影响归档", async () => {
    const { k, topic } = await setup();
    const run = await createRun(k, topic.id, "钩子失败仍归档");
    await fs.writeFile(path.join(k.workspaceA, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const before = await headCommit(k.workspaceA);

    const archived = await archive(k, run.run.id);

    expect(await headCommit(k.workspaceA)).toBe(before);
    expect(archived.warnings.join("\n")).not.toContain("归档后自动提交未完成");
    await expect(fs.stat(path.join(archived.archivePath, "manifest.json"))).resolves.toBeTruthy();
    // 内核自己创建的临时目录不留在归档目录里。
    await expect(fs.stat(path.join(archived.archivePath, "tmp"))).rejects.toThrow();
  });

});
