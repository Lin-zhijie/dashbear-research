import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { discoverAgents } = require("../desktop/lib/agent-discovery.cjs");
const { createAgentConnections } = require("../desktop/lib/agent-connections.cjs");
const codex = require("../desktop/lib/codex-registration.cjs");
const { parse } = require("jsonc-parser");
const auth = { endpoint: "http://127.0.0.1:1/mcp", token: "test-only-not-a-real-key" };
let home: string;
let env: Record<string, string>;
const scan = () => discoverAgents({ home, env, platform: "win32" });
const ids = async () => (await scan()).map((item: {id: string}) => item.id);
async function add(file: string, text = "") {
  const target = path.join(home, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text);
  return target;
}
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(tmpdir(), "dashbear agents "));
  env = { PATH: path.join(home, "client bin"), APPDATA: path.join(home, "roaming"), LOCALAPPDATA: path.join(home, "local") };
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

describe("local client evidence", () => {
  it("uses the current Store package CLI for discovery and MCP even when PATH only finds config", async () => {
    await add(".codex/config.toml");
    const queryStore = vi.fn();
    const discover = () => discoverAgents({ home, env, platform: "win32", queryStore });
    const inspect = vi.spyOn(codex, "inspectCodexRegistration").mockResolvedValue({ registered: false });
    const enable = vi.spyOn(codex, "registerWithCodex").mockResolvedValue({ registered: true });
    const disable = vi.spyOn(codex, "unregisterFromCodex").mockResolvedValue({ registered: false });
    const manager = createAgentConnections(home, { discover, credentials: async () => auth,
      probe: async () => ({ ready: true }) });
    const install = async (version: string) => {
      const root = path.join("Windows Apps", "OpenAI.Codex_" + version);
      queryStore.mockResolvedValue(path.join(home, root));
      return add(path.join(root, "app/resources/codex.exe"));
    };
    const first = await install("1");
    expect((await manager.scan()).agents).toMatchObject([
      { id: "codex", kind: "switch", source: "命令行", evidence: first, registered: false },
    ]);
    expect(inspect).toHaveBeenCalledWith(home, first, expect.objectContaining(auth));
    const updated = await install("2");
    await manager.setEnabled("codex", true);
    expect(enable).toHaveBeenCalledWith(home, updated);
    inspect.mockResolvedValue({ registered: true });
    await manager.setEnabled("codex", false);
    expect(disable).toHaveBeenCalledWith(home, updated);
  });

  it("keeps explicit and PATH installs ahead of the Store and never launches the desktop GUI as a CLI", async () => {
    const root = path.join(home, "Store");
    await add("Store/app/Codex.exe");
    const config = await add(".codex/config.toml");
    const queryStore = vi.fn(async () => root);
    const discover = () => discoverAgents({ home, env, platform: "win32", queryStore });
    const local = await add("client bin/codex.cmd");
    const override = await add("other/codex.exe");
    env.DASHBEAR_CODEX_EXE = override;
    expect(await discover()).toMatchObject([{ cli: override }]);
    delete env.DASHBEAR_CODEX_EXE;
    expect(await discover()).toMatchObject([{ cli: local }]);
    expect(queryStore).not.toHaveBeenCalled();
    await fs.unlink(local);
    expect(await discover()).toMatchObject([{ source: "本机配置", evidence: config, cli: undefined }]);
    queryStore.mockRejectedValueOnce(new Error("AppX unavailable"));
    expect(await discover()).toMatchObject([{ source: "本机配置", cli: undefined }]);
    await fs.unlink(config);
    expect(await discover()).toEqual([]);
  });

  it("ignores skills, empty homes and caches, deduplicates clients and redetects installs", async () => {
    await add(".gemini/antigravity/logs/test");
    await add(".cursor/skills/a/SKILL.md");
    await add(".claude/cache/log");
    await fs.mkdir(path.join(home, ".codex"));
    expect(await ids()).toEqual([]);
    await add("client bin/claude.exe");
    await add(".claude.json", "{}");
    await add("local/Programs/MiniMax Code/MiniMax Code.exe");
    await add("local/Programs/DeepSeek Harness/DeepSeek Harness.exe");
    await add(".gemini/config/mcp_config.json", "{}");
    expect(await ids()).toEqual(["claude", "antigravity", "dsh", "mcode"]);
    const file = await add("client bin/cursor.cmd");
    expect(await ids()).toContain("cursor");
    await fs.unlink(file);
    expect(await ids()).not.toContain("cursor");
    expect((await scan()).find((a: {id: string}) => a.id === "antigravity").source).toBe("本机配置");
  });

  it("only permits changing a rediscovered switch, without running programs or exposing the token", async () => {
    await add("client bin/alma.exe");
    await add("client bin/code.cmd");
    const probe = vi.fn(async () => ({ ready: false, stage: "initialize" }));
    const ensure = vi.fn(async () => ({ ok: true }));
    const manager = createAgentConnections(home, { discover: scan, credentials: async () => auth, probe, ensure });
    const initial = await manager.scan();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(initial.agents.map((a: {kind: string}) => a.kind)).toEqual(["switch", "manual"]);
    expect(ensure).not.toHaveBeenCalled();
    await expect(manager.setEnabled("alma", true)).rejects.toThrow();
    await expect(manager.setEnabled("../other", true)).rejects.toThrow();
    await expect(manager.setEnabled("vscode", "true")).rejects.toThrow();
    await manager.setEnabled("vscode", true);
    await manager.setEnabled("vscode", true);
    const state = await manager.scan();
    expect(state.agents[0].registered).toBe(true);
    expect(state.connectivity.ready).toBe(false);
    expect(JSON.stringify(state)).not.toContain(auth.token);
    await manager.setEnabled("vscode", false);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect((await manager.scan()).agents[0].registered).toBe(false);
  });

  it.each([
    ["claude", ".claude.json", "mcpServers", "url", "http"],
    ["cursor", ".cursor/mcp.json", "mcpServers", "url", undefined],
    ["vscode", "roaming/Code/User/mcp.json", "servers", "url", "http"],
    ["opencode", ".config/opencode/opencode.jsonc", "mcp", "url", "remote"],
    ["gemini", ".gemini/settings.json", "mcpServers", "httpUrl", undefined],
    ["qwen", ".qwen/settings.json", "mcpServers", "httpUrl", undefined],
    ["copilot", ".copilot/mcp-config.json", "mcpServers", "url", "http"],
  ] as const)("round trips %s and preserves neighbouring configuration", async (id, file, key, url, type) => {
    const target = await add(file, '\uFEFF{\r\n // comment\r\n "' + key + '": { "other": { "url": "keep" } }, "theme": "light",\r\n}');
    const manager = createAgentConnections(home, { discover: scan, credentials: async () => auth,
      probe: async () => ({ ready: true }), ensure: async () => ({ ok: true }) });
    await manager.setEnabled(id, true);
    const raw = await fs.readFile(target, "utf8");
    const entry = parse(raw.slice(1))[key]["dashbear-research"];
    expect(entry[url]).toBe(auth.endpoint);
    expect(entry.type).toBe(type);
    expect(entry.headers.Authorization).toContain("DASHBEAR_KERNEL_TOKEN");
    expect(raw).not.toContain(auth.token);
    expect((await manager.scan()).agents[0].registered).toBe(true);
    await manager.setEnabled(id, false);
    const after = await fs.readFile(target, "utf8");
    expect(after).toContain("// comment");
    expect(parse(after.slice(1))).toEqual({ [key]: { other: { url: "keep" } }, theme: "light" });
  });

  it("leaves damaged, duplicate, concurrently edited and unrelated registrations untouched", async () => {
    const target = await add(".cursor/mcp.json");
    const manager = createAgentConnections(home, { discover: scan, credentials: async () => auth,
      probe: async () => ({ ready: true }), ensure: async () => {
        await fs.writeFile(target, '{"external":true}');
        return { ok: true };
      } });
    for (const raw of ['{', '{"mcpServers":{},"mcpServers":{}}', '{"mcpServers":{"dashbear-research":{"url":"other"}}}']) {
      await fs.writeFile(target, raw);
      expect((await manager.scan()).agents[0].kind).toBe("blocked");
      for (const enabled of [false, true]) await expect(manager.setEnabled("cursor", enabled)).rejects.toThrow();
      expect(await fs.readFile(target, "utf8")).toBe(raw);
    }
    await fs.writeFile(target, "{}");
    await expect(manager.setEnabled("cursor", true)).rejects.toThrow("改变");
    expect(await fs.readFile(target, "utf8")).toBe('{"external":true}');
  });
});
