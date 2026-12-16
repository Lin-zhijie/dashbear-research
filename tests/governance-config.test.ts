import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearGovernanceThresholdCache,
  defaultGovernanceThresholds,
  GOVERNANCE_CONFIG_FILE,
  GOVERNANCE_MAX_HOURS,
  GOVERNANCE_MIN_HOURS,
  loadGovernanceThresholds,
} from "../src/application/governance-config.js";
import { AUTO_ARCHIVE_AFTER_HOURS, SUSPEND_AFTER_HOURS } from "../src/application/governance-thresholds.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;
const tempRoots: string[] = [];

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
  for (const root of tempRoots.splice(0)) await fs.rm(root, { recursive: true, force: true });
  clearGovernanceThresholdCache();
  vi.restoreAllMocks();
});

async function tempWorkspace(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-governance-"));
  tempRoots.push(root);
  return root;
}

async function writeConfig(workspaceRoot: string, body: string): Promise<void> {
  const directory = path.join(workspaceRoot, ".dashbear");
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, GOVERNANCE_CONFIG_FILE), body, "utf8");
}

describe("后台维护阈值配置", () => {
  it("没有配置文件时回退到代码常量", async () => {
    const root = await tempWorkspace();
    const thresholds = await loadGovernanceThresholds(root);
    expect(thresholds).toEqual(defaultGovernanceThresholds());
    expect(thresholds).toEqual({
      suspendAfterHours: SUSPEND_AFTER_HOURS,
      autoArchiveAfterHours: AUTO_ARCHIVE_AFTER_HOURS,
    });
  });

  it("合法配置覆盖两个阈值，缺省字段保持代码常量", async () => {
    const root = await tempWorkspace();
    await writeConfig(root, JSON.stringify({ suspendAfterHours: 2, autoArchiveAfterHours: 3 }));
    expect(await loadGovernanceThresholds(root)).toEqual({ suspendAfterHours: 2, autoArchiveAfterHours: 3 });

    const partial = await tempWorkspace();
    await writeConfig(partial, JSON.stringify({ autoArchiveAfterHours: 6 }));
    expect(await loadGovernanceThresholds(partial)).toEqual({
      suspendAfterHours: SUSPEND_AFTER_HOURS,
      autoArchiveAfterHours: 6,
    });
  });

  it("边界值可接受，越界或类型错误回退缺省并写运行日志", async () => {
    const logs: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(value => String(value)).join(" "));
    });

    const boundary = await tempWorkspace();
    await writeConfig(boundary, JSON.stringify({
      suspendAfterHours: GOVERNANCE_MIN_HOURS,
      autoArchiveAfterHours: GOVERNANCE_MAX_HOURS,
    }));
    expect(await loadGovernanceThresholds(boundary)).toEqual({
      suspendAfterHours: GOVERNANCE_MIN_HOURS,
      autoArchiveAfterHours: GOVERNANCE_MAX_HOURS,
    });

    const invalid = [
      "not json",
      "[]",
      JSON.stringify({ suspendAfterHours: 0 }),
      JSON.stringify({ autoArchiveAfterHours: "24" }),
      JSON.stringify({ suspendAfterHours: GOVERNANCE_MAX_HOURS + 1 }),
      JSON.stringify({ autoArchiveAfterHours: Number.NaN }),
    ];
    for (const body of invalid) {
      const root = await tempWorkspace();
      await writeConfig(root, body);
      expect(await loadGovernanceThresholds(root)).toEqual(defaultGovernanceThresholds());
    }
    expect(logs.filter(line => line.includes("governance.config_invalid")).length).toBe(invalid.length);
  });

  it("按工作区缓存，显式清空后立即读到新值", async () => {
    const root = await tempWorkspace();
    expect(await loadGovernanceThresholds(root)).toEqual(defaultGovernanceThresholds());
    await writeConfig(root, JSON.stringify({ suspendAfterHours: 5 }));
    expect(await loadGovernanceThresholds(root)).toEqual(defaultGovernanceThresholds());
    clearGovernanceThresholdCache();
    expect(await loadGovernanceThresholds(root)).toEqual({
      suspendAfterHours: 5,
      autoArchiveAfterHours: AUTO_ARCHIVE_AFTER_HOURS,
    });
  });
});

interface RunView {
  id: string;
  version: number;
  status: string;
  disposition: string;
  directoryPath: string;
}

interface ListItem {
  run: RunView;
  queue: string;
  suspended: boolean;
  attentionReasons: string[];
  nextAction: string;
}

interface ListOutput {
  items: ListItem[];
  queueCounts: Record<string, number>;
}

async function createTopic(k: TestKernel) {
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "阈值覆盖测试",
      goal: "验证工作区配置调节挂起与自动归档时机",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `governance-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

async function createRun(k: TestKernel, topicId: string, slug: string) {
  return structuredContent<{ run: RunView }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `阈值测试 ${slug}`,
      goal: `验证阈值 ${slug}`,
      workspaceMode: "none",
      idempotencyKey: `governance-${slug}-${Date.now()}-${Math.random()}`,
      acceptance: ["阈值覆盖可验证"],
    },
  }));
}

/** 登记一个未落地 patch：只有未落地才会被挂起。 */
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

async function listRuns(k: TestKernel, topicId: string): Promise<ListOutput> {
  return structuredContent<ListOutput>(await k.client.invoke({
    name: "research_list_runs",
    arguments: { topicId },
  }));
}

function backdateActivity(k: TestKernel, runId: string, hours: number): void {
  const at = new Date(Date.now() - hours * 3_600_000).toISOString();
  k.database.connection
    .prepare("UPDATE runs SET last_activity_at = ? WHERE id = ?")
    .run(at, runId);
}

/** 动作完成后的静止时间：Run 与进展的更新时间一起回拨。 */
function backdateReady(k: TestKernel, runId: string, hours: number): void {
  const at = new Date(Date.now() - hours * 3_600_000).toISOString();
  k.database.connection
    .prepare("UPDATE runs SET updated_at = ?, last_activity_at = ? WHERE id = ?")
    .run(at, at, runId);
  k.database.connection
    .prepare("UPDATE run_progress SET updated_at = ? WHERE run_id = ?")
    .run(at, runId);
}

async function markReviewing(k: TestKernel, runId: string): Promise<void> {
  const current = structuredContent<{ progress: { version: number } }>(await k.client.invoke({
    name: "research_get_run_progress",
    arguments: { runId },
  }));
  await k.client.invoke({
    name: "research_update_run_progress",
    arguments: {
      runId,
      expectedVersion: current.progress.version,
      status: "active",
      summary: "动作已完成",
      completed: [],
      inProgress: [],
      nextSteps: [],
      decisions: [],
      evidence: [],
      artifacts: [],
    },
  });
}

describe("阈值覆盖作用于后台维护", () => {
  it("调低挂起阈值后未落地 Run 更早挂起，下一步文案如实给出实际阈值", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    await writeConfig(k.workspaceA, JSON.stringify({ suspendAfterHours: 2 }));
    clearGovernanceThresholdCache();
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "early-suspend");
    registerUnlandedPatch(k, created.run);
    backdateActivity(k, created.run.id, 3);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.suspended).toBe(true);
    expect(item.queue).toBe("suspended");
    expect(item.nextAction).toContain("超过 2 小时");
  });

  it("放宽挂起阈值后未落地 Run 不再挂起，也不再给出 SUSPEND_DUE", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    await writeConfig(k.workspaceA, JSON.stringify({ suspendAfterHours: 200 }));
    clearGovernanceThresholdCache();
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "relaxed-suspend");
    registerUnlandedPatch(k, created.run);
    backdateActivity(k, created.run.id, 100);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.suspended).toBe(false);
    expect(item.queue).toBe("unlanded");
    expect(item.attentionReasons).not.toContain("SUSPEND_DUE");
  });

  it("调低自动归档阈值后更早归档", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    await writeConfig(k.workspaceA, JSON.stringify({ autoArchiveAfterHours: 1 }));
    clearGovernanceThresholdCache();
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "early-archive");
    await markReviewing(k, created.run.id);
    backdateReady(k, created.run.id, 2);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.run.status).toBe("archived");
    expect(item.queue).toBe("archived");
  });

  it("没有配置时同样静止时间不触发自动归档", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    clearGovernanceThresholdCache();
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "default-archive");
    await markReviewing(k, created.run.id);
    backdateReady(k, created.run.id, 2);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.run.status).toBe("active");
    expect(item.queue).toBe("active");
    expect(item.attentionReasons).not.toContain("ACTION_DONE_NOT_ARCHIVED");
  });
});
