import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";
import { git } from "../src/infrastructure/git.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const noTrace = { traceId: "run-signals", step() {} };

function caller(k: TestKernel) {
  return {
    id: "agent-a",
    kind: "external-agent" as const,
  };
}

async function setup() {
  const k = await startTestKernel();
  kernel = k;
  await fs.mkdir(path.join(k.workspaceA, "src"), { recursive: true });
  await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\ntwo\nthree\n", "utf8");
  await fs.writeFile(path.join(k.workspaceA, "src/b.txt"), "b1\nb2\n", "utf8");
  await git(k.workspaceA, ["init", "-b", "main"]);
  await git(k.workspaceA, ["config", "user.name", "Test"]);
  await git(k.workspaceA, ["config", "user.email", "test@localhost"]);
  await git(k.workspaceA, ["add", "src/a.txt", "src/b.txt"]);
  await git(k.workspaceA, ["commit", "-m", "seed"]);
  const topic = (await k.service.createTopic(caller(k), {
    title: "并发与漂移信号测试",
    goal: "验证 baseDrift、overlappingPaths、activeCallers 与 archiveUrgency",
    workspaceRoot: k.workspaceA,
    preferences: {},
    idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
  }, noTrace)).topic;
  return { k, topic };
}

async function createRun(k: TestKernel, topicId: string, slug: string) {
  return structuredContent<{
    run: { id: string; version: number };
  }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `信号测试 ${slug}`,
      goal: `验证信号 ${slug}`,
      idempotencyKey: `run-${slug}-${Date.now()}-${Math.random()}`,
      acceptance: ["信号可验证"],
    },
  }));
}

/** Run 默认在正式工作区工作；显式准备独享 worktree 时内核才记下基线提交。 */
async function prepareIsolated(k: TestKernel, runId: string) {
  const current = structuredContent<{ run: { version: number } }>(await k.client.invoke({
    name: "research_get_run",
    arguments: { runId },
  }));
  return structuredContent<{
    runVersion: number;
    workspacePath: string;
    candidateStatus: string;
  }>(await k.client.invoke({
    name: "research_prepare_run_workspace",
    arguments: { runId, expectedVersion: current.run.version, mode: "isolated" },
  }));
}

interface Signals {
  baseDrift: { commits: number; drifted: boolean; baseCommit?: string; head?: string };
  overlappingPaths: string[];
  activeCallers: number;
  archiveUrgency: string;
  reasons: string[];
}

async function listSignals(k: TestKernel, topicId: string): Promise<Map<string, Signals>> {
  const listed = structuredContent<{ items: Array<{ run: { id: string }; signals: Signals }> }>(
    await k.client.invoke({ name: "research_list_runs", arguments: { topicId } }),
  );
  return new Map(listed.items.map(item => [item.run.id, item.signals]));
}

describe("并发与漂移信号", { timeout: 60000 }, () => {
  it("主干未前进且只有自己改动时紧迫度为低", async () => {
    const { k, topic } = await setup();
    const created = await createRun(k, topic.id, "fresh");

    const signals = (await listSignals(k, topic.id)).get(created.run.id)!;
    expect(signals.baseDrift.drifted).toBe(false);
    expect(signals.baseDrift.commits).toBe(0);
    expect(signals.overlappingPaths).toEqual([]);
    expect(signals.archiveUrgency).toBe("low");
  });

  it("主干自基线前进时如实报告漂移并提高紧迫度", async () => {
    const { k, topic } = await setup();
    const created = await createRun(k, topic.id, "drift");
    // 漂移以 Run 的基线为准：显式准备独享 worktree 时内核记下当时的 HEAD。
    await prepareIsolated(k, created.run.id);

    await fs.writeFile(path.join(k.workspaceA, "src/b.txt"), "b1\nchanged-on-main\n", "utf8");
    await git(k.workspaceA, ["add", "src/b.txt"]);
    await git(k.workspaceA, ["commit", "-m", "main moves on"]);

    const normal = (await listSignals(k, topic.id)).get(created.run.id)!;
    expect(normal.baseDrift).toMatchObject({ checked: false });
    const { summary: { signals } } = structuredContent<{ summary: { signals: Signals } }>(
      await k.client.invoke({ name: "research_get_run", arguments: { runId: created.run.id, checkDrift: true } }),
    );
    expect(signals.baseDrift).toMatchObject({ checked: true });
    expect(signals.baseDrift.drifted).toBe(true);
    expect(signals.baseDrift.commits).toBeGreaterThanOrEqual(1);
    expect(signals.baseDrift.head).not.toBe(signals.baseDrift.baseCommit);
    expect(signals.archiveUrgency).toBe("medium");
    expect(signals.reasons.some(reason => reason.includes("前进"))).toBe(true);
  });

  it("与其它未归档 Run 改动同一路径时报告重叠并升为高", async () => {
    const { k, topic } = await setup();
    const first = await createRun(k, topic.id, "first");
    const second = await createRun(k, topic.id, "second");
    // 改动路径以已登记 patch 为准：两个 Run 各自显式准备候选 worktree 并生成 patch。
    const firstWorkspace = await prepareIsolated(k, first.run.id);
    const secondWorkspace = await prepareIsolated(k, second.run.id);

    await fs.writeFile(path.join(firstWorkspace.workspacePath, "src/a.txt"), "one\nfirst\nthree\n", "utf8");
    await fs.writeFile(path.join(secondWorkspace.workspacePath, "src/a.txt"), "one\nsecond\nthree\n", "utf8");

    for (const [created, version] of [
      [first.run, firstWorkspace.runVersion],
      [second.run, secondWorkspace.runVersion],
    ] as const) {
      const patched = await k.client.invoke({
        name: "research_create_patch",
        arguments: {
          runId: created.id,
          expectedVersion: version,
          title: "候选改动",
          source: "candidate",
          validateAfterCreate: false,
        },
      });
      expect(patched.isError).not.toBe(true);
    }

    const signals = (await listSignals(k, topic.id)).get(first.run.id)!;
    expect(signals.overlappingPaths).toContain("src/a.txt");
    expect(signals.archiveUrgency).toBe("high");
  });
});
