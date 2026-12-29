import { fork, execFileSync, type ChildProcess } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startTestKernel, structuredContent, type TestKernel } from "./helpers.js";

let kernel: TestKernel;
let topicId: string;
const live = new Set<ChildProcess>();
beforeEach(async () => {
  kernel = await startTestKernel();
  execFileSync("git", ["init", "-q"], { cwd: kernel.workspaceA, windowsHide: true });
  topicId = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
    name: "research_create_topic", arguments: { title: "并发合成", goal: "复验", workspaceRoot: kernel.workspaceA,
      idempotencyKey: "race-topic" },
  })).topic.id;
});
afterEach(async () => {
  await Promise.all([...live].map(async cp => { const exit = once(cp, "exit"); cp.kill(); await exit; }));
  await kernel.close();
});

interface Reply { pid: number; event: string; error?: string; id?: string; ready?: boolean; reused?: boolean }

// 每次 fork 都是新进程、新 SQLite 连接，不复用父进程中的 RunService。
function launch(mode: string, overrides: Record<string, unknown> = {}) {
  const args = { topicId, runType: "change", title: "probe", goal: "一次交付", slug: "probe", workspaceMode: "direct",
    idempotencyKey: "race-request", deliveryKey: "delivery", acceptance: [], categories: [], tags: [], nonGoals: [], ...overrides };
  const cp = fork("tests/run-creation-child.mjs", [kernel.database.databasePath, mode, JSON.stringify(args)],
    { execArgv: ["--import", "tsx"], silent: true });
  live.add(cp);
  let log = "";
  cp.stderr!.on("data", chunk => { log += chunk; });
  const event = (name: string) => new Promise<Reply>((resolve, reject) => {
    cp.on("message", (msg: Reply) => { if (msg.event === name) resolve(msg); });
    cp.once("exit", () => reject(Error("子进程未返回 " + name + " " + log)));
  });
  const exit = once(cp, "exit").then(() => live.delete(cp));
  const start = event("start"), paused = event("paused"), result = event("result");
  for (const pending of [start, paused, result]) pending.catch(() => {});
  return { cp, start, paused, result, exit };
}

function facts() {
  const db = kernel.database.connection;
  return {
    rows: db.prepare("SELECT id FROM runs WHERE topic_id=?").all(topicId),
    receipts: db.prepare("SELECT json_extract(response_json,'$.id') id FROM idempotency_records WHERE caller_id=? AND tool_name='research_create_run:v2'").all(topicId),
  };
}

it.each(["mkdir", "index"])("独立进程在 %s 暂停期不能消费预留，回滚后可重试", async mode => {
  const owner = launch(mode);
  await owner.paused;
  const root = path.join(kernel.workspaceA, "runs");
  const other = "README.md.123.456.tmp";
  // 另一写入者的临时文件必须原样保留，本次失败的临时文件不能遗留。
  if (mode === "index") await fs.writeFile(path.join(root, other), "foreign");
  const same = launch("normal");
  const alias = launch("normal", { idempotencyKey: "race-alias" });
  await Promise.all([same.start, alias.start]);
  // 只用超时测量是否提前成功。真正的放行点是 IPC，不以耗时判断落盘完成。
  const early = await Promise.race([same.result, alias.result, delay(400, null)]);
  const pending = facts();
  owner.cp.send("continue");
  const [a,b,c] = await Promise.all([owner.result, same.result, alias.result]);
  const final = facts();
  console.log(JSON.stringify({ mode, early, pending, a, b, c, final }));
  const count = kernel.database.connection.prepare("SELECT count(*) n FROM audit_events WHERE action='RUN_CREATED' AND topic_id=?").get(topicId);
  expect(count).toEqual({ n: 1 });
  expect(early).toBeNull();
  expect(pending.receipts).toEqual([]);
  if (mode === "index") {
    expect(a.error).toBe("EPERM");
    expect((await fs.readdir(root)).filter(file => file.endsWith(".tmp"))).toEqual([other]);
    expect(await fs.readFile(path.join(root, other), "utf8")).toBe("foreign");
  }
  else expect(a).toMatchObject({ ready: true, id: b.id });
  expect(b).toMatchObject({ ready: true, candidate: "direct", version: 2 });
  expect(c).toMatchObject({ ready: true, id: b.id, candidate: "direct", version: 2 });
  expect(final).toEqual({ rows: [{ id: b.id }], receipts: [{ id: b.id }, { id: b.id }] });
  expect(await launch("normal").result).toMatchObject({ reused: true, ready: true, id: b.id });
  expect(await launch("normal", { goal: "换参数" }).result).toMatchObject({ error: "IDEMPOTENCY_CONFLICT" });
});

it.each(["mkdir", "workspace"])("%s 中断后重启保留原身份，禁止半成品重放，独立交付可继续", async mode => {
  const owner = launch(mode);
  await owner.paused;
  owner.cp.kill("SIGKILL");
  await owner.exit;
  const before = facts();
  expect(before.receipts).toEqual([]);
  const report = structuredContent<{ pendingCreations: {runId: string}[] }>(await kernel.client.invoke({
    name: "research_reconcile_runs", arguments: { topicId },
  }));
  expect(report.pendingCreations.map(item => ({ id: item.runId }))).toEqual(before.rows);
  const replay = await launch("normal").result;
  const alias = await launch("normal", { idempotencyKey: "race-alias" }).result;
  console.log(JSON.stringify({ before, replay, alias, after: facts() }));
  expect(replay.error).toBe("RUN_STATUS_CONFLICT");
  expect(alias.error).toBe("RUN_STATUS_CONFLICT");
  expect(await launch("normal", { goal: "冲突" }).result).toMatchObject({ error: "IDEMPOTENCY_CONFLICT" });
  expect(facts()).toEqual(before);
  expect(await launch("normal", { deliveryKey: "other", idempotencyKey: "parallel" }).result).toMatchObject({ ready: true, reused: false });
});

it("同时到达的同键异参只成功一个，其他交付不受影响", async () => {
  const pair = await Promise.all([launch("normal").result, launch("normal", { title: "冲突" }).result,
    launch("normal", { deliveryKey: "second", idempotencyKey: "independent" }).result]);
  expect(pair.filter(item => item.error === "IDEMPOTENCY_CONFLICT")).toHaveLength(1);
  expect(new Set(pair.filter(item => item.ready).map(item => item.id)).size).toBe(2);
  expect(facts().rows).toHaveLength(2);
});

it("导航和计数不扫描目录，同课题并发完整查询共用一轮核对", async () => {
  const scan = vi.spyOn(kernel.runGovernanceService.sync, "syncTopic");
  const read = (search: string, view: "navigation" | "counts" | "full" = "navigation") => kernel.runService.list({ kind: "user-ui", id: "ui" },
    { topicId, search, limit: 80, view }, { traceId: "list", step: () => {} });
  await Promise.all(Array.from({ length: 10 }, (_, i) => read(String(i))));
  await read("统计", "counts");
  expect(scan).not.toHaveBeenCalled();
  await Promise.all(Array.from({ length: 10 }, (_, i) => read(String(i), "full")));
  expect(scan).toHaveBeenCalledTimes(1);
  await read("再查", "full");
  expect(scan).toHaveBeenCalledTimes(2);
});

// 创建者与列表使用独立连接。故意让一轮空目录扫描晚于发布才返回。
it("列表跨过发布不能写回旧的缺失结果，下一轮仍识别真实缺失和恢复", async () => {
  const owner = launch("mkdir", { workspaceMode: "none" });
  await owner.paused;
  const list = async () => structuredContent<{ total: number; items: { directoryMissing: boolean }[] }>(
    await kernel.client.invoke({ name: "research_list_runs", arguments: { topicId } }));
  expect((await list()).total).toBe(0);
  const state = () => kernel.database.connection.prepare(
    "SELECT directory_missing, directory_path FROM runs WHERE topic_id=?",
  ).get(topicId) as { directory_missing: number; directory_path: string };
  expect(state().directory_missing).toBe(0);
  const sync = kernel.runGovernanceService.sync;
  let signal!: () => void, resume!: () => void;
  const paused = new Promise<void>(resolve => { signal = resolve; });
  const released = new Promise<void>(resolve => { resume = resolve; });
  const scan = vi.spyOn(sync as unknown as { scanCandidates(): Promise<[]> }, "scanCandidates")
    .mockImplementationOnce(async () => { signal(); await released; return []; });
  const delayed = list();
  try {
    await paused;
    owner.cp.send("continue");
    const first = await owner.result;
    expect(first.ready).toBe(true);
    const dir = state().directory_path, detached = path.join(kernel.workspaceA, "detached");
    await fs.rename(dir, detached);
    resume();
    await delayed;
    expect(state().directory_missing).toBe(0);
    expect((await list()).items[0]?.directoryMissing).toBe(true);
    await expect(fs.stat(dir)).rejects.toMatchObject({ code: "ENOENT" });
    await fs.rename(detached, dir);
    expect((await list()).items[0]?.directoryMissing).toBe(false);
    expect(await launch("normal", { workspaceMode: "none", idempotencyKey: "alias" }).result)
      .toMatchObject({ id: first.id, reused: true, ready: true });
  } finally {
    resume();
    scan.mockRestore();
  }
});
