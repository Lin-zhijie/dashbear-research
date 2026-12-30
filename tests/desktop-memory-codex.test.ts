import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";

const { codexMemory } = createRequire(import.meta.url)("../desktop/lib/chat/memory-codex.cjs");
const task = { model: "gpt-6.3-astra", effort: "high", kind: "extract" };
const input = '{"turns":[{"user":"private-data"}]}';
const session = {
  model: task.model, isolatedDynamicTools: true, instructionSources: [],
  thread: { id: "thread", ephemeral: true },
  approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false },
};
const turn = { id: "turn", status: "completed", error: null };
const finalItem = { type: "agentMessage", phase: "final_answer", text: '{"changes":[]}' };
type Event = [string, object];
const message = (item: object): Event => ["item/completed", { threadId: "thread", turnId: "turn", item }];
const finish = (overrides = {}): Event => ["turn/completed", { threadId: "thread", turn: { ...turn, ...overrides } }];
const events: Event[] = [message(finalItem), finish()];

function harness(overrides = {}, notifications = events) {
  const rpc = {
    notify: vi.fn(),
    onNotification: (_method: string, _params: object) => {},
    call: vi.fn(async (method: string, _params: object) => {
      if (method === "config/read") return { config: { mcp_servers: { dashbear: {} } } };
      if (method === "initialize") return {};
      if (method === "thread/start") return { ...session, ...overrides };
      if (method !== "turn/start") throw Error("unexpected method");
      // 模拟同一个 stdout 分片中紧邻回执的通知。
      for (const event of notifications) rpc.onNotification(...event);
      return { turn: { id: "turn", status: "inProgress" } };
    }),
  };
  return { rpc, run: (settings = task) => codexMemory({ rpc, task: settings, input, cwd: "tmp", prompt: "rules" }) };
}

it("opens a tool-free temporary Codex thread before sending input and binds early notifications to the acknowledged turn", async () => {
  const { rpc, run } = harness({}, [
    ["turn/started", { threadId: "thread", turn: { id: "turn" } }],
    message({ type: "reasoning" }),
    message({ ...finalItem, phase: "commentary", text: "ignore" }),
    ...events,
  ]);
  await expect(run()).resolves.toBe(finalItem.text);
  expect(rpc.notify).toHaveBeenCalledWith("initialized");
  expect(rpc.call.mock.calls).toMatchObject([
    ["initialize", { capabilities: { experimentalApi: true } }],
    ["config/read", { cwd: "tmp" }],
    ["thread/start", {
      cwd: "tmp", model: task.model, ephemeral: true, isolatedDynamicTools: true, dynamicTools: [],
      environments: [], baseInstructions: expect.any(String), developerInstructions: "rules",
      allowProviderModelFallback: false, sandbox: "read-only", approvalPolicy: "never",
      config: { web_search: "disabled", mcp_servers: { dashbear: { enabled: false } } },
    }],
    ["turn/start", {
      threadId: "thread", effort: task.effort, input: [{ type: "text", text: input }],
      outputSchema: { additionalProperties: false, properties: { changes: { items: {
        required: ["op", "ref", "text"], additionalProperties: false, properties: { op: { enum: ["add"] } },
      } } } },
    }],
  ]);
  expect(JSON.stringify(rpc.call.mock.calls.slice(0, 2))).not.toContain("private-data");
});

it("uses CLI defaults and accepts a single unphased final answer after turn/start", async () => {
  const { rpc, run } = harness({}, []);
  const result = run({ kind: "tidy", model: "", effort: "" });
  await new Promise(resolve => setImmediate(resolve));
  expect(rpc.call.mock.calls[2]?.[1]).not.toHaveProperty("model");
  const params = rpc.call.mock.calls[3]?.[1];
  expect(params).not.toHaveProperty("effort");
  expect(params).toMatchObject({ outputSchema: { properties: { changes: { items: { anyOf: [
    { required: ["op", "id", "text"], properties: { op: { enum: ["edit"] } } },
    { required: ["op", "id"], properties: { op: { enum: ["archive"] } } },
  ] } } } } });
  rpc.onNotification(...message({ ...finalItem, phase: null }));
  rpc.onNotification(...finish());
  await expect(result).resolves.toBe(finalItem.text);
});

it.each([
  { isolatedDynamicTools: undefined }, { isolatedDynamicTools: false }, { instructionSources: ["AGENTS.md"] },
  { thread: { id: "thread", ephemeral: false } }, { thread: { ephemeral: true } },
  { model: "fallback" }, { approvalPolicy: "on-request" }, { sandbox: { type: "readOnly" } },
  { sandbox: { type: "readOnly", networkAccess: true } }, { sandbox: { type: "workspaceWrite", networkAccess: false } },
])("withholds memory input on unconfirmed Codex settings %j", async overrides => {
  const { rpc, run } = harness(overrides);
  await expect(run()).rejects.toThrow("未发送记忆材料");
  expect(rpc.call.mock.calls.map(([method]) => method)).toEqual(["initialize", "config/read", "thread/start"]);
  expect(JSON.stringify(rpc.call.mock.calls)).not.toContain("private-data");
});

const invalid: Record<string, Event[]> = {
  "other thread": [["item/completed", { threadId: "other", turnId: "turn", item: finalItem }], ...events],
  "other turn": [message(finalItem), finish({ id: "other" })],
  "unconfirmed turn": [["item/completed", { threadId: "thread", turnId: "other", item: finalItem }], finish({ id: "other" })],
  "tool use": [message({ type: "commandExecution" }), ...events],
  "model fallback": [["model/rerouted", {}], ...events],
  "error notification": [["error", {}], ...events],
  "interrupted": [message(finalItem), finish({ status: "interrupted" })],
  "failed": [message(finalItem), finish({ error: { message: "private-data" } })],
  "commentary only": [message({ ...finalItem, phase: "commentary" }), finish()],
  "duplicate answer": [message(finalItem), ...events],
  "empty answer": [message({ ...finalItem, text: " " }), finish()],
  "premature completion": [finish(), ...events],
};
it.each(Object.entries(invalid))("rejects %s", async (_, notifications) => {
  await expect(harness({}, notifications).run()).rejects.toThrow(/Codex/);
});
