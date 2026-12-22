import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const trace = { traceId: "progress-collaboration", step() {} };

function agent(k: TestKernel, id: string) {
  return { id, kind: "external-agent" as const };
}

async function setup(workspaceMode = "none") {
  const k = await startTestKernel();
  kernel = k;
  const topic = (await k.service.createTopic(agent(k, "agent-a"), {
    title: "多 Agent 协作测试",
    goal: "验证追加式进展与 claims",
    workspaceRoot: k.workspaceA,
    preferences: {},
    idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
  }, trace)).topic;
  const created = structuredContent<{ run: { id: string } }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId: topic.id,
      runType: "change",
      title: "协作",
      goal: "验证追加与 claims",
      workspaceMode,
      idempotencyKey: `run-${Date.now()}-${Math.random()}`,
      acceptance: ["协作可验证"],
    },
  }));
  return { k, runId: created.run.id };
}

function base(runId: string, overrides: Record<string, unknown> = {}) {
  return {
    runId,
    status: "active" as const,
    summary: "进展",
    completed: [],
    inProgress: [],
    nextSteps: [],
      decisions: [],
    evidence: [],
    artifacts: [],
    ...overrides,
  };
}

describe("多 Agent 进展协作", () => {
  it.each(["none", "direct"])("MCP 分项回执保留成功进展并报告验证跳过或失败 %s", async mode => {
    const { k, runId } = await setup(mode);
    const update = async () => structuredContent<{ receipt: { progress: { version: number }; verification: { status: string }; mirror: { status: string } } }>(
      await k.client.invoke({ name: "research_update_run_progress",
        arguments: { runId, mode: "append", summary: "验证声明", verification: { command: "git status" } } }));
    const first = await update();
    expect(first.receipt.progress).toMatchObject({ status: "recorded", version: 2 });
    expect(first.receipt.mirror.status).toBe("recorded");
    expect(first.receipt.verification).toMatchObject(mode === "none"
      ? { status: "skipped", reason: "no-workspace" } : { status: "failed", reason: "verification-record-failed" });
    if (mode === "direct") {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: k.workspaceA, windowsHide: true });
      git("init", "-b", "main");
      // 独立临时夹具使用空树作为 HEAD，不写入项目历史。
      const tree = git("write-tree").toString().trim();
      const head = git("-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "commit-tree", tree, "-m", "fixture").toString().trim();
      git("update-ref", "HEAD", head);
      const second = await update();
      expect(second.receipt.verification).toMatchObject({ status: "recorded", id: expect.stringMatching(/^rver_/), treeHash: expect.any(String) });
    }
  });

  it("镜像写入失败仍返回已提交进展及未请求验证的原因", async () => {
    const { k, runId } = await setup();
    const { run } = await k.runService.get(agent(k, "agent-a"), runId, trace);
    const mirror = path.join(run.directoryPath, "progress.json");
    await fs.rename(mirror, mirror + ".backup");
    await fs.mkdir(mirror);
    const result = structuredContent<{ receipt: unknown }>(await k.client.invoke({
      name: "research_update_run_progress", arguments: { runId, mode: "append", summary: "镜像故障" } }));
    expect(result.receipt).toMatchObject({
      progress: { status: "recorded" }, mirror: { status: "failed", reason: "mirror-write-failed" },
      verification: { status: "skipped", reason: "not-requested" },
    });
  });

  it("append 模式追加列表项，不覆盖其它 Agent 的记录", async () => {
    const { k, runId } = await setup();
    const initial = k.runProgressService.get(agent(k, "agent-a"), runId, trace);

    const first = await k.runProgressService.update(agent(k, "agent-a"), base(runId, {
      expectedVersion: initial.version,
      summary: "A 在做接口",
      completed: ["A 完成接口"],
    }), trace);
    const second = await k.runProgressService.update(agent(k, "agent-b"), base(runId, {
      mode: "append",
      summary: "B 在做存储",
      completed: ["B 完成存储"],
    }), trace);

    expect(second.completed).toEqual(["A 完成接口", "B 完成存储"]);
    expect(second.version).toBe(first.version + 1);
    expect(second.summary).toBe("B 在做存储");
  });

  it("replace 模式仍然要求版本匹配", async () => {
    const { k, runId } = await setup();
    const initial = k.runProgressService.get(agent(k, "agent-a"), runId, trace);
    await k.runProgressService.update(agent(k, "agent-a"), base(runId, {
      expectedVersion: initial.version,
      summary: "第一次",
    }), trace);

    await expect(k.runProgressService.update(agent(k, "agent-b"), base(runId, {
      expectedVersion: initial.version,
      summary: "过期版本",
    }), trace)).rejects.toThrow(/version/i);
  });

  it("claims 记录谁在做哪一块，并可释放", async () => {
    const { k, runId } = await setup();
    const initial = k.runProgressService.get(agent(k, "agent-a"), runId, trace);

    await k.runProgressService.update(agent(k, "agent-a"), base(runId, {
      expectedVersion: initial.version,
      summary: "A 认领接口层",
      claims: ["接口层"],
    }), trace);
    await k.runProgressService.update(agent(k, "agent-b"), base(runId, {
      mode: "append",
      summary: "B 认领存储层",
      claims: ["存储层"],
    }), trace);

    const withClaims = k.runProgressService.get(agent(k, "agent-a"), runId, trace);
    expect((withClaims.claims ?? []).map(claim => `${claim.callerId}:${claim.scope}`).sort())
      .toEqual(["agent-a:接口层", "agent-b:存储层"]);

    await k.runProgressService.update(agent(k, "agent-a"), base(runId, {
      mode: "append",
      summary: "A 释放",
      claims: [],
    }), trace);

    const afterRelease = k.runProgressService.get(agent(k, "agent-a"), runId, trace);
    expect((afterRelease.claims ?? []).map(claim => claim.callerId)).toEqual(["agent-b"]);
  });
});
