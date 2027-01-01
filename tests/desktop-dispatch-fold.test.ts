import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dispatchLayout } from "../desktop/renderer-src/views/conversation/work.js";
import type { ChatSnapshot } from "../desktop/renderer-src/chat-types.js";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const outbox = load("../desktop/lib/chat/outbox.cjs");
const cat = { models: [{ id: "codex-pro", label: "codex-pro" }], commands: [], workModes: ["default", "plan"] };
const held = new Map<string, (text: string) => void>();
const prompts: string[] = [];
const topicId = "top_test";
let dir: string, host: any, home: string;
const scope = () => ({ topicId, sessionId: home });
const parent = () => host.j.session(scope());
const snapshot = (): ChatSnapshot => host.j.snapshot(parent());
const layout = () => dispatchLayout(snapshot().messages);
const send = (text: string) => host.call("sendMessage", { ...scope(), text, clientOperationId: randomUUID() }, dir);
async function steer(text: string) {
  const live = host.live.get(home);
  live.adapter.canSteer = () => true;
  live.adapter.steer = async () => {};
  live.event({ type: "steerable" });
  const receipt = await host.call("steerMessage", {
    ...scope(), turnId: parent().turnId, text, clientOperationId: randomUUID(),
  }, dir);
  expect(receipt).toMatchObject({ steer: true, delivery: "completed" });
}
async function until(ready: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (ready()) return;
    await delay(10);
  }
  throw Error("等待模拟会话超时");
}
async function finish(id: string | undefined, text: string) {
  if (!id) throw Error("缺少测试会话");
  await until(() => held.has(id));
  const resolve = held.get(id)!;
  held.delete(id);
  resolve(text);
  await until(() => host.j.session({ topicId, sessionId: id }).status === "idle" || held.has(id));
}
async function dispatch(n: number) {
  const tasks: string[] = [];
  for (let i = 0; i < n; i++) {
    const item = await host.dispatchWorker(parent(), {
      roleId: "general", title: "核对 " + prompts.length + "-" + i, task: "核对 " + i, idempotencyKey: randomUUID(),
    });
    tasks.push(item.sessionId);
  }
  await until(() => tasks.every(id => held.has(id)));
  return tasks;
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "dispatch-fold-"));
  prompts.length = 0;
  host = new Host(dir, () => {}, (s: any, _: string, emit: Function) => ({
    catalog: cat, discover: async () => cat, close() {},
    async send(text: string) {
      if (s.sessionId === home) prompts.push(text);
      const final = await new Promise<string>(resolve => held.set(s.sessionId, resolve));
      emit({ type: "text", final });
    },
  }));
  const { bot } = await host.call("listBotSessions", topicId, dir);
  home = bot.homeChatId;
  await send("请并行核对");
});
afterEach(async () => {
  if (!host.closed) await host.close();
  held.clear();
  rmSync(dir, { recursive: true, force: true });
});

it.each(["错峰", "集中", "先一后九"])("十个执行者%s回报，首答与总结在外，仅总结产生一次未读", async pattern => {
  const kids = await dispatch(10);
  if (pattern !== "集中") await finish(home, "首答");
  for (const [i, id] of kids.entries()) {
    await finish(id, "结果 " + i);
    if (pattern === "错峰" && i < 9) {
      await finish(home, "中间核对 " + i);
      expect(snapshot().session.unread).toBe(0);
      expect(layout().batches[0]?.state).toBe("running");
      expect(layout().rows.map(m => m.text)).toEqual(["请并行核对", "首答"]);
    }
    if (pattern === "先一后九" && !i) await until(() => held.has(home));
  }
  if (pattern !== "错峰") {
    const n = pattern === "集中" ? 10 : 9;
    await until(() => parent().reportQueue?.length === n);
    expect(snapshot().session.reportQueue?.every(r => r.dispatchId === layout().batches[0]?.messages[0]?.id)).toBe(true);
    await finish(home, pattern === "集中" ? "首答" : "中间核对");
  }
  await finish(home, "最终报告");
  expect(prompts).toHaveLength(pattern === "错峰" ? 11 : pattern === "集中" ? 2 : 3);
  expect(prompts.at(-1)).toContain("本批回报已收齐");
  const { rows, batches } = layout();
  expect(rows.map(m => m.text)).toEqual(["请并行核对", "首答", "最终报告"]);
  expect(rows.at(-1)?.dispatch?.kind).toBe("final");
  expect(batches).toHaveLength(1);
  expect(batches[0]?.state).toBe("completed");
  expect(batches[0]?.messages.filter(m => m.dispatchedSessionId)).toHaveLength(10);
  expect(batches[0]?.messages.filter(m => m.internalDispatch)).toHaveLength(prompts.length - 1);
  expect(snapshot().session.unread).toBe(1);
  expect(snapshot().session.preview).toBe("最终报告");
});

it("核验中推送决策，外层保留问题和用户回复，收齐才完成", async () => {
  const [a,b] = await dispatch(2);
  await finish(home, "开始核对");
  await finish(a, "需要决策");
  await until(() => held.has(home));
  host.askUserDecision(parent(), { title: "请拍板", question: "选哪一项", options: [] });
  await finish(home, "选项说明");
  expect(layout().batches[0]?.state).toBe("waiting");
  expect(layout().rows.some(m => m.decision?.state === "pending")).toBe(true);
  expect(layout().rows.at(-1)?.text).toBe("选项说明");
  await send("我选甲");
  await finish(home, "已记录");
  await finish(b, "后续结果");
  await finish(home, "合并报告");
  expect(layout().batches).toHaveLength(1);
  expect(layout().batches[0]?.state).toBe("completed");
  expect(layout().rows.slice(-3).map(m => m.text)).toEqual(["我选甲", "已记录", "合并报告"]);
});

async function enableExperience() {
  const bg = await host.call("readBackgroundAgent");
  const cfg = await host.call("configureBackgroundAgent", { version: bg.version, target: { provider: "agy", model: "", effort: "" } });
  await host.call("configureExperience", { enabled: true, version: cfg.experience.version, backgroundVersion: cfg.version });
}

it("首答、追问和收齐各增强一次；折叠交接不触发，切页重读不多发请求", async () => {
  await finish(home, "准备完毕");
  const read = () => host.call("readSuggestions", scope(), dir);
  await enableExperience();
  const requests: any[] = [];
  host.memory.runCli = async (task: any) => {
    requests.push({ kind: task.kind, turns: task.turns, history: task.history });
    const turn = task.turns[0];
    if (requests.length !== 2) task.onSuggestion([{ kind: "verify", text: "核验" + turn.assistant }]);
    return [{ op: "add", text: "记录" + turn.assistant, ref: turn.id }];
  };
  const drain = () => until(() => !host.memory.task && !host.memory.soon && !host.memory.topics.get(topicId)?.data.q.refs.length);
  const image = await host.call("uploadAttachment", { ...scope(), name: "私有图.png", mime: "image/png", bytes: new Uint8Array([1, 2, 3]) }, dir);
  await host.call("sendMessage", { ...scope(), text: "", attachmentIds: [image.id], clientOperationId: randomUUID() }, dir);
  const [a, b] = await dispatch(2);
  expect(requests).toHaveLength(0);
  await finish(home, "首答");
  await drain();
  const first = await read();
  expect(first?.suggestions[0].text).toBe("核验首答");
  expect(snapshot().session.activeDispatches).toHaveLength(1);
  await finish(a, "内部原始交付");
  await finish(home, "内部复查？");
  await drain();
  expect(requests).toHaveLength(1);
  expect(await read()).toEqual(first);
  await send("现在到哪一步了");
  expect(await read()).toBeNull();
  await finish(home, "还在等第二组");
  await drain();
  const pending = await read();
  expect(pending?.suggestions).toHaveLength(1);
  await host.call("dismissSuggestions", { ...scope(), turnId: first.turnId }, dir);
  expect(await read()).toEqual(pending);
  await host.call("dismissSuggestions", { ...scope(), turnId: pending.turnId }, dir);
  expect(await read()).toBeNull();
  await finish(b, "内部交付二");
  await finish(home, "最终报告");
  await drain();
  expect((await read())?.suggestions[0].text).toBe("核验最终报告");
  expect(snapshot().session.activeDispatches).toEqual([]);
  expect(requests.map(r => r.turns[0].assistant)).toEqual(["首答", "还在等第二组", "最终报告"]);
  expect(requests.every(r => r.kind === "enhance" && r.turns.length === 1)).toBe(true);
  expect(JSON.stringify(requests)).not.toMatch(/内部原始交付|内部交付二|内部复查|私有图|子会话自动回报/);
  const memory = await host.call("readTopicMemory", { topicId }, dir);
  expect(memory.items.map((m: any) => m.text)).toEqual(expect.arrayContaining(["记录首答", "记录还在等第二组", "记录最终报告"]));
  expect(JSON.stringify(host.memory.topics.get(topicId).data)).not.toContain("核验最终报告");
});

it("用户另起任务，早先回报和交错批次不会归入新问题", async () => {
  const [a,b] = await dispatch(2);
  await finish(home, "首答一");
  await send("另一个任务");
  const [c] = await dispatch(1);
  await finish(a, "A");
  await finish(c, "C");
  await until(() => parent().reportQueue?.length === 2);
  await finish(home, "首答二");
  await finish(home, "核验 A");
  await finish(home, "总结二");
  await finish(b, "B");
  await finish(home, "总结一");
  expect(layout().rows.map(m => m.text)).toEqual(["请并行核对", "首答一", "另一个任务", "首答二", "总结二", "总结一"]);
  expect(layout().batches.map(b => b.state)).toEqual(["completed", "completed"]);
  expect(layout().batches.map(b => b.messages.filter(m => m.internalDispatch).length)).toEqual([2,1]);
});

it("原执行者返工时不提前汇报，用户另起新任务续派时新建一批", async () => {
  const [sessionId] = await dispatch(1);
  await finish(home, "首答");
  await finish(sessionId, "初稿");
  await until(() => held.has(home));
  await host.steerWorker(parent(), { sessionId, message: "再核对" });
  await finish(home, "退回修改");
  expect(layout().batches[0]?.state).toBe("running");
  expect(layout().rows.at(-1)?.text).toBe("首答");
  await finish(sessionId, "终稿");
  await finish(home, "已验收");
  expect(layout().batches).toHaveLength(1);
  expect(layout().batches[0]?.state).toBe("completed");
  await send("另做一件");
  await host.steerWorker(parent(), { sessionId, message: "核对另一组" });
  await finish(home, "新任务首答");
  await finish(sessionId, "完成");
  await finish(home, "新任务总结");
  expect(layout().batches.map(b => b.state)).toEqual(["completed", "completed"]);
});

it("不依赖窗口里有首条派工通知，跨页和重开仍能识别同一批并找到最终答复", async () => {
  const [id] = await dispatch(1);
  await finish(home, "首答");
  await finish(id, "子会话结果");
  await until(() => held.has(home));
  const j = host.j;
  const anchor = layout().batches[0]!.id;
  j.transaction(() => {
    for (let i = 0; i < 260; i++) j.message(parent(), { type: "assistant", text: "过程 " + i });
  });
  expect(snapshot().earlier).toBe(true);
  expect(snapshot().session.activeDispatches?.map(m => m.id)).toEqual([anchor]);
  expect(layout().batches[0]).toMatchObject({ id: anchor, state: "running" });
  await finish(home, "最终报告");
  const { Journal } = load("../desktop/lib/chat/journal.cjs");
  await host.close();
  const reload = new Journal(join(dir, "chat"), () => {});
  try {
    const s = reload.session(scope());
    const tail = dispatchLayout(reload.snapshot(s).messages);
    expect(tail.rows.map(m => m.text)).toEqual(["最终报告"]);
    expect(tail.batches[0]?.state).toBe("completed");
    const [around] = reload.find(s, "过程 140");
    const middle = dispatchLayout(reload.history(s, { around }).messages);
    expect(middle.batches[0]).toMatchObject({ id: anchor, state: "completed" });
  } finally {
    reload.db.close();
  }
});

it("末次核验只发决策卡时等待用户，不误报完成或中断", async () => {
  const [a] = await dispatch(1);
  await finish(home, "首答");
  await finish(a, "结果");
  await until(() => held.has(home));
  host.askUserDecision(parent(), { title: "选择", question: "保留哪份", options: [] });
  await finish(home, "");
  expect(layout().batches[0]?.state).toBe("waiting");
  expect(layout().rows.at(-1)?.decision?.state).toBe("pending");
  await send("第一份");
  await finish(home, "最终汇报");
  expect(layout().rows.at(-1)?.dispatch?.kind).toBe("final");
  expect(layout().batches[0]?.state).toBe("completed");
});

it("回报中自然语言请示外显，最终报告包含带参数的链接时照常完成", async () => {
  const [a,b] = await dispatch(2);
  await finish(home, "首答");
  await finish(a, "结果");
  await finish(home, "需要您确认范围");
  expect(layout().rows.at(-1)?.dispatch?.kind).toBe("attention");
  await finish(b, "结果");
  await finish(home, "核对结束，详见 [链接](https://example.org/?a=1)");
  expect(layout().rows.at(-1)?.dispatch?.kind).toBe("final");
  expect(layout().batches[0]?.state).toBe("completed");
});

it("派工中的内部疑问和引用不打扰用户，后续真人问答和多段最终报告留在主聊天", async () => {
  const [a, b] = await dispatch(2);
  await finish(home, "已分两组核对，先看哪些结果？");
  await finish(a, "第一组");
  await finish(home, "执行者问“需要确认字段吗？” 已代答。第二组核完了吗？");
  expect(layout().rows.map(m => m.text)).toEqual(["请并行核对", "已分两组核对，先看哪些结果？"]);
  expect(snapshot().session.unread).toBe(0);
  await send("先告诉我第一组的结论");
  await finish(home, "第一组没有缺失");
  await finish(b, "第二组");
  await until(() => held.has(home));
  const live = host.live.get(home);
  live.event({ type: "text", key: "inspection", final: "内部核验" });
  live.event({ type: "tool", id: "check", name: "检查", status: "completed" });
  live.event({ type: "text", key: "note", phase: "commentary", final: "合并结果" });
  live.event({ type: "text", key: "first", phase: "final_answer", final: "两组都已核对" });
  live.event({ type: "text", key: "last", phase: "final_answer", final: "未发现异常，还有疑问吗？" });
  await finish(home, "");
  const { rows, batches } = layout();
  expect(rows.map(m => m.text)).toEqual([
    "请并行核对", "已分两组核对，先看哪些结果？", "先告诉我第一组的结论", "第一组没有缺失",
    "两组都已核对", "未发现异常，还有疑问吗？",
  ]);
  expect(rows.slice(-2).map(m => m.dispatch?.kind)).toEqual(["final", "final"]);
  expect(batches[0]?.messages.filter(m => m.type === "assistant").map(m => m.text)).toEqual([
    "执行者问“需要确认字段吗？” 已代答。第二组核完了吗？", "内部核验", "合并结果",
  ]);
});

it.each([true, false])("轮内真人插话分隔内部交接，复用消息编号也不会覆盖或提升旧正文（有新答复=%s）", async replied => {
  const [a, b] = await dispatch(2);
  await finish(home, "首答");
  await enableExperience();
  const users: string[] = [];
  host.memory.runCli = async (task: any) => {
    users.push(task.turns[0].user);
    return [];
  };
  await finish(a, "第一组");
  await until(() => held.has(home));
  const live = host.live.get(home);
  live.event({ type: "text", key: "shared", final: "内部交接" });
  await steer("先报进展");
  if (replied) {
    live.event({ type: "text", key: "shared", delta: "第一组已完成" });
    live.event({ type: "text", key: "more", final: "还在等第二组" });
  }
  await finish(home, "");
  expect(layout().rows.map(m => m.text)).toEqual([
    "请并行核对", "首答", "先报进展", ...(replied ? ["第一组已完成", "还在等第二组"] : []),
  ]);
  expect(layout().batches[0]?.messages.filter(m => m.type === "assistant").map(m => m.text)).toEqual(["内部交接"]);
  await finish(b, "第二组");
  await until(() => held.has(home));
  await steer("请一句话总结");
  await finish(home, "最终结论");
  await until(() => !host.memory.task && !host.memory.soon && !host.memory.topics.get(topicId)?.data.q.refs.length);
  expect(users).toEqual([...(replied ? ["先报进展"] : []), "请一句话总结"]);
  expect(layout().rows.slice(-2).map(m => m.text)).toEqual(["请一句话总结", "最终结论"]);
  expect(layout().rows.at(-1)?.dispatch?.kind).toBe("final");
});

it("人工停止及缺少汇报不会显示派工已完成", async () => {
  const [a] = await dispatch(1);
  await finish(home, "首答");
  await host.live.get(a).close("stopped");
  expect(layout().batches[0]?.state).toBe("interrupted");
  await send("另查一件");
  const [b] = await dispatch(1);
  await finish(home, "新任务首答");
  await finish(b, "结果");
  await finish(home, "");
  expect(layout().batches.at(-1)?.state).toBe("interrupted");
  expect(layout().rows.at(-1)?.text).toContain("尚未收到完整汇报");
});

it("单次至多交接 32 项，超出数量的回报不被丢弃", async () => {
  const s: any = { status: "replying" };
  const sizes: number[] = [];
  const stub = {
    j: { transaction: (f: Function) => f(), update: vi.fn() },
    send: async (_: any, d: any) => {
      sizes.push(d.reportIds.length);
      outbox.takeReport(s, d.reportIds);
    },
  };
  for (let i = 0; i < 33; i++)
    outbox.enqueueReport(stub, s, { id: "r"+i, sourceSessionId: "w"+i, kind: i ? "report" : "approval", text: "result" });
  expect(s.reportQueue[0].kind).toBe("approval");
  s.status = "idle";
  await outbox.advance(stub, s);
  await outbox.advance(stub, s);
  expect(sizes).toEqual([32, 1]);
});
