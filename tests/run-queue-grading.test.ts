import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectRunDirectory } from "../src/application/run-sync-service.js";
import { KernelDatabase } from "../src/storage/database.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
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
  attentionReasons: string[];
  nextAction: string;
  suspended: boolean;
}

interface ListOutput {
  items: ListItem[];
  total: number;
  queueCounts: Record<string, number>;
}

interface GetOutput {
  run: RunView;
  summary: {
    queue: string;
    attentionReasons: string[];
    nextAction: string;
    patches: { unlanded: number; drifted: number; driftedPatchIds: string[] };
  };
}

async function createTopic(k: TestKernel) {
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "队列分级测试",
      goal: "验证由 patch 落地计算的队列与自动归档",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `queue-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

async function createRun(k: TestKernel, topicId: string, slug: string) {
  return structuredContent<{ run: RunView }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `队列测试 ${slug}`,
      goal: `验证队列 ${slug}`,
      workspaceMode: "none",
      idempotencyKey: `queue-${slug}-${Date.now()}-${Math.random()}`,
      acceptance: ["队列判定可验证"],
    },
  }));
}

async function progressVersion(k: TestKernel, runId: string): Promise<number> {
  const current = structuredContent<{ progress: { version: number } }>(await k.client.invoke({
    name: "research_get_run_progress",
    arguments: { runId },
  }));
  return current.progress.version;
}

async function setProgress(
  k: TestKernel,
  runId: string,
  options: { inProgress?: string[]; nextSteps?: string[] } = {},
): Promise<void> {
  const expectedVersion = await progressVersion(k, runId);
  const updated = structuredContent<{ receipt: { version: number } }>(
    await k.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId,
        expectedVersion,
        summary: "进展已更新",
        completed: [],
        inProgress: options.inProgress ?? [],
        nextSteps: options.nextSteps ?? [],
        decisions: [],
        evidence: [],
        artifacts: [],
      },
    }),
  );
  expect(updated.receipt.version).toBeGreaterThan(expectedVersion);
}

async function setDisposition(
  k: TestKernel,
  runId: string,
  disposition: "undecided" | "adopted" | "lessons" | "daily",
): Promise<void> {
  const detail = await getRun(k, runId);
  const updated = structuredContent<{ receipt: { disposition: string } }>(await k.client.invoke({
    name: "research_update_run",
    arguments: {
      runId,
      expectedVersion: detail.run.version,
      patch: { disposition },
    },
  }));
  expect(updated.receipt.disposition).toBe(disposition);
}

async function setKeepOpen(k: TestKernel, run: RunView, keepOpen: boolean): Promise<void> {
  const { receipt } = structuredContent<{ receipt: { keepOpen: boolean; version: number } }>(await k.client.invoke({
    name: "research_update_run",
    arguments: { runId: run.id, expectedVersion: run.version, patch: { keepOpen } },
  }));
  expect(receipt).toMatchObject({ keepOpen, version: run.version + 1 });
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

/** 直接登记一个 patch：队列只看 patch 状态，不需要真的生成补丁文件。 */
function registerPatch(
  k: TestKernel,
  run: RunView,
  status: "created" | "validated" | "applied" | "reversed",
  validation: Record<string, unknown> = {},
): string {
  const now = new Date().toISOString();
  const id = `pat_${randomUUID()}`;
  new RunRepository(k.database.connection).insertPatch({
    id,
    runId: run.id,
    title: `测试 patch ${status}`,
    slug: `test-${status}`,
    source: "candidate",
    baseCommit: "0".repeat(40),
    patchPath: path.join(run.directoryPath, "patches", `${id}.patch`),
    manifestPath: path.join(run.directoryPath, "patches", `${id}.json`),
    sha256: "0".repeat(64),
    status,
    affectedPaths: ["src/a.txt"],
    validation,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

/** 把 Run 的最后活动时间回拨，模拟“已经静止若干小时”。 */
function backdate(k: TestKernel, runId: string, hours: number): void {
  const at = new Date(Date.now() - hours * 3_600_000).toISOString();
  k.database.connection
    .prepare("UPDATE runs SET updated_at = ?, last_activity_at = ? WHERE id = ?")
    .run(at, at, runId);
}

describe("Run 治理队列分级与自动归档", { timeout: 60000 }, () => {
  it("导航与计数复用队列语义，只有完整视图对返回页做体检", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const a = await createRun(k, topic.id, "alpha");
    const b = await createRun(k, topic.id, "beta");
    const c = await createRun(k, topic.id, "gamma");
    registerPatch(k, c.run, "validated");
    registerPatch(k, c.run, "applied");
    registerPatch(k, c.run, "reversed");
    const summarize = vi.spyOn(k.runGovernanceService, "summarize");
    const list = async (options: Record<string, unknown>) =>
      structuredContent<ListOutput & { nextCursor?: string }>(await k.client.invoke({
        name: "research_list_runs", arguments: { topicId: topic.id, limit: 1, ...options },
      }));
    const first = await list({ view: "navigation", queue: "active" });
    expect(first.total).toBe(2);
    expect(first.queueCounts).toMatchObject({ active: 2, unlanded: 1 });
    const topics = structuredContent<{ items: { activity?: unknown }[] }>(await k.client.invoke({
      name: "research_list_topics", arguments: { includeActivity: true },
    }));
    expect(topics.items[0]?.activity).toMatchObject({ active: 2, unlanded: 1, latest: expect.any(String) });
    expect(first.items[0]).not.toHaveProperty("checklist");
    expect(first.items[0]!.run.directoryPath).toBeTruthy();
    expect(first.items[0]!.run).toMatchObject({ patchCount: 0 });
    expect(first.nextCursor).toBeTruthy();
    const second = await list({ view: "navigation", queue: "active", cursor: first.nextCursor });
    expect(new Set([first.items[0]!.run.id, second.items[0]!.run.id])).toEqual(new Set([a.run.id, b.run.id]));
    const pending = await list({ view: "navigation", queue: "unlanded" });
    expect(pending.items[0]!.run).toMatchObject({ id: c.run.id, patchCount: 3 });
    expect(pending.items[0]).not.toHaveProperty("patches");
    const counts = await list({ view: "counts", search: "gamma" });
    expect(counts).toMatchObject({ items: [], total: 1, queueCounts: { unlanded: 1, active: 0 } });
    expect(counts.nextCursor).toBeUndefined();
    const empty = await list({ queue: "archived" });
    expect(empty.items).toEqual([]);
    expect(summarize).not.toHaveBeenCalled();
    const full = await list({ queue: "active" });
    expect(full.queueCounts).toEqual(first.queueCounts);
    expect(full.items[0]!.run.id).toBe(first.items[0]!.run.id);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("队列只由 patch 是否落地计算，阻塞事实不改变归属", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);

    const active = await createRun(k, topic.id, "active");
    const unlanded = await createRun(k, topic.id, "unlanded");
    const noted = await createRun(k, topic.id, "noted");
    const quiet = await createRun(k, topic.id, "quiet");
    const done = await createRun(k, topic.id, "done");

    registerPatch(k, unlanded.run, "created");
    // 进展只写描述性事实：卡点写进 nextSteps，不存在任何标记，也没有需要事后取消的状态。
    await setProgress(k, noted.run.id, { nextSteps: ["等待用户确认方向"] });
    await setProgress(k, done.run.id, { inProgress: ["继续执行"] });

    const listed = await listRuns(k, topic.id);
    const byId = new Map(listed.items.map(item => [item.run.id, item]));

    // 没有未应用 patch：进入活跃池。
    expect(byId.get(active.run.id)?.queue).toBe("active");

    // 存在未应用 patch：未落地，不需要 AI 声明。
    const unlandedItem = byId.get(unlanded.run.id)!;
    expect(unlandedItem.queue).toBe("unlanded");
    expect(unlandedItem.attentionReasons).toContain("UNLANDED_PATCHES");
    expect(unlandedItem.nextAction).toContain("尚未落地");

    // 写了卡点的 Run 仍在活跃池：没有任何 AI 声明会改变队列或触发告警。
    const notedItem = byId.get(noted.run.id)!;
    expect(notedItem.queue).toBe("active");
    expect(notedItem.nextAction).toBe("等待用户确认方向");
    expect(notedItem.attentionReasons).toEqual(
      expect.not.arrayContaining(["PROGRESS_BLOCKED", "BLOCKED_WITHOUT_DETAIL"]),
    );

    // 完全没写进展的 Run 同样安静：不会有「阻塞未写清」这类由标记衍生出的告警。
    const quietItem = byId.get(quiet.run.id)!;
    expect(quietItem.queue).toBe("active");
    expect(quietItem.attentionReasons).not.toContain("BLOCKED_WITHOUT_DETAIL");

    // 正常进展为 active：仍留在活跃池，由计时决定何时归档，不再发出历史 ACTION_DONE_NOT_ARCHIVED 噪音。
    const doneItem = byId.get(done.run.id)!;
    expect(doneItem.queue).toBe("active");
    expect(doneItem.attentionReasons).not.toContain("ACTION_DONE_NOT_ARCHIVED");

    expect(listed.queueCounts).not.toHaveProperty("ready_to_archive");
    expect(listed.queueCounts).not.toHaveProperty("working");
    expect(listed.queueCounts).not.toHaveProperty("awaiting_decision");
    expect(listed.queueCounts.active).toBe(4);
    expect(listed.queueCounts.unlanded).toBe(1);
  });

  it("待决策与阻塞字段已彻底删除：数据库无这些列，进展输出与 progress.json 都不再携带", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "no-awaiting-kind");

    await setProgress(k, created.run.id, { nextSteps: ["数据到位后重跑分析"] });

    const columns = k.database.connection
      .prepare("PRAGMA table_info(run_progress)")
      .all() as Array<{ name: string }>;
    const names = columns.map(column => column.name);
    expect(names).toContain("summary");
    expect(names).not.toContain("awaiting_kind");
    expect(names).not.toContain("status");
    expect(names).not.toContain("blockers_json");

    const progress = structuredContent<{ progress: Record<string, unknown> }>(await k.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    expect(progress.progress).not.toHaveProperty("awaitingKind");
    expect(progress.progress).not.toHaveProperty("status");
    expect(progress.progress).not.toHaveProperty("blockers");
    expect(progress.progress.nextSteps).toEqual(["数据到位后重跑分析"]);

    const mirror = JSON.parse(
      await fs.readFile(path.join(created.run.directoryPath, "progress.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(mirror).not.toHaveProperty("awaitingKind");
    expect(mirror).not.toHaveProperty("status");
    expect(mirror).not.toHaveProperty("blockers");

    // 队列里不再有等待用户决定这一栏。
    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.queue).toBe("active");
    expect(listed.queueCounts).not.toHaveProperty("awaiting_decision");
  });

  it("活跃池静止满 24 小时由内核自动归档，处置未定按默认去向", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "auto-archive");
    registerPatch(k, created.run, "applied");

    backdate(k, created.run.id, 25);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.run.status).toBe("archived");
    expect(item.queue).toBe("archived");
    expect(item.run.disposition).toBe("adopted");
    expect(listed.queueCounts.archived).toBe(1);

    const archived = structuredContent<ListOutput>(await k.client.invoke({
      name: "research_list_runs", arguments: { topicId: topic.id, queue: "archived", view: "navigation" },
    }));
    expect(archived.items[0]!.run).toMatchObject({ id: created.run.id, patchCount: 1 });

    const detail = await getRun(k, created.run.id);
    expect(detail.run.status).toBe("archived");
  });

  it("旧库升级后默认关闭常驻，重开数据库保留已开启的设置", async () => {
    const k = kernel = await startTestKernel();
    const topic = await createTopic(k);
    const { run } = await createRun(k, topic.id, "upgrade");
    k.database.connection.exec(`
      ALTER TABLE runs DROP COLUMN keep_open;
      DELETE FROM schema_migrations WHERE name = '0032-run-keep-open.sql';
    `);
    k.database.initialize();
    expect((await getRun(k, run.id)).run).toMatchObject({ keepOpen: false, version: run.version });
    await setKeepOpen(k, run, true);
    const reopened = await KernelDatabase.open(k.database.databasePath);
    try {
      reopened.initialize();
      expect(new RunRepository(reopened.connection).findById(run.id)).toMatchObject({ keepOpen: true });
    } finally {
      reopened.close();
    }
  });

  it("自动归档核查期间开启常驻，保留原目录及最新设置", async () => {
    const k = kernel = await startTestKernel();
    const topic = await createTopic(k);
    const { run } = await createRun(k, topic.id, "keep-during-sweep");
    backdate(k, run.id, 96);
    const governance = k.runGovernanceService;
    const summarize = governance.summarize.bind(governance);
    vi.spyOn(governance, "summarize").mockImplementationOnce(async (...args) => {
      await setKeepOpen(k, run, true);
      return summarize(...args);
    });
    const sweep = await k.autoArchiveService.sweep();
    expect(sweep.archived).toHaveLength(0);
    expect((await getRun(k, run.id)).run).toMatchObject({ keepOpen: true, directoryPath: run.directoryPath });
    expect(await inspectRunDirectory(run.directoryPath)).toMatchObject({ kind: "valid", run: { keepOpen: true } });
  });

  it("常驻只豁免所选 Run 的自动归档，手动归档时清除常驻", async () => {
    const k = kernel = await startTestKernel();
    const topic = await createTopic(k);
    const { run } = await createRun(k, topic.id, "keep-open");
    const { run: peer } = await createRun(k, topic.id, "ordinary");
    expect(run).toMatchObject({ keepOpen: false });
    await setKeepOpen(k, run, true);
    await setDisposition(k, run.id, "adopted");
    expect(await inspectRunDirectory(run.directoryPath)).toMatchObject({ kind: "valid", run: { keepOpen: true } });

    for (const item of [run, peer]) backdate(k, item.id, 96);
    const listed = await listRuns(k, topic.id);
    const kept = listed.items.find(item => item.run.id === run.id)!;
    expect(kept).toMatchObject({ queue: "active", run: { keepOpen: true } });
    expect(kept.attentionReasons).not.toContain("AUTO_ARCHIVE_DUE");
    expect(listed.items.find(item => item.run.id === peer.id)?.queue).toBe("archived");
    const navigation = structuredContent<ListOutput>(await k.client.invoke({
      name: "research_list_runs", arguments: { topicId: topic.id, queue: "active", view: "navigation" },
    }));
    expect(navigation.items[0]!.run).toMatchObject({ id: run.id, keepOpen: true });

    const { archivePath } = structuredContent<{ archivePath: string }>(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: run.id, category: "adopted" },
    }));
    expect((await getRun(k, run.id)).run).toMatchObject({ status: "archived", keepOpen: false });
    const mirror = JSON.parse(await fs.readFile(path.join(archivePath, "run.json"), "utf8"));
    expect(mirror).toMatchObject({ status: "archived", keepOpen: false });
  });

  it("开启常驻解除挂起并保留未落地提示，关闭后重新计时挂起", async () => {
    const k = kernel = await startTestKernel();
    const topic = await createTopic(k);
    const { run } = await createRun(k, topic.id, "keep-unlanded");
    registerPatch(k, run, "created");
    const current = async () => (await listRuns(k, topic.id)).items[0]!;
    backdate(k, run.id, 96);
    const suspended = await current();
    expect(suspended.queue).toBe("suspended");

    await setKeepOpen(k, suspended.run, true);
    expect((await getRun(k, run.id)).run).not.toHaveProperty("suspendedAt");
    backdate(k, run.id, 96);
    const kept = await current();
    expect(kept).toMatchObject({ queue: "unlanded", suspended: false, run: { keepOpen: true } });
    expect(kept.attentionReasons).toContain("UNLANDED_PATCHES");
    expect(kept.attentionReasons).not.toContain("SUSPEND_DUE");

    await setKeepOpen(k, kept.run, false);
    expect(await current()).toMatchObject({ queue: "unlanded", run: { keepOpen: false } });
    backdate(k, run.id, 96);
    expect((await current()).queue).toBe("suspended");
  });

  it("处置已定时按处置决定归档类别", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "auto-archive-lessons");

    await setDisposition(k, created.run.id, "lessons");
    backdate(k, created.run.id, 25);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.run.status).toBe("archived");
    expect(item.run.disposition).toBe("lessons");
  });

  it("AI 再次活动会回到活跃池并取消自动归档", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "resume-cancels");

    await setDisposition(k, created.run.id, "adopted");
    backdate(k, created.run.id, 25);

    // 真实活动刷新最后活动时间：自动归档不再适用。
    await setProgress(k, created.run.id);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.run.status).toBe("active");
    expect(item.queue).toBe("active");
  });

  it("未落地不会被自动归档，满挂起阈值后停在挂起", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    const topic = await createTopic(k);

    const unlanded = await createRun(k, topic.id, "unlanded-idle");
    const reversed = await createRun(k, topic.id, "reversed-idle");

    registerPatch(k, unlanded.run, "validated");
    registerPatch(k, reversed.run, "reversed");
    for (const run of [unlanded.run, reversed.run]) backdate(k, run.id, 73);

    const listed = await listRuns(k, topic.id);
    const byId = new Map(listed.items.map(item => [item.run.id, item]));

    // 已回退的 patch 同样计入未落地。
    expect(byId.get(unlanded.run.id)?.run.status).toBe("active");
    expect(byId.get(unlanded.run.id)?.suspended).toBe(true);
    expect(byId.get(unlanded.run.id)?.queue).toBe("suspended");
    expect(byId.get(reversed.run.id)?.suspended).toBe(true);
    expect(k.service.topicActivity([topic.id]).get(topic.id)).toMatchObject({
      active: listed.queueCounts.active, unlanded: listed.queueCounts.unlanded,
    });
    expect(listed.queueCounts.archived ?? 0).toBe(0);
  });

  it("未落地未满挂起阈值时保持未落地，不归档也不挂起", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });
    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "unlanded-fresh");
    registerPatch(k, created.run, "created");
    backdate(k, created.run.id, 30);

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    expect(item.run.status).toBe("active");
    expect(item.queue).toBe("unlanded");
    expect(item.suspended).toBe(false);
  });

  it("后像漂移不改变落地状态，只作为体检事实", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    await fs.mkdir(path.join(k.workspaceA, "src"), { recursive: true });
    await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\n", "utf8");
    execFileSync("git", ["init"], { cwd: k.workspaceA, windowsHide: true });

    const topic = await createTopic(k);
    const created = await createRun(k, topic.id, "drifted");
    const patchId = registerPatch(k, created.run, "applied", {
      contentContract: { after: { "src/a.txt": { oid: "0".repeat(40), mode: "100644" } } },
    });

    const listed = await listRuns(k, topic.id);
    const item = listed.items.find(entry => entry.run.id === created.run.id)!;
    // 已落地就是已落地：漂移不会让它回到未落地。
    expect(item.queue).toBe("active");

    const normal = await getRun(k, created.run.id);
    expect(normal.summary.patches).toMatchObject({ unlanded: 0, driftChecked: false });
    expect(normal.summary.attentionReasons).not.toContain("PATCH_POSTIMAGE_DRIFT");
    const detail = structuredContent<GetOutput>(await k.client.invoke({
      name: "research_get_run", arguments: { runId: created.run.id, checkDrift: true },
    }));
    expect(detail.summary.patches).toMatchObject({ unlanded: 0, driftChecked: true });
    expect(detail.summary.patches.drifted).toBe(1);
    expect(detail.summary.patches.driftedPatchIds).toEqual([patchId]);
    expect(detail.summary.attentionReasons).toContain("PATCH_POSTIMAGE_DRIFT");
  });
});
