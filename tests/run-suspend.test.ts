import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallerIdentity, TopicTrace } from "../src/domain/types.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  vi.restoreAllMocks();
});

interface RunView {
  id: string;
  version: number;
  status: string;
  directoryPath: string;
  candidateStatus: string;
  candidatePath?: string;
  suspendedAt?: string;
}

interface ListItem {
  run: RunView;
  queue: string;
  suspended: boolean;
  suspendedAt?: string;
  idleHours: number;
  attentionReasons: string[];
}

interface ListOutput {
  items: ListItem[];
  total: number;
  queueCounts: Record<string, number>;
}

interface GetOutput {
  run: RunView;
  patches: Array<{ id: string; title: string; status: string }>;
  summary: { suspended: boolean; queue: string; idleHours: number };
}

interface ResumeOutput {
  run: RunView;
  resumedFromSuspend: boolean;
  summary: { suspended: boolean; queue: string };
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

function actor(k: TestKernel): CallerIdentity {
  return { id: "agent-a", kind: "external-agent" };
}

const trace: TopicTrace = { traceId: "trc_suspend_test", step: () => undefined };

async function createTopic(k: TestKernel) {
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "挂起测试",
      goal: "验证未落地 Run 的自动挂起与拉起",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `suspend-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

async function createRun(k: TestKernel, topicId: string, slug: string): Promise<{ run: RunView }> {
  return structuredContent<{ run: RunView }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `挂起测试 ${slug}`,
      goal: `验证挂起 ${slug}`,
      workspaceMode: "none",
      idempotencyKey: `suspend-${slug}-${Date.now()}-${Math.random()}`,
      acceptance: ["挂起与拉起可验证"],
    },
  }));
}

function backdate(k: TestKernel, runId: string, hours: number): void {
  const at = new Date(Date.now() - hours * 3_600_000).toISOString();
  k.database.connection
    .prepare("UPDATE runs SET last_activity_at = ? WHERE id = ?")
    .run(at, runId);
}

function registerUnlandedPatch(k: TestKernel, run: RunView): void {
  const now = new Date().toISOString();
  new RunRepository(k.database.connection).insertPatch({
    id: `pat_${randomUUID()}`,
    runId: run.id,
    title: "未落地候选",
    slug: "unlanded-candidate",
    source: "candidate",
    baseCommit: "0".repeat(40),
    patchPath: path.join(run.directoryPath, "patches", "0001-unlanded-candidate.patch"),
    manifestPath: path.join(run.directoryPath, "patches", "0001-unlanded-candidate.json"),
    sha256: "0".repeat(64),
    status: "created",
    affectedPaths: ["src/a.txt"],
    validation: {},
    createdAt: now,
    updatedAt: now,
  });
}

async function updateProgress(k: TestKernel, runId: string, nextSteps: string[] = []): Promise<void> {
  const current = structuredContent<{ progress: { version: number } }>(await k.client.invoke({
    name: "research_get_run_progress",
    arguments: { runId },
  }));
  await k.client.invoke({
    name: "research_update_run_progress",
    arguments: {
      runId,
      expectedVersion: current.progress.version,
      summary: nextSteps[0] ?? "进展已更新",
      completed: [],
      inProgress: [],
      nextSteps,
      decisions: [],
      evidence: [],
      artifacts: [],
    },
  });
}

async function listRuns(k: TestKernel, topicId: string): Promise<ListOutput> {
  return structuredContent<ListOutput>(await k.client.invoke({
    name: "research_list_runs",
    arguments: { topicId },
  }));
}

async function getRun(k: TestKernel, runId: string): Promise<GetOutput> {
  return structuredContent<GetOutput>(await k.client.invoke({
    name: "research_get_run",
    arguments: { runId },
  }));
}

describe("Run 自动挂起", { timeout: 60000 }, () => {
  it("未落地满 72 小时被挂起；活跃池的 Run 不挂起", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const logs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(value => String(value)).join(" "));
    });
    const topic = await createTopic(k);
    const unlanded = await createRun(k, topic.id, "unlanded");
    const noted = await createRun(k, topic.id, "noted");
    registerUnlandedPatch(k, unlanded.run);
    await updateProgress(k, noted.run.id, ["等待用户确认口径"]);
    backdate(k, unlanded.run.id, 73);

    const listed = await listRuns(k, topic.id);
    const byId = new Map(listed.items.map(item => [item.run.id, item]));

    const unlandedItem = byId.get(unlanded.run.id)!;
    expect(unlandedItem.suspended).toBe(true);
    expect(unlandedItem.queue).toBe("suspended");
    expect(unlandedItem.run.suspendedAt).toBeDefined();
    expect(unlandedItem.idleHours).toBeGreaterThanOrEqual(72);
    expect(unlandedItem.attentionReasons).toContain("AUTO_SUSPENDED");

    // 只有未落地才是挂起候选：写了卡点但没有未落地 patch 的 Run 留在活跃池。
    const notedItem = byId.get(noted.run.id)!;
    expect(notedItem.suspended).toBe(false);
    expect(notedItem.queue).toBe("active");
    expect(notedItem.attentionReasons).not.toContain("AUTO_SUSPENDED");

    expect(listed.queueCounts.suspended).toBe(1);
    expect(listed.queueCounts.active).toBe(1);
    expect(logs.some(line => line.includes("run.suspended"))).toBe(true);
  });

  it("未超阈值与已排未来检查计划的 Run 都不会被挂起", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const fresh = await createRun(k, topic.id, "fresh");
    const scheduled = await createRun(k, topic.id, "scheduled");
    registerUnlandedPatch(k, fresh.run);
    registerUnlandedPatch(k, scheduled.run);
    backdate(k, fresh.run.id, 10);

    const future = new Date(Date.now() + 5 * 24 * 3_600_000).toISOString();
    await k.client.invoke({
      name: "research_update_run",
      arguments: {
        runId: scheduled.run.id,
        expectedVersion: scheduled.run.version,
        patch: { nextCheckAt: future },
      },
    });
    backdate(k, scheduled.run.id, 120);

    const listed = await listRuns(k, topic.id);
    expect(listed.items.every(item => item.suspended === false)).toBe(true);
    expect(listed.queueCounts.suspended ?? 0).toBe(0);
  });

  it("research_resume_run 解除挂起标记并报告 resumedFromSuspend", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "resume");
    registerUnlandedPatch(k, created.run);
    backdate(k, created.run.id, 100);
    await listRuns(k, topic.id);
    expect((await getRun(k, created.run.id)).run.suspendedAt).toBeDefined();

    const resumed = structuredContent<ResumeOutput>(await k.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "继续处理" },
    }));
    expect(resumed.resumedFromSuspend).toBe(true);
    expect(resumed.run.suspendedAt).toBeUndefined();
    expect(resumed.summary.suspended).toBe(false);
    expect(resumed.summary.queue).not.toBe("suspended");
  });

  it("写入进展等真实活动会自动解除挂起", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "activity");
    registerUnlandedPatch(k, created.run);
    backdate(k, created.run.id, 100);
    await listRuns(k, topic.id);
    expect((await getRun(k, created.run.id)).run.suspendedAt).toBeDefined();

    const progress = structuredContent<{ progress: { version: number } }>(await k.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    await k.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: progress.progress.version,
        status: "active",
        summary: "继续处理挂起前的任务",
        completed: [],
        inProgress: ["继续执行"],
        nextSteps: [],
          decisions: [],
        evidence: [],
        artifacts: [],
      },
    });

    const detail = await getRun(k, created.run.id);
    expect(detail.run.suspendedAt).toBeUndefined();
    expect(detail.summary.suspended).toBe(false);
  });

  it("挂起时若仍留着候选 worktree，先保全 patch 再释放", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    await fs.mkdir(path.join(k.workspaceA, "src"), { recursive: true });
    await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\ntwo\nthree\n", "utf8");
    git(k.workspaceA, ["init", "-b", "main"]);
    git(k.workspaceA, ["config", "user.name", "Test"]);
    git(k.workspaceA, ["config", "user.email", "test@localhost"]);
    git(k.workspaceA, ["add", "src/a.txt"]);
    git(k.workspaceA, ["commit", "-m", "test input"]);

    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "candidate");
    const workspace = await k.workspaceService.prepare(actor(k), {
      runId: created.run.id,
      expectedVersion: created.run.version,
      mode: "isolated",
      baselineMode: "working",
      refresh: false,
    }, trace);
    await fs.writeFile(path.join(workspace.workspacePath, "src/a.txt"), "one\nchanged\nthree\n", "utf8");
    registerUnlandedPatch(k, created.run);
    backdate(k, created.run.id, 100);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.suspended).toBe(true);

    const detail = await getRun(k, created.run.id);
    expect(detail.run.candidateStatus).toBe("none");
    expect(detail.run.candidatePath).toBeUndefined();
    expect(detail.patches.some(patch => patch.title === "挂起前自动保全" && patch.status === "created")).toBe(true);
    expect(await fs.stat(workspace.workspacePath).then(() => true, () => false)).toBe(false);
    const releases = await fs.readdir(path.join(detail.run.directoryPath, "releases")).catch(() => []);
    expect(releases.length).toBeGreaterThan(0);
  });
});
