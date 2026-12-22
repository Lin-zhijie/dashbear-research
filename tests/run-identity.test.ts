import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunService } from "../src/application/run-service.js";
import { runName } from "../src/application/run-name.js";
import { WorkspaceService } from "../src/application/workspace-service.js";
import { KernelDatabase } from "../src/storage/database.js";
import { connectTestClient, startTestKernel, structuredContent, TOKEN_A, TOKEN_B, type TestKernel } from "./helpers.js";

let k: TestKernel;
async function topic(workspaceRoot: string) {
  execFileSync("git", ["init", "-q"], { cwd: workspaceRoot, windowsHide: true });
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: { title: "合成课题", goal: "验证创建与核对", workspaceRoot, idempotencyKey: "topic-" + path.basename(workspaceRoot) },
  })).topic.id;
}
const request = (topicId: string, key = "request-a") => ({
  topicId, idempotencyKey: key, title: "2025-01-01-09-sample", goal: "同名交付", runType: "change" as const,
  workspaceMode: "none" as const, acceptance: [], categories: [], tags: [], nonGoals: [],
});
type Output = { run: { id: string; relativeDirectory: string; directoryPath: string; title: string; status: string };
  reused: boolean; warnings: string[] };
const create = async (args: Record<string, unknown>, client = k.client) =>
  structuredContent<Output>(await client.invoke({ name: "research_create_run", arguments: args }));

// 比较整个 SQLite 快照和实际目录树，包含索引、目录项、时间戳及文件内容。
async function snapshot() {
  const hash = createHash("sha256");
  for (const file of (await fs.readdir(k.workspaceA, { recursive: true })).sort()) {
    const full = path.join(k.workspaceA, file);
    const stat = await fs.lstat(full);
    hash.update(file).update(String(stat.mtimeMs));
    if (stat.isFile()) hash.update(await fs.readFile(full));
  }
  return { tree: hash.digest("hex"), db: createHash("sha256").update(k.database.connection.serialize()).digest("hex"),
    writes: k.database.connection.prepare("SELECT total_changes() AS n").get() };
}

describe("创建请求与交付身份", () => {
  beforeEach(async () => { k = await startTestKernel(); });
  afterEach(async () => { vi.restoreAllMocks(); await k.close(); });

  it("预览不占号，完整目录去前缀，日期标题及歧义保留", async () => {
    const args = request(await topic(k.workspaceA));
    const before = await snapshot();
    const preview = structuredContent<{ preview: { relativeDirectory: string } }>(await k.client.invoke({
      name: "research_create_run", arguments: { ...args, previewOnly: true },
    }));
    expect(await snapshot()).toEqual(before);
    const first = await create(args);
    expect(first.run.relativeDirectory).toBe(preview.preview.relativeDirectory);
    expect(first.run.relativeDirectory).toMatch(/-01-sample$/);
    expect(first.run.title).toBe(args.title);
    const next = await create({ ...args, slug: "2024-01-01-11-2025-01-01-09-sample", idempotencyKey: "request-b" });
    expect(next.run.relativeDirectory).toMatch(/-02-sample$/);
    expect(runName("2026-01-08-analysis", "change").slug).toBe("2026-01-08-analysis");
    for (const value of ["2026-02-30-09-test", "2026-02-01-00-test", "2026-02-01-09-30", "2026-02-01-02-实验记录"]) {
      expect(runName(value, "change")).toMatchObject({ fragment: value, warnings: [expect.stringContaining("保留")] });
    }
  });

  it("两个连接同时升级时在锁内复查迁移，不改写已有 Run 和回执", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create(args);
    // 仅在合成库移去空表，模拟旧版内核升级时另一个连接先取得写锁。
    k.database.connection.exec("DROP TABLE run_creation_intents; DELETE FROM schema_migrations WHERE name='0031-run-creation-intents.sql'");
    const second = await KernelDatabase.open(k.database.databasePath);
    try {
      const transaction = k.database.immediate.bind(k.database);
      vi.spyOn(k.database, "immediate").mockImplementationOnce(work => {
        second.initialize();
        return transaction(work);
      });
      k.database.initialize();
      expect((await create(args)).run.id).toBe(first.run.id);
      expect(second.connection.prepare("SELECT count(*) n FROM run_creation_intents").get()).toEqual({ n: 0 });
    } finally { second.close(); }
  });

  it("旧版已有回执但目录缺失时不得重放或补建", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create(args);
    await fs.rename(first.run.directoryPath, path.join(k.tempRoot, "detached"));
    const before = await snapshot();
    await expect(create(args)).rejects.toThrow(/RUN_STATUS_CONFLICT|无法确认/);
    expect(await snapshot()).toEqual(before);
  });

  it("跨客户端并发、参数冲突、重开数据库和跨课题", async () => {
    const args = request(await topic(k.workspaceA));
    const other = await connectTestClient(k.running.endpoint, TOKEN_B);
    try {
      const results = await Promise.all([create(args), create(args, other), create(args)]);
      expect(new Set(results.map(r => r.run.id)).size).toBe(1);
      expect(results.filter(r => !r.reused)).toHaveLength(1);
      await expect(create({ ...args, title: "新意图" })).rejects.toThrow(/IDEMPOTENCY_CONFLICT|参数不同/);
      const second = await create(request(await topic(k.workspaceB)));
      expect(second.run.id).not.toBe(results[0]!.run.id);
      const dbPath = k.database.databasePath;
      k.database.close();
      const db = await KernelDatabase.open(dbPath);
      try {
        db.initialize();
        const service = new RunService(db, new WorkspaceService(db));
        const replay = await service.create({ id: "another", kind: "external-agent" }, args, { traceId: "test", step() {} });
        expect(replay.run.id).toBe(results[0]!.run.id);
        expect(replay.reused).toBe(true);
      } finally { db.close(); }
    } finally { await other.close(); }
  });

  it("交付复用也记回执，归档重放不拉起，新键可以新建，不混用 daily", async () => {
    const args = { ...request(await topic(k.workspaceA)), deliveryKey: "one" };
    const reused = { ...args, idempotencyKey: "request-b" };
    const first = await create(args);
    expect((await create(reused)).run.id).toBe(first.run.id);
    await expect(create({ ...reused, deliveryKey: "two" })).rejects.toThrow(/IDEMPOTENCY_CONFLICT|参数不同/);
    structuredContent(await k.client.invoke({ name: "research_archive_run",
      arguments: { runId: first.run.id, category: "lessons", summary: "合成归档" } }));
    expect((await create(reused)).run).toMatchObject({ id: first.run.id, status: "archived" });
    const archived = structuredContent(await k.client.invoke({
      name: "research_reconcile_runs", arguments: { topicId: args.topicId },
    }));
    expect(archived).toMatchObject({ counts: { identityConflicts: 0, missingDirectories: 0 } });
    expect((await create({ ...args, idempotencyKey: "request-c" })).run.id).not.toBe(first.run.id);
    const daily = { ...args, runType: "daily", idempotencyKey: "request-d", deliveryKey: "daily-d" };
    const d = await create(daily);
    expect((await create({ ...daily, idempotencyKey: "request-e", deliveryKey: "daily-e" })).run.id).not.toBe(d.run.id);
  });

  it("无键 daily 复用写回请求，交付键不同的并发创建各自独立", async () => {
    const args = { ...request(await topic(k.workspaceA)), runType: "daily" };
    const replay = { ...args, idempotencyKey: "daily-new" };
    const [first, again, parallel] = await Promise.all([create(args), create(replay),
      create({ ...args, deliveryKey: "different", idempotencyKey: "daily-another" })]);
    expect(again.run.id).toBe(first.run.id);
    expect(parallel.run.id).not.toBe(first.run.id);
    await expect(create({ ...replay, goal: "另一目标" })).rejects.toThrow(/IDEMPOTENCY_CONFLICT|参数不同/);
  });

  it("旧版回执仅在原课题生效，没有改写历史", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create(args);
    const db = k.database.connection;
    db.prepare("UPDATE idempotency_records SET caller_id='agent-a', tool_name='research_create_run' WHERE idempotency_key=?")
      .run(args.idempotencyKey);
    expect((await create(args)).run.id).toBe(first.run.id);
    expect((await create(request(await topic(k.workspaceB)))).run.id).not.toBe(first.run.id);
    expect(db.prepare("SELECT count(*) AS n FROM idempotency_records WHERE tool_name='research_create_run'").get()).toEqual({ n: 1 });
  });

  it("镜像损坏和过期缓存均不冒充缺失目录，显式预览仍不写盘", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create(args);
    const second = await create({ ...args, idempotencyKey: "request-b" });
    await fs.writeFile(path.join(first.run.directoryPath, "run.json"), "{");
    k.database.connection.prepare("UPDATE runs SET directory_missing=1 WHERE id=?").run(second.run.id);
    const before = await snapshot();
    const result = structuredContent(await k.client.invoke({
      name: "research_reconcile_runs", arguments: { topicId: args.topicId, dryRun: true },
    }));
    expect(result).toMatchObject({ counts: { missingDirectories: 0, metadataIssues: 2 } });
    expect(await snapshot()).toEqual(before);
  });

  it("已有同名目录受保护，写盘失败后同键可重试", async () => {
    const args = request(await topic(k.workspaceA));
    const { preview } = k.runService.previewCreation({ id: "agent-a", kind: "external-agent" }, args);
    const location = path.join(k.workspaceA, preview.relativeDirectory);
    await fs.mkdir(location, { recursive: true });
    await fs.writeFile(path.join(location, "keep"), "original");
    const next = k.runService.previewCreation({ id: "agent-a", kind: "external-agent" }, args);
    expect(next.preview.relativeDirectory).toMatch(/-02-sample$/);
    expect((await create(args)).run.relativeDirectory).toBe(next.preview.relativeDirectory);
    expect(await fs.readFile(path.join(location, "keep"), "utf8")).toBe("original");
    vi.spyOn(k.workspaceService, "prepare").mockRejectedValueOnce(new Error("模拟失败"));
    const retry = { ...args, idempotencyKey: "request-retry", workspaceMode: "direct" };
    await expect(create(retry)).rejects.toThrow(/模拟失败/);
    expect((await create(retry)).run.relativeDirectory).toMatch(/-03-sample$/);
  });

  it("09 双日期缺失与 10 同名不同交付并存，预演不写库、不刷新索引、不改文件", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create({ ...args, deliveryKey: "key-09" });
    const db = k.database.connection;
    const missing = path.join(path.dirname(first.run.directoryPath), "2025-01-01-09-2025-01-01-09-sample");
    const relative = path.relative(k.workspaceA, missing).replaceAll("\\", "/");
    await fs.rm(first.run.directoryPath, { recursive: true });
    db.prepare("UPDATE runs SET relative_directory=?, directory_path=?, sequence_number=9 WHERE id=?")
      .run(relative, missing, first.run.id);
    const second = await create({ ...args, idempotencyKey: "request-b", deliveryKey: "key-10" });
    expect(second.run.relativeDirectory).toMatch(/-10-sample$/);
    const exec = promisify(execFile);
    const cli = path.join(k.tempRoot, "dashbear.cjs");
    await exec(process.execPath, ["--import", "tsx", "scripts/build-cli.mjs", cli]);
    const before = await snapshot();
    const { stdout } = await exec(process.execPath, [cli, "run", "reconcile", "--topic-id", args.topicId,
      "--repair-indexes", "--sync-from-disk", "--quarantine-unregistered", "--json"],
      { env: { ...process.env, DASHBEAR_KERNEL_TOKEN: TOKEN_A, DASHBEAR_KERNEL_URL: k.running.endpoint } });
    const result = JSON.parse(stdout);
    expect(await snapshot()).toEqual(before);
    expect(result).toMatchObject({ dryRun: true, applied: [], counts: { registeredRuns: 2, missingDirectories: 1,
      inaccessible: 0, identityConflicts: 0, nameIssues: 1 },
      indexIssues: expect.arrayContaining([expect.objectContaining({ path: "runs/change/README.md",
        danglingAssets: [path.basename(missing) + "/README.md"] })]),
      missingDirectories: [{ runId: first.run.id, status: "active", deliveryKey: "key-09", cachedMissing: false,
        sameTitle: [{ runId: second.run.id, deliveryKey: "key-10" }] }] });
  });

  it("归档原始声明与目录独立比对，时间标题和历史枚举不误报", async () => {
    const args = { ...request(await topic(k.workspaceA)), title: "2026-02-01-09-30" };
    const first = await create(args);
    const check = async () => {
      const before = await snapshot();
      const result = structuredContent<{ counts: Record<string, number>; identityConflicts: unknown[] }>(
        await k.client.invoke({ name: "research_reconcile_runs", arguments: { topicId: args.topicId } }));
      expect(await snapshot()).toEqual(before);
      return result;
    };
    const active = await check();
    const { archivePath } = structuredContent<{ archivePath: string }>(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: first.run.id, category: "lessons", summary: "合成归档" },
    }));
    const file = path.join(archivePath, "run.json");
    const original = JSON.parse(await fs.readFile(file, "utf8"));
    expect(original.status).toBe("archived");
    const clean = await check();
    await fs.writeFile(file, JSON.stringify({ ...original, status: "active" }));
    const altered = await check();
    console.log(JSON.stringify({ active: active.counts, clean: clean.counts, altered: altered.identityConflicts }));
    expect.soft(altered.identityConflicts).toMatchObject([{ runId: first.run.id, status: "archived",
      directoryStatus: "archived", disk: { declaredStatus: "active" } }]);
    expect.soft(active.counts.nameIssues).toBe(0);
    expect.soft(clean.counts.nameIssues).toBe(0);
    expect(clean.counts.identityConflicts).toBe(0);
    for (const status of ["completed", "cancelled", undefined]) {
      await fs.writeFile(file, JSON.stringify({ ...original, status }));
      expect((await check()).counts.identityConflicts).toBe(0);
    }
  });

  it("报告拒访单列原因，不冒充内容不完整或目录缺失", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create(args);
    const file = path.join(first.run.directoryPath, "README.md");
    await fs.writeFile(file, "# 合成材料\n\n验证拒绝访问的报告不会误报为缺失目录或不完整的内容。");
    const before = await snapshot();
    const read = fs.readFile;
    const spy = vi.spyOn(fs, "readFile").mockImplementation((async (p: string, options: BufferEncoding) => {
      if (p === file) throw Object.assign(Error("synthetic denial"), { code: "EACCES" });
      return read(p, options);
    }) as typeof fs.readFile);
    const result = structuredContent<{ inaccessible: unknown[]; readmeIssues: unknown[] }>(await k.client.invoke({
      name: "research_reconcile_runs", arguments: { topicId: args.topicId },
    }));
    spy.mockRestore();
    expect(await snapshot()).toEqual(before);
    console.log(JSON.stringify({ inaccessible: result.inaccessible, readmeIssues: result.readmeIssues }));
    expect(result).toMatchObject({ inaccessible: [{ runId: first.run.id, reason: expect.stringContaining("EACCES"),
      path: first.run.relativeDirectory + "/README.md" }], counts: { missingDirectories: 0 } });
    expect(result.readmeIssues).not.toContainEqual(expect.objectContaining({ scope: "run", runId: first.run.id }));
  });

  it("访问失败不报丢失，镜像冲突与磁盘重复 ID 来自本次读取", async () => {
    const args = request(await topic(k.workspaceA));
    const first = await create(args);
    const second = await create({ ...args, idempotencyKey: "request-b" });
    const third = await create({ ...args, idempotencyKey: "request-c" });
    await fs.copyFile(path.join(second.run.directoryPath, "run.json"), path.join(third.run.directoryPath, "run.json"));
    const original = fs.lstat;
    vi.spyOn(fs, "lstat").mockImplementation((async (file: string) => {
      if (file === first.run.directoryPath) throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      return original(file);
    }) as typeof fs.lstat);
    const result = structuredContent(await k.client.invoke({
      name: "research_reconcile_runs", arguments: { topicId: args.topicId },
    }));
    expect(result).toMatchObject({ counts: { missingDirectories: 0, inaccessible: 1, identityConflicts: 1, duplicateRunIds: 1 } });
  });
});
