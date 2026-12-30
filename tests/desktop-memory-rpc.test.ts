import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const transport: {
  invocation(provider: string, dir: string): Promise<unknown>;
  connect(spec: any, dir: string, frame: (event: any) => void, end: (error: Error) => void): unknown;
} = load("../desktop/lib/chat/transport.cjs");
const { runMemoryCli } = load("../desktop/lib/chat/memory-cli.cjs");
const proposal = { changes: [{ op: "add", ref: "1", text: "标明原始单位" }] };
const input = {
  dir: "config", model: "demo", effort: "high", kind: "extract", addition: "保留单位",
  items: [], turns: [{ id: "1", user: "测试材料", assistant: "明白" }],
};
const sessionId = "isolated";
const mcodeHome = join(tmpdir(), "mock-mcode-home");
const close = vi.fn(async () => {});
const answer = vi.fn();
const calls: Array<{ method: string; params: any }> = [];
let cwd: string;
let captured: any;
let notify: (frame: any) => void;
let onExit: (error: Error) => void;
let pending: Promise<void>;
let mode: "ok" | "hang" | "bad-source" | "not-isolated" | "request";

beforeEach(() => {
  mode = "ok";
  calls.length = 0;
  vi.stubEnv("DASHBEAR_KERNEL_TOKEN", "not-for-the-model");
  vi.stubEnv("NODE_OPTIONS", "--no-warnings");
  vi.spyOn(transport, "invocation").mockImplementation(async (provider: string) => ({
    file: "fake", prefix: provider === "mcode" ? ["cli.js"] : provider === "dsh" ? ["--expose-internals", "dsh.js"] : [],
    env: { ELECTRON_RUN_AS_NODE: "1", TOKEN: "private", MINIMAX_DATA_DIR: mcodeHome },
  }));
  pending = new Promise(resolve => {
    vi.spyOn(transport, "connect").mockImplementation((spec: any, dir: string, frame: typeof notify, end: typeof onExit) => {
      cwd = dir;
      captured = spec;
      notify = frame;
      onExit = end;
      const call = async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "initialize") return { protocolVersion: 1 };
        if (method === "config/read") return { config: { mcp_servers: { "dashbear-research": {} } } };
        if (method === "thread/start") return {
          thread: { id: sessionId, ephemeral: true }, approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false },
          model: "demo", isolatedDynamicTools: mode !== "not-isolated", instructionSources: [],
        };
        if (method === "session/new") {
          if (spec.args.includes("--patch")) {
            const patch = JSON.parse(readFileSync(spec.args.at(-1), "utf8"));
            expect(patch).toContainEqual({ id: "tool-registry-native", config: { allow: [] } });
          }
          const option = (id: string, value: string) => ({ id, currentValue: value, options: [{ value }] });
          return { sessionId, configOptions: [
            option("model", "demo"), option("reasoning_effort", "high"),
            option("mode", "default"), option("permissionMode", "default"),
          ] };
        }
        if (mode === "request") frame({ method: "session/request_permission", id: 0, params: {} });
        if (mode === "hang" || mode === "request") {
          resolve();
          return new Promise(() => {});
        }
        const text = JSON.stringify(mode === "ok" ? proposal : { changes: [{ ...proposal.changes[0], ref: "invalid" }] });
        if (method === "turn/start") {
          const id = "turn";
          frame({ method: "item/completed", params: { threadId: sessionId, turnId: id, item: { type: "agentMessage", text } } });
          frame({ method: "turn/completed", params: { threadId: sessionId, turn: { id, status: "completed" } } });
          return { turn: { id } };
        }
        if (method !== "session/prompt") throw Error("Unexpected request");
        frame({ method: "session/update", params: { sessionId, update: {
          sessionUpdate: "agent_message_chunk", content: { type: "text", text },
        } } });
        return { stopReason: "end_turn" };
      };
      return { call, close, answer, notify: vi.fn() };
    });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it.each(["codex", "dsh", "opencode", "agy", "mcode"])("%s 独立进程接受统一提案，只通过协议传入正文", async provider => {
  const result = await runMemoryCli({ ...input, provider });
  expect(result).toEqual(proposal.changes);
  expect(captured.env.TOKEN).toBeUndefined();
  expect(captured.env.DASHBEAR_KERNEL_TOKEN).toBeUndefined();
  expect(captured.env.NODE_OPTIONS).toBeUndefined();
  expect(captured.args.join(" ")).not.toContain("测试材料");
  expect(JSON.stringify(calls.slice(0, -1))).not.toContain("测试材料");
  expect(JSON.stringify(calls.at(-1))).toContain("测试材料");
  expect(JSON.stringify(calls.at(-1))).toContain("保留单位");
  expect(captured.env.ELECTRON_RUN_AS_NODE).toBe(provider === "dsh" ? "1" : undefined);
  if (provider === "mcode") {
    expect(captured.args[0]).toBe("cli.js");
    expect(captured.env.MCODE_DISABLE_TELEMETRY).toBe("1");
    expect(captured.env.MINIMAX_DATA_DIR).toBe(mcodeHome);
    expect(captured.env.MAVIS_DATA_DIR).toBe(mcodeHome);
  }
  if (provider === "dsh") expect(captured.args.slice(0, 2)).toEqual(["--expose-internals", "dsh.js"]);
  if (provider === "opencode") expect(JSON.parse(captured.env.OPENCODE_PERMISSION)["*"]).toBe("deny");
  expect(existsSync(cwd)).toBe(false);
  expect(close).toHaveBeenCalledOnce();
});

it("隔离回执缺失时拒绝发送，禁止静默改走其他线路", async () => {
  mode = "not-isolated";
  await expect(runMemoryCli({ ...input, provider: "codex" })).rejects.toMatchObject({ memoryHint: expect.stringContaining("隔离") });
  expect(JSON.stringify(calls)).not.toContain("测试材料");
  expect(transport.invocation).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it.each(["codex", "dsh"])("%s 返回伪造出处时统一拒绝", async provider => {
  mode = "bad-source";
  await expect(runMemoryCli({ ...input, provider })).rejects.toThrow("提案");
});

it.each(["审批", "工具", "超时", "取消", "断线"])("后台%s时拒绝等待中的任务，释放临时目录和连接", async reason => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mode = reason === "审批" ? "request" : "hang";
  const controller = new AbortController();
  const result = expect(runMemoryCli({ ...input, provider: "dsh", signal: controller.signal })).rejects.toThrow(
    reason === "审批" ? "权限" : reason === "工具" ? "工具" : reason === "断线" ? "中断" : reason,
  );
  await pending;
  if (reason === "工具") notify({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call" } } });
  if (reason === "取消") controller.abort();
  if (reason === "超时") vi.advanceTimersByTime(90000);
  if (reason === "断线") onExit(Error("private error"));
  await result;
  if (reason === "审批") expect(answer).toHaveBeenCalledWith(0, null, expect.objectContaining({ code: -32601 }));
  expect(close).toHaveBeenCalledOnce();
  expect(existsSync(cwd)).toBe(false);
});
