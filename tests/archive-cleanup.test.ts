import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadGovernanceThresholds, setGovernanceDefaults } from "../src/application/governance-config.js";
import { ArchiveCleanup } from "../src/application/archive-cleanup.js";
import { defaultRunSettings, readRunSettings, saveRunSettings } from "../src/application/run-settings.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { RunGovernanceRepository } from "../src/storage/run-governance-repository.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  setGovernanceDefaults(defaultRunSettings);
  await kernel?.close();
  kernel = undefined;
});

const enabled = { ...defaultRunSettings, cleanupEnabled: true };

async function setup() {
  const k = kernel = await startTestKernel();
  const config = path.join(k.tempRoot, "config.json");
  const cleanup = new ArchiveCleanup(k.database, k.runGovernanceService, config);
  const repo = new RunRepository(k.database.connection);
  const records = new RunGovernanceRepository(k.database.connection);
  const { topic } = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: { title: "清理测试", goal: "归档保留期", workspaceRoot: k.workspaceA, preferences: {}, idempotencyKey: "cleanup-topic" },
  }));
  const archive = async (title: string) => {
    const { run } = structuredContent<{ run: { id: string } }>(await k.client.invoke({
      name: "research_create_run",
      arguments: { topicId: topic.id, runType: "change", title, goal: title, workspaceMode: "none", idempotencyKey: "cleanup-" + title },
    }));
    structuredContent(await k.client.invoke({
      name: "research_archive_run", arguments: { runId: run.id, category: "adopted", summary: title },
    }));
    const result = repo.findById(run.id)!;
    expect(result.status).toBe("archived");
    return result;
  };
  return { k, config, cleanup, repo, records, archive, topic };
}

it("默认关闭，按归档时间满 30 天清理目录与登记，收藏始终保留", async () => {
  const { k, cleanup, config, repo, archive, records, topic } = await setup();
  const kept = await archive("keep");
  repo.setFavorite(kept.id, true);
  const expired = await archive("expired");
  k.database.connection.prepare("UPDATE runs SET parent_run_id = ? WHERE id = ?").run(expired.id, kept.id);
  const due = Date.parse(expired.archivedAt!) + 30 * 86400000;
  expect(await readRunSettings(config)).toMatchObject({ cleanupEnabled: false, retentionDays: 30 });
  expect(await cleanup.sweep(new Date(due))).toEqual([]);
  await saveRunSettings(config, enabled);
  expect(await cleanup.sweep(new Date(due - 1))).toEqual([]);
  expect(await cleanup.sweep(new Date(due))).toEqual([expired.id]);
  expect(repo.findById(expired.id)).toBeUndefined();
  await expect(fs.stat(expired.directoryPath)).rejects.toMatchObject({ code: "ENOENT" });
  expect(records.listTombstones(topic.id)).toMatchObject([{ runId: expired.id }]);
  expect(await cleanup.sweep(new Date(due))).toEqual([]);
  expect(repo.findById(kept.id)?.favorite).toBe(true);
  expect(repo.findById(kept.id)?.parentRunId).toBeUndefined();
  await expect(fs.stat(kept.directoryPath)).resolves.toBeTruthy();
  repo.setFavorite(kept.id, false);
  expect(await cleanup.sweep(new Date(due))).toEqual([kept.id]);
});

it("自定保留天数，跳过导入记录和清单不符的目录，单个错误不影响其余归档", async () => {
  const { cleanup, config, k, archive, repo } = await setup();
  const imported = await archive("imported");
  const mismatch = await archive("changed");
  const ok = await archive("ok");
  k.database.connection.prepare("UPDATE runs SET sync_origin = 'imported' WHERE id = ?").run(imported.id);
  await fs.writeFile(path.join(mismatch.directoryPath, "manifest.json"), "{}");
  await saveRunSettings(config, { ...enabled, retentionDays: 2 });
  const due = new Date(Date.parse(ok.archivedAt!) + 2 * 86400000);
  expect(await cleanup.sweep(due)).toEqual([ok.id]);
  for (const kept of [imported, mismatch]) {
    expect(repo.findById(kept.id)).toBeTruthy();
    await expect(fs.stat(kept.directoryPath)).resolves.toBeTruthy();
  }
});

it("再次核对扫描期间新增的收藏，拒绝无效保留期", async () => {
  const { cleanup, config, repo, archive } = await setup();
  const run = await archive("race");
  await expect(saveRunSettings(config, { ...enabled, retentionDays: 0 })).rejects.toThrow();
  await saveRunSettings(config, enabled);
  const original = RunRepository.prototype.listExpiredArchives;
  vi.spyOn(RunRepository.prototype, "listExpiredArchives").mockImplementationOnce(function (this: RunRepository, cutoff) {
    const rows = original.call(this, cutoff);
    repo.setFavorite(run.id, true);
    return rows;
  });
  const due = new Date(Date.parse(run.archivedAt!) + 31 * 86400000);
  expect(await cleanup.sweep(due)).toEqual([]);
  expect(repo.findById(run.id)?.favorite).toBe(true);
  await fs.writeFile(config + ".runs.json", "{}");
  await expect(cleanup.sweep(due)).rejects.toThrow("自动清理已停用");
  await expect(fs.stat(run.directoryPath)).resolves.toBeTruthy();
});

it("本机设置可修改挂起和自动归档，工作区只覆盖时机，不能开启删除", async () => {
  const { k, config, cleanup, archive, repo } = await setup();
  const run = await archive("local");
  const defaults = await saveRunSettings(config, { ...defaultRunSettings, suspendAfterHours: 15, autoArchiveAfterHours: 12 });
  setGovernanceDefaults(defaults);
  const folder = path.join(k.workspaceA, ".dashbear");
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, "governance.json"), JSON.stringify({ autoArchiveAfterHours: 8, cleanupEnabled: true }));
  expect(await loadGovernanceThresholds(k.workspaceA)).toEqual({ suspendAfterHours: 15, autoArchiveAfterHours: 8 });
  expect(await cleanup.sweep(new Date(Date.parse(run.archivedAt!) + 40 * 86400000))).toEqual([]);
  expect(repo.findById(run.id)).toBeTruthy();
});

it("文件被占用后只重试已隔离的目录，原路径新内容保留", async () => {
  const { cleanup, config, archive, records, topic } = await setup();
  const run = await archive("retry");
  await saveRunSettings(config, enabled);
  const due = new Date(Date.parse(run.archivedAt!) + 31 * 86400000);
  const remove = vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("EBUSY"));
  expect(await cleanup.sweep(due)).toEqual([run.id]);
  remove.mockRestore();
  expect(records.listTombstones(topic.id)[0]?.snapshot.pendingRemoval).toBe(true);
  await fs.mkdir(run.directoryPath);
  const untouched = path.join(run.directoryPath, "new.txt");
  await fs.writeFile(untouched, "new");
  expect(await cleanup.sweep(due)).toEqual([]);
  expect(records.listTombstones(topic.id)[0]?.snapshot.pendingRemoval).toBeUndefined();
  expect(await fs.readFile(untouched, "utf8")).toBe("new");
});

it("跳过归档后被替换为目录联接的路径", async () => {
  const { cleanup, config, archive, repo, k } = await setup();
  const run = await archive("junction");
  const outside = path.join(k.tempRoot, "outside");
  await fs.rename(run.directoryPath, outside);
  await fs.symlink(outside, run.directoryPath, "junction");
  await saveRunSettings(config, enabled);
  expect(await cleanup.sweep(new Date(Date.parse(run.archivedAt!) + 31 * 86400000))).toEqual([]);
  expect(repo.findById(run.id)).toBeTruthy();
  await expect(fs.stat(path.join(outside, "run.json"))).resolves.toBeTruthy();
});
