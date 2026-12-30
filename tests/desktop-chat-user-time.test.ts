import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { Journal } = load("../desktop/lib/chat/journal.cjs");
const outbox = load("../desktop/lib/chat/outbox.cjs");
let root: string, j: any;
const noop = () => {};
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "chat-user-time-"));
  j = new Journal(root, noop);
});
afterEach(() => {
  j.db.close();
  rmSync(root, { recursive: true, force: true });
});

it("仅本人实际投递更新发言时间，回执与后台事件不会覆盖插话", () => {
  const s = j.create("a", root, "副课题", {}, "parallel");
  const msg = (createdAt: number, extra = {}) => j.message(s, { type: "user", text: "问", createdAt, ...extra });
  const pending = msg(10, { delivery: "stored" });
  expect(j.public(s).lastUserMessageAt).toBeUndefined();
  const sent = j.message(s, { delivery: "dispatching" }, pending);
  expect(j.public(s).lastUserMessageAt).toBe(10);
  msg(20, { steer: true, delivery: "dispatching" });
  j.message(s, { delivery: "completed" }, sent);
  msg(30, { synthetic: "resume" });
  msg(40, { internalDispatch: true });
  msg(50, { type: "assistant" });
  msg(60, { type: "tool" });
  j.message(s, { delivery: "dismissed" }, msg(70, { delivery: "stored" }));
  expect(j.public(s).lastUserMessageAt).toBe(20);
});

it("排队不计时，转为原生插话后仍能区分用户与派工", async () => {
  const s = j.create("a", root, "测试", {});
  Object.assign(s, { status: "replying", turnId: "turn", canSteer: true });
  const live = { active: () => true, flush: noop, adapter: { canSteer: () => true, steer: async () => {} } };
  const host = { j, live: new Map([[s.sessionId, live]]) };
  for (const source of ["internal", "human"]) {
    const { queuedId } = outbox.change(host, s, {
      turnId: s.turnId, action: "add", version: 0, clientOperationId: source, text: "补充",
      internalDispatch: source === "internal",
    }, noop);
    expect(j.public(s).lastUserMessageAt).toBeUndefined();
    await outbox.steer(host, s, {
      turnId: s.turnId, id: queuedId, version: s.outbox.version, clientOperationId: "steer-" + source,
    }, noop);
  }
  expect(j.public(s).lastUserMessageAt).toBeGreaterThan(0);
});

it("批量补齐旧会话，排除继承与旧版自动回报；重复列表不读消息", () => {
  const home = j.list("a", root).sessions[0];
  const s = j.session(home);
  const child = j.create("a", root, "分支", {});
  const aside = j.create("a", root, "旁问", {});
  j.create("a", root, "空会话", {});
  const add = (session: any, createdAt: number, text: string, extra = {}) =>
    j.message(session, { type: "user", createdAt, text, ...extra });
  add(s, 10, "问题");
  add(s, 20, "【子会话自动回报】执行者「甲」");
  add(s, 30, "【子会话批量回报（共 2 条）】正文");
  add(s, 40, "【子会话审批请求】执行者「甲」");
  add(child, 50, "继承", { inherited: true });
  add(aside, 60, "旁问");
  add(aside, 70, "【来自「主干」的实时插话】\n任务");
  j.db.exec("UPDATE sessions SET data=json_remove(data,'$.lastUserMessageAt')");
  j.db.close();
  j = new Journal(root, noop);
  const prepare = vi.spyOn(j.db, "prepare");
  for (let i = 0; i < 3; i++) {
    const sessions = j.list("a").sessions;
    expect(Object.fromEntries(sessions.map((row: any) => [row.title, row.lastUserMessageAt]))).toStrictEqual({
      主聊天: 10, 分支: undefined, 旁问: 60, 空会话: undefined,
    });
  }
  expect(prepare).toHaveBeenCalledTimes(6);
  expect(prepare.mock.calls.some(([sql]) => String(sql).includes("messages"))).toBe(false);
  prepare.mockRestore();
});

it("宿主区分内部投递和用户亲自发送的相同正文，重启保留来源", async () => {
  const factory = () => ({ send: async () => {}, close: noop, cancel: noop });
  const host = new Host(root, noop, factory);
  try {
    const home = (await host.call("listBotSessions", "a", root)).sessions[0];
    const text = "【子会话自动回报】执行者「甲」";
    const send = (id: string, internalDispatch: boolean) =>
      host.call("sendMessage", { ...home, text, clientOperationId: id, internalDispatch });
    await send("internal", true);
    expect(host.j.public(host.j.session(home)).lastUserMessageAt).toBeUndefined();
    await send("human", false);
    expect(host.j.public(host.j.session(home)).lastUserMessageAt).toBeGreaterThan(0);
  } finally {
    await host.close();
  }
  const restored = new Journal(path.join(root, "chat"), noop);
  try {
    expect(restored.list("a").sessions[0].lastUserMessageAt).toBeGreaterThan(0);
  } finally {
    restored.db.close();
  }
});
