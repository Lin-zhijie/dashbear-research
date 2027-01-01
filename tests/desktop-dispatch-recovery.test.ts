import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { dispatchLayout } from "../desktop/renderer-src/views/conversation/work.js";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const dispatch = load("../desktop/lib/chat/dispatch.cjs");
const topicId = "top_recovery";

// 按真实票据写入崩溃前的执行快照。新宿主重开同一 SQLite，仅替换模型连接。
async function restart(count = 1) {
  const dir = mkdtempSync(join(tmpdir(), "dispatch-recovery-"));
  const frames: any[] = [];
  const sends: string[] = [];
  const held = new Map<string, (text: string) => void>();
  const prepare = vi.fn(async (_id: string) => {});
  const open = () => new Host(dir, (frame: any) => frames.push(frame), (s: any, _: string, emit: Function) => ({
    prepare: () => prepare(s.sessionId),
    async send() {
      sends.push(s.sessionId);
      const final = await new Promise<string>(resolve => held.set(s.sessionId, resolve));
      emit({ type: "text", final });
    },
    close() {},
  }));
  let host = open();
  onTestFinished(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { bot } = await host.call("listBotSessions", topicId, dir);
  const home = bot.homeChatId;
  const session = (sessionId: string) => host.j.session({ topicId, sessionId });
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const child = host.j.create(topicId, dir, "核对" + i, {
      provider: "codex", roleId: "general", parentSessionId: home, reportToParent: true,
    });
    Object.assign(child, { turnId: randomUUID(), workerState: "running", status: "replying" });
    dispatch.assign(host, session(home), child);
    ids.push(child.sessionId);
  }
  const tickets = structuredClone(session(home).dispatchOpen);
  dispatch.finish(host, session(home), { text: "已派工" });
  host.j.save(session(home));
  await host.close();
  host = open();
  frames.length = 0;
  const parent = session(home);
  const snapshot = () => host.j.snapshot(parent);
  const batch = () => dispatchLayout(snapshot().messages).batches[0]!;
  const resume = () => host.call("resumeInterruptedWorkers", {}, dir);
  async function finish(id: string) {
    await vi.waitFor(() => expect(held.has(id)).toBe(true));
    held.get(id)!("结果");
    held.delete(id);
    await vi.waitFor(() => expect(session(id).status).toBe("idle"));
  }
  expect(batch().state).toBe("interrupted");
  expect(parent.dispatchOpen).toBeUndefined();
  return { host, dir, home, parent, ids, tickets, session, snapshot, batch, resume, finish, frames, sends, prepare };
}

it("批量恢复先等待连接，快执行者不能提前交付总结，原批次只在最后一次回报后收齐", async () => {
  const { home, parent, ids, tickets, batch, snapshot, resume, finish, frames, sends, prepare } = await restart(2);
  const fast = ids[0]!, slow = ids[1]!;
  let unlock!: () => void;
  const gate = new Promise<void>(resolve => { unlock = resolve; });
  prepare.mockImplementation(async id => { if (id === slow) await gate; });
  try {
    expect((await resume()).count).toBe(2);
    expect((await resume()).count).toBe(0);
    await vi.waitFor(() => expect(sends).toEqual([fast]));
    expect(parent.dispatchOpen).toEqual(tickets);
    expect(batch()).toMatchObject({ id: tickets[fast].id, state: "running" });
    expect(snapshot().session.activeDispatches).toHaveLength(1);
    expect(frames.some(f => f.sessionId === home && f.session?.activeDispatches?.[0]?.id === tickets[fast].id)).toBe(true);
    await finish(fast);
    await finish(home);
    expect(batch().state).toBe("running");
    expect(parent.dispatchOpen).toEqual({ [slow]: tickets[slow] });
  } finally {
    unlock();
  }
  await finish(slow);
  await finish(home);
  expect(batch().state).toBe("completed");
  expect(batch().messages.filter(m => m.dispatch?.kind === "assignment")).toHaveLength(2);
  expect(snapshot().session.activeDispatches).toHaveLength(0);
  expect(snapshot().messages.at(-1).dispatch.kind).toBe("final");
  expect(sends).toEqual([fast, home, slow, home]);
});

it("手动继续也接回原派工，兼容已在运行但父级未更新的旧版数据", async () => {
  const { host, dir, parent, ids, tickets, batch, resume, sends } = await restart();
  const sessionId = ids[0]!;
  await host.call("sendMessage", { topicId, sessionId, resume: "restart", clientOperationId: randomUUID() }, dir);
  expect(batch().state).toBe("running");
  expect(parent.dispatchOpen).toEqual(tickets);
  const anchor = batch().messages[0]!;
  delete parent.dispatchOpen;
  host.j.message(parent, { dispatch: { ...anchor.dispatch, state: "interrupted" } }, anchor);
  expect((await resume()).count).toBe(0);
  expect(batch().state).toBe("running");
  expect(parent.dispatchOpen).toEqual(tickets);
  expect(sends).toEqual([sessionId]);
});

it("恢复启动失败不显示运行，清除预留票据后能手动继续", async () => {
  const { host, dir, parent, ids, prepare, batch, resume, session, frames, sends } = await restart();
  prepare.mockRejectedValueOnce(Error("连接未就绪"));
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await resume();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("恢复派工启动失败", "连接未就绪"));
    expect(session(ids[0]!).workerState).toBe("failed");
    expect(parent.dispatchOpen).toBeUndefined();
    expect(batch().state).toBe("interrupted");
    expect(frames.some(f => f.session?.activeDispatches?.length)).toBe(false);
    expect(sends).toHaveLength(0);
    await host.call("sendMessage", { topicId, sessionId: ids[0], resume: "restart", clientOperationId: randomUUID() }, dir);
    expect(batch().state).toBe("running");
    expect(sends).toEqual(ids);
  } finally {
    error.mockRestore();
  }
});

it("同批部分恢复时仍展示正在执行的任务，失败未解决前不能结批", async () => {
  const { host, home, ids, dir, prepare, batch, resume, sends, finish } = await restart(2);
  const [started, failed] = ids as [string, string];
  prepare.mockImplementation(async id => { if (id === failed) throw Error("连接失败"); });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await resume();
    await vi.waitFor(() => expect(sends).toEqual([started]));
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("恢复派工启动失败", "连接失败"));
    expect(batch().state).toBe("running");
    await finish(started);
    await finish(home);
    expect(batch().state).toBe("interrupted");
    prepare.mockImplementation(async () => {});
    await host.call("sendMessage", { topicId, sessionId: failed, resume: "restart", clientOperationId: randomUUID() }, dir);
    expect(batch().state).toBe("running");
    await finish(failed);
    await finish(home);
    expect(batch().state).toBe("completed");
  } finally {
    error.mockRestore();
  }
});

it.each(["已完成", "已归档", "新票据"])("%s 的派工不接受旧恢复请求", async condition => {
  const { host, parent, ids, tickets, batch, resume, session, sends } = await restart();
  const id = ids[0]!;
  if (condition === "已归档") {
    session(id).archived = true;
    host.j.save(session(id));
  } else if (condition === "已完成") {
    const anchor = batch().messages[0]!;
    host.j.message(parent, { dispatch: { ...anchor.dispatch, state: "completed" } }, anchor);
  } else {
    parent.dispatchOpen = { [id]: { id: tickets[id].id, ticket: randomUUID() } };
    host.j.save(parent);
  }
  const before = structuredClone(parent.dispatchOpen);
  expect((await resume()).count).toBe(0);
  expect(parent.dispatchOpen).toEqual(before);
  expect(batch().state).toBe(condition === "已完成" ? "completed" : "interrupted");
  expect(sends).toHaveLength(0);
});
