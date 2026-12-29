import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunRepository } from "../src/storage/run-repository.js";
import { connectTestClient, structuredContent, startTestKernel, TOKEN_UI, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

interface ReadmeInfo {
  path: string;
  scope: string;
  assets: Array<{ name: string; linkPaths: string[] }>;
}

interface RunView {
  id: string;
  version: number;
  directoryPath: string;
  relativeDirectory: string;
  assigneeId?: string;
}

interface CreateOutput {
  run: RunView;
  readmes: ReadmeInfo[];
  warnings: string[];
  reuseCandidates: Array<{
    runId: string;
    reason: string;
    resume: { tool: string; arguments: { runId: string } };
  }>;
  backlog: { total: number };
}

interface ResumeOutput {
  run: RunView;
  progress: { completed: string[]; decisions: string[]; inProgress: string[] };
  claimed: boolean;
  allowedActions: string[];
}

async function completeReadmes(readmes: ReadmeInfo[]): Promise<void> {
  for (const readme of readmes) {
    const rows = readme.assets.length === 0
      ? "当前无一级资产。"
      : [
          "| 资产 | 用途 |",
          "|---|---|",
          ...readme.assets.map(asset =>
            `| [${asset.name}](${encodeURI(asset.linkPaths[0]!)}) | 已根据实际内容登记。 |`,
          ),
        ].join("\n");
    const content = readme.scope === "run"
      ? [
          "# 复用测试 Run",
          "",
          "## 目标",
          "",
          "验证 Run 复用与原地接续。",
          "",
          "## 范围",
          "",
          "仅用于自动化测试。",
          "",
          "## 结果",
          "",
          "复用、拉起与归档回退均已经通过自动化验证。",
          "",
          "## 一级资产",
          "",
          rows,
          "",
        ].join("\n")
      : [
          `# ${readme.scope}`,
          "",
          "## 内容",
          "",
          "本目录内容已经根据实际资产补充说明。",
          "",
          "## 一级资产",
          "",
          rows,
          "",
        ].join("\n");
    await fs.writeFile(readme.path, content, "utf8");
  }
}

async function createTopic(k: TestKernel) {
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "Run 复用测试",
      goal: "验证减少新建、复用旧 Run 与原地接续",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `reuse-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

async function createRun(k: TestKernel, topicId: string, slug: string, goal = `验证 Run 复用与原地接续 ${slug}`): Promise<CreateOutput> {
  return structuredContent<CreateOutput>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `复用测试 ${slug}`,
      goal,
      workspaceMode: "none",
      idempotencyKey: `reuse-${slug}`,
      acceptance: ["复用与接续可验证"],
    },
  }));
}

describe("run reuse", { timeout: 60000 }, () => {
  it("create_run 返回可照抄的复用候选，并可直接照抄调用拉起旧 Run", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const first = await createRun(kernel, topic.id, "first");
    expect(first.reuseCandidates).toEqual([]);
    const second = await createRun(kernel, topic.id, "second", "验证 Run 复用与原地接续 first。");
    expect(second.reuseCandidates.map(candidate => candidate.runId)).toContain(first.run.id);
    const candidate = second.reuseCandidates.find(entry => entry.runId === first.run.id)!;
    expect(candidate.resume.tool).toBe("research_resume_run");
    expect(candidate.resume.arguments.runId).toBe(first.run.id);
    expect(second.backlog).toEqual({ total: 2 });
    // 只提醒同目标工作，已创建的事实不会被误报为预检。
    expect(second.warnings.some(warning => warning.includes("相同目标"))).toBe(true);

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: candidate.resume.tool,
      arguments: candidate.resume.arguments,
    }));
    expect(resumed.run.id).toBe(first.run.id);
    expect(resumed.claimed).toBe(true);
    expect(resumed.progress.decisions).toEqual([]);
  });

  it("同父同标签允许正交实验，相同目标和交付键复用同一条", async () => {
    kernel = await startTestKernel();
    const topic = await createTopic(kernel);
    const parent = await createRun(kernel, topic.id, "parent");
    const child = async (name: string, goal: string) => structuredContent<CreateOutput>(await kernel!.client.invoke({
      name: "research_create_run", arguments: {
        topicId: topic.id, title: name, goal, deliveryKey: "shared-experiment", parentRunId: parent.run.id,
        tags: ["共享数据"], runType: "explore", workspaceMode: "none", idempotencyKey: "parallel-" + name,
      },
    }));
    const a = await child("控制组", "测量 128 条规则");
    const b = await child("实验组", "测量 256 条规则");
    expect(b.reuseCandidates).toEqual([]);
    expect(b.warnings).toEqual([]);
    const next = await child("独立复测", "测量 128 条规则");
    expect(next.run.id).toBe(a.run.id);
    expect(next.reuseCandidates).toEqual([]);
  });

  it("resume 接手 Run 并追加 note，不覆盖既有进展", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const created = await createRun(kernel, topic.id, "active-resume");
    await completeReadmes(created.readmes);
    const currentProgress = structuredContent<{ progress: { version: number } }>(await kernel.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: currentProgress.progress.version,
        summary: "第一阶段已完成。",
        completed: ["完成第一阶段"],
        inProgress: [],
        nextSteps: ["补充第二阶段"],
          decisions: ["先完成第一阶段"],
        evidence: [],
        artifacts: [],
      },
    });

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "接着做第二阶段" },
    }));
    expect(resumed.progress.completed).toEqual(["完成第一阶段"]);
    // 修复旧 bug：resume 不再把 note 或 nextSteps[0] 塞进 inProgress
    expect(resumed.progress.inProgress).toEqual([]);
    expect(resumed.progress.decisions.some(decision => decision.includes("接着做第二阶段"))).toBe(true);
    expect(resumed.allowedActions).toContain("research_resume_run");

    const nextProgress = structuredContent<{ progress: { version: number } }>(await kernel.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: nextProgress.progress.version,
        summary: "正在执行第二阶段",
        completed: ["完成第一阶段"],
        inProgress: ["实现核心模块"],
        nextSteps: ["补充第三阶段"],
        decisions: ["先完成第一阶段"],
        evidence: [],
        artifacts: [],
      },
    });
    const resumedWithActiveWork = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "再次接手" },
    }));
    expect(resumedWithActiveWork.progress.inProgress).toEqual(["实现核心模块"]);
  });

  it("新建与接续都会写入内核运行日志", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const created = await createRun(kernel, topic.id, "kernel-log");
      await completeReadmes(created.readmes);
      await kernel.client.invoke({
        name: "research_resume_run",
        arguments: { runId: created.run.id },
      });
      const lines = spy.mock.calls.map(call => call.map(value => String(value)).join(" "));
      expect(lines.some(line => line.includes("run.created"))).toBe(true);
      expect(lines.some(line => line.includes("run.resumed"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
