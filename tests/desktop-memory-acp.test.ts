import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const { acpSpec, acpMemory } = createRequire(import.meta.url)("../desktop/lib/chat/memory-acp.cjs");
const flash = '["deepseek-official","deepseek-v4-flash"]';
const pro = '["deepseek-official","deepseek-v4-pro"]';
const task = { provider: "dsh", model: pro, effort: "max" };
const sessionId = "new";
const fields = { cwd: "/tmp/work", prompt: "只输出 JSON", input: '{"turns":[]}' };
const option = (id: string, currentValue: string, choices: string[]) =>
  ({ id, currentValue, options: choices.map(value => ({ value })) });
const model = (value = flash) => option("model", value, [flash, pro]);
const effort = (value = "high") => option("reasoning_effort", value, ["high", "max"]);
const chunk = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

type Config = { id: string; currentValue: string; options: object[] };
function harness(config: Config[] = [model(), effort()], updates: object[] = [chunk('{"changes":'), chunk("[]}")], stopReason = "end_turn") {
  const rpc = {
    onNotification: (_method: string, _params: object) => {},
    call: vi.fn(async (method: string, params: { configId: string; value: string }): Promise<object> => {
      if (method === "initialize") return { protocolVersion: 1 };
      if (method === "session/new") return { sessionId, configOptions: config };
      if (method === "session/set_config_option") {
        config = config.map(row => row.id === params.configId ? { ...row, currentValue: params.value } : row);
        return { configOptions: config };
      }
      if (method !== "session/prompt") throw Error("unexpected method");
      rpc.onNotification("session/update", { sessionId: "other", update: chunk("ignore") });
      rpc.onNotification("session/update", { sessionId, update: { ...chunk("ignore"), sessionUpdate: "agent_thought_chunk" } });
      for (const update of updates) rpc.onNotification("session/update", { sessionId, update });
      return { stopReason };
    }),
  };
  return rpc;
}

it("isolates DSH history and disables native, programmatic and plugin tools without embedding task data", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "memory-acp-"));
  try {
    const { args } = await acpSpec({ task, cwd });
    expect(args).toEqual(["--profile", "acp", "--patch", join(cwd, "memory.patch.json")]);
    const patch = await readFile(args[3], "utf8");
    expect(patch).not.toContain("deepseek-v4-pro");
    expect(JSON.parse(patch)).toEqual(expect.arrayContaining([
      { id: "session-persistence-jsonl", config: { root: join(cwd, "sessions") } },
      { id: "tool-registry-native", config: { allow: [] } },
      ...["session-log-deepseek", "session-title-llm", "session-query-sqlite", "session-projection-cache", "tool-registry-ptc", "plugin-manager", "agent-instructions"]
        .map(id => ({ id, disabled: true })),
    ]));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it.each([pro, '["deepseek-official", "deepseek-v4-pro"]', "deepseek-v4-pro"])("sends only confirmed DSH ID and effort before data for %s", async id => {
  const rpc = harness();
  await expect(acpMemory({ rpc, ...fields, task: { ...task, model: id } })).resolves.toBe('{"changes":[]}');
  expect(rpc.call.mock.calls).toEqual([
    ["initialize", expect.objectContaining({ protocolVersion: 1, clientCapabilities: {} })],
    ["session/new", { cwd: fields.cwd, mcpServers: [] }],
    ["session/set_config_option", { sessionId, configId: "model", value: pro }],
    ["session/set_config_option", { sessionId, configId: "reasoning_effort", value: "max" }],
    ["session/prompt", { sessionId, prompt: [{ type: "text", text: fields.prompt + "\n\n" + fields.input }] }],
  ]);
});

it.each([
  ["mcode", "permissionMode", "bypassPermissions", "--no-ptc"],
  ["agy", "mode", "auto", "--sandbox"],
])("resets %s auto-approval while retaining the default model", async (provider, key, mode, flag) => {
  const spec = await acpSpec({ task: { provider }, cwd: fields.cwd });
  expect(spec.args).toContain(flag);
  const rpc = harness([model(), option(key, mode, ["default", mode])]);
  await acpMemory({ rpc, ...fields, task: { provider } });
  expect(rpc.call.mock.calls.slice(2, -1)).toEqual([
    ["session/set_config_option", { sessionId, configId: key, value: "default" }],
  ]);
});

it("uses OpenCode's grouped catalog with global denial and no external plugins", async () => {
  const target = { provider: "opencode", model: "vendor/model", effort: "high" };
  const spec = await acpSpec({ task: target, cwd: fields.cwd });
  expect(spec.args).toEqual(["acp", "--pure"]);
  expect(JSON.parse(spec.env.OPENCODE_CONFIG_CONTENT).agent.title.disable).toBe(true);
  expect(JSON.parse(spec.env.OPENCODE_PERMISSION)).toEqual({ "*": "deny" });
  const rpc = harness([{ id: "model", currentValue: "old", options: [
    { group: "vendor", options: [{ value: target.model }] },
  ] }, option("effort", "default", ["default", "high"])]);
  await acpMemory({ rpc, ...fields, task: target });
  expect(rpc.call.mock.calls.slice(2, -1).map(([, params]) => params.value)).toEqual(["vendor/model", "high"]);
});

it("rejects ambiguous DSH aliases before sending any data", async () => {
  const rpc = harness([option("model", flash, [flash, pro, '["another","deepseek-v4-pro"]'])]);
  await expect(acpMemory({ rpc, ...fields, task: { ...task, model: "deepseek-v4-pro" } })).rejects.toThrow(/同名/);
  expect(rpc.call).toHaveBeenCalledTimes(2);
});

it("refuses missing permissions or unconfirmed automatic mode before sending the prompt", async () => {
  for (const provider of ["mcode", "agy"]) {
    const rpc = harness();
    await expect(acpMemory({ rpc, ...fields, task: { provider } })).rejects.toThrow(/配置/);
    expect(rpc.call).toHaveBeenCalledTimes(2);
  }
  const configOptions = [model(), option("mode", "auto", ["auto", "default"])];
  const rpc = harness();
  rpc.call.mockResolvedValueOnce({ protocolVersion: 1 })
    .mockResolvedValueOnce({ sessionId, configOptions })
    .mockResolvedValueOnce({ configOptions });
  await expect(acpMemory({ rpc, ...fields, task: { provider: "agy" } })).rejects.toThrow(/未确认/);
  expect(rpc.call).toHaveBeenCalledTimes(3);
});

it("requires a fresh effort list after changing model and refuses a fallback in the effort reply", async () => {
  for (const reply of [[model(pro), option("reasoning_effort", "high", ["high"])], [model(pro), effort()]]) {
    const rpc = harness();
    rpc.call.mockResolvedValueOnce({ protocolVersion: 1 })
      .mockResolvedValueOnce({ sessionId, configOptions: [model(), effort()] })
      .mockResolvedValueOnce({ configOptions: reply })
      .mockResolvedValueOnce({ configOptions: [model(), effort("max")] });
    await expect(acpMemory({ rpc, ...fields, task })).rejects.toThrow(/模型|推理强度/);
    expect(rpc.call.mock.calls.map(([method]) => method)).not.toContain("session/prompt");
  }
});

it.each([
  [{ sessionUpdate: "tool_call" }, "end_turn"],
  [{ sessionUpdate: "tool_call_update" }, "end_turn"],
  [{ sessionUpdate: "config_option_update", configOptions: [model(), effort("max")] }, "end_turn"],
  [chunk(""), "cancelled"],
])("fails on unsafe or incomplete updates %o, %s", async (update, stopReason) => {
  const rpc = harness(undefined, [chunk('{"changes":[]}'), update], stopReason);
  await expect(acpMemory({ rpc, ...fields, task })).rejects.toThrow();
});
