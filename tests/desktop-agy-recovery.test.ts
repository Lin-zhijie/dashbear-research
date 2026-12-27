import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const { Host } = load("../desktop/lib/chat/host.cjs");
const { RpcAdapter } = load("../desktop/lib/chat/rpc-adapter.cjs");
const { invalidArgument, rejectedAgyThread } = load("../desktop/lib/chat/agy-recovery.cjs");
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "dashbear-agy-repair-"));
  const topicId = "top_repair";
  const calls: { method: string; params: any }[] = [];
  const flags = { reject: true, failStart: false, quota: false };
  let index = 0;
  const factory = (session: any, root: string, emit: Function, ask: Function) => {
    const adapter = new RpcAdapter(session, root, emit, ask);
    adapter.caps = { sessionCapabilities: { resume: {} }, loadSession: true };
    adapter.rpc = {
      async close() {},
      async call(method: string, params: any) {
        calls.push({ method, params });
        if (method === "session/new" || method === "session/resume") {
          if (flags.failStart) throw Error("prepare failed");
          return { sessionId: params.sessionId || "fresh-" + ++index, configOptions: [
            { id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Neon" }] },
            { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "high", name: "High" }] },
          ] };
        }
        if (method !== "session/prompt") throw Error("unexpected method " + method);
        if (flags.quota) throw Object.assign(Error("rate limit exceeded"), { code: 429 });
        if (flags.reject) emit({ type: "tool", id: "t", name: "核对产出", status: "completed" });
        emit({ type: "text", delta: flags.reject ? invalidArgument : "已接续" });
        return { stopReason: "end_turn" };
      },
    };
    return adapter;
  };
  let host = new Host(dir, () => {}, factory);
  cleanup.push(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  const { bot } = await host.call("listBotSessions", topicId, dir);
  const scope = { topicId, sessionId: bot.homeChatId };
  const current = () => host.j.session(scope);
  Object.assign(current(), { provider: "agy", nativeId: "old", model: "gemini-4-neon", effort: "high" });
  host.j.update(current());
  const send = async (text: string, op = randomUUID(), resume = false) => {
    const result = await host.call("sendMessage", { ...scope, text, clientOperationId: op,
      ...(resume ? { resume: { recovery: "invalid_request" } } : {}) }, dir);
    await vi.waitFor(() => expect(current().status).toBe("idle"));
    return result;
  };
  return { flags, calls, current, send, scope, get host() { return host; },
    prompts: () => calls.filter(c => c.method === "session/prompt").map(c => c.params),
    async restart() { await host.close(); host = new Host(dir, () => {}, factory); },
  };
}

it("400 后保留本地会话，用同一模型新建 ACP 上下文；不重放旧轮次、不重复投递", async () => {
  const t = await fixture();
  const failed = randomUUID();
  await t.send("核实实验结果", failed);
  expect(t.current().lastTurnFailed).toBe(true);
  expect(t.prompts()).toHaveLength(1);
  await t.restart();
  await t.send("核实实验结果", failed);
  expect(t.prompts()).toHaveLength(1);
  t.flags.reject = false;
  const retry = randomUUID();
  await t.send("", retry, true);
  await t.send("", retry, true);
  expect(t.calls.map(c => c.method)).toEqual(["session/resume", "session/prompt", "session/new", "session/prompt"]);
  expect(t.calls[2]!.params.sessionId).toBeUndefined();
  const second = t.prompts()[1];
  expect(second.sessionId).toBe("fresh-1");
  const body = second.prompt.map((b: any) => b.text).join("\n");
  expect(body).toContain("同模型故障恢复");
  expect(body).toContain("核实实验结果");
  expect(body).toContain("核对产出");
  expect(body).toContain("DashBear 桌面科研工作台");
  expect(body).not.toContain(invalidArgument);
  expect(t.current()).toMatchObject({ ...t.scope, nativeId: "fresh-1", provider: "agy", model: "gemini-4-neon", effort: "high" });
  expect(t.current().pendingHandoff).toBeUndefined();
  expect(t.current().lastTurnFailed).toBeUndefined();
  expect(t.host.j.messages(t.current()).filter((m: any) => m.type === "user")).toHaveLength(2);
  await t.restart();
  await t.send("下一步");
  expect(t.calls.at(-2)).toMatchObject({ method: "session/resume", params: { sessionId: "fresh-1" } });
  expect(JSON.stringify(t.prompts()[2])).not.toContain("同模型故障恢复");
});

it("重建启动失败时不改原生标识、不消费用户消息，可用同一操作号继续", async () => {
  const t = await fixture();
  await t.send("第一次");
  t.flags.failStart = true;
  const op = randomUUID();
  await expect(t.send("继续", op)).rejects.toThrow("prepare failed");
  expect(t.current().nativeId).toBe("old");
  expect(t.host.j.receipt(t.current(), op)).toBeNull();
  t.flags.failStart = false;
  t.flags.reject = false;
  await t.send("继续", op);
  expect(t.current().nativeId).toBe("fresh-1");
  expect(t.prompts()).toHaveLength(2);
});

it("兼容旧版错误正文，清空上下文后不回填旧历史，其他服务不重建", async () => {
  const t = await fixture();
  const s = t.current();
  s.turnId = randomUUID();
  t.host.j.message(s, { type: "assistant", text: "报错示例 " + invalidArgument, settled: true });
  expect(rejectedAgyThread(t.host.j, s)).toBeUndefined();
  t.host.j.message(s, { type: "assistant", text: invalidArgument, settled: true });
  expect(rejectedAgyThread(t.host.j, s)).toBe("old");
  expect(rejectedAgyThread(t.host.j, { ...s, provider: "codex" })).toBeUndefined();
  await t.send("/clear");
  t.flags.reject = false;
  await t.send("从头开始");
  expect(JSON.stringify(t.prompts())).not.toContain("同模型故障恢复");
  expect(JSON.stringify(t.prompts())).not.toContain(invalidArgument);
});

it("限流时旧版自动切换策略失效，保持原线路", async () => {
  const t = await fixture();
  t.host.policy.fallback = { mode: "auto", order: [{ provider: "claude", model: "other" }] };
  t.flags.quota = true;
  await t.send("查询");
  expect(t.host.j.messages(t.current()).at(-1).recovery).toBe("quota");
  expect(t.current().nativeId).toBe("old");
  expect(t.current().provider).toBe("agy");
  expect(t.prompts()).toHaveLength(1);
  expect(rejectedAgyThread(t.host.j, t.current())).toBeUndefined();
});

it("新上下文仍被拒绝时不循环重试，用户之后的 /clear 清除接续意图", async () => {
  const t = await fixture();
  await t.send("本轮是否执行");
  await t.send("继续");
  expect(t.prompts()).toHaveLength(2);
  expect(t.current().pendingHandoff?.recovery).toBe("agy");
  expect(t.host.j.messages(t.current()).at(-1)).toMatchObject({ recovery: "invalid_request", repairFailed: true });
  await t.send("/clear");
  expect(t.current().pendingHandoff).toBeUndefined();
  t.flags.reject = false;
  await t.send("新的任务");
  expect(t.prompts()).toHaveLength(3);
  expect(JSON.stringify(t.prompts()[2])).not.toContain("本轮是否执行");
});

it("正常会话沿用原生标识，不插入恢复摘要", async () => {
  const t = await fixture();
  t.flags.reject = false;
  await t.send("正常提问");
  await t.restart();
  await t.send("继续");
  expect(t.prompts().map(p => p.sessionId)).toEqual(["old", "old"]);
  expect(JSON.stringify(t.prompts())).not.toContain("同模型故障恢复");
});
