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

async function setup() {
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
      workspaceMode: "none",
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
