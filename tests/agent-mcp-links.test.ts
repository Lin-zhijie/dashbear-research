import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const dsh = require("../desktop/lib/dsh-registration.cjs");
const { createAgentConnections } = require("../desktop/lib/agent-connections.cjs");
const { discoverAgents } = require("../desktop/lib/agent-discovery.cjs");
const antigravity = require("../desktop/lib/antigravity-registration.cjs");

const TOKEN = "agent-links-test-token";
const ENDPOINT = "http://127.0.0.1:1/mcp";
let tempRoot: string;
let savedEnv: Record<string, string | undefined>;

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(process.env, key);
    return;
  }
  process.env[key] = value;
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(() => true, () => false);
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-agent-links-"));
  savedEnv = {
    DASHBEAR_KERNEL_CONFIG: process.env.DASHBEAR_KERNEL_CONFIG,
    DASHBEAR_DSH_HOME: process.env.DASHBEAR_DSH_HOME,
    DASHBEAR_MCODE_MCP_CONFIG: process.env.DASHBEAR_MCODE_MCP_CONFIG,
    DASHBEAR_ANTIGRAVITY_MCP_CONFIG: process.env.DASHBEAR_ANTIGRAVITY_MCP_CONFIG,
    DASHBEAR_KERNEL_TOKEN: process.env.DASHBEAR_KERNEL_TOKEN,
  };
  await fs.writeFile(path.join(tempRoot, "config.json"), JSON.stringify({
    host: "127.0.0.1",
    port: 1,
    callers: [{ token: TOKEN, callerId: "agent-links-test", kind: "external-agent" }],
  }, null, 2), "utf8");
  process.env.DASHBEAR_KERNEL_CONFIG = path.join(tempRoot, "config.json");
  process.env.DASHBEAR_DSH_HOME = path.join(tempRoot, "dsh-home");
  process.env.DASHBEAR_MCODE_MCP_CONFIG = path.join(tempRoot, "mcp.json");
  process.env.DASHBEAR_ANTIGRAVITY_MCP_CONFIG = path.join(tempRoot, "gemini-config", "mcp_config.json");
  // 预置共享 token 环境变量，测试不得写入真实用户环境变量。
  process.env.DASHBEAR_KERNEL_TOKEN = TOKEN;
});

afterEach(async () => {
  for (const [key, value] of Object.entries(savedEnv)) restoreEnv(key, value);
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe("DeepSeek Harness MCP 登记", () => {
  it("断开后保留用户注释和其他 CLI 共用的环境变量", async () => {
    const patch = dsh.patchPath();
    await fs.mkdir(path.dirname(patch), { recursive: true });
    await fs.writeFile(patch, "# keep this note\n");
    await dsh.registerWithDsh();
    await dsh.unregisterFromDsh();
    expect(await fs.readFile(patch, "utf8")).toBe("# keep this note\n");
    expect(process.env.DASHBEAR_KERNEL_TOKEN).toBe(TOKEN);
  });

  it("未登记时只报告状态，不创建文件", async () => {
    const state = await dsh.inspectDshRegistration();
    expect(state.registered).toBe(false);
    expect(state.patchPath).toBe(path.join(tempRoot, "dsh-home", "cordis.patch.yml"));
    expect(await exists(state.patchPath)).toBe(false);
  });

  it("登记写入标记区块且不写明文 token，重复登记保持幂等", async () => {
    const first = await dsh.registerWithDsh();
    expect(first.registered).toBe(true);
    const content = await fs.readFile(first.patchPath, "utf8");
    expect(content).toContain("id: dashbear-research-kernel");
    expect(content).toContain("serverName: dashbear");
    expect(content).toContain("url: " + ENDPOINT);
    expect(content).toContain("process.env.DASHBEAR_KERNEL_TOKEN");
    expect(content).not.toContain(TOKEN);
    const second = await dsh.registerWithDsh();
    expect(second.registered).toBe(true);
    const again = await fs.readFile(first.patchPath, "utf8");
    expect(again.split("dashbear-research-kernel (DashBear").length - 1).toBe(1);
  });

  it("移除只删除管理台区块并保留其他用户 patch", async () => {
    const patch = dsh.patchPath();
    await fs.mkdir(path.dirname(patch), { recursive: true });
    await fs.writeFile(patch, "# user patch\n- id: ui-chat\n  name: \"@deepseek-ai/dsh-client-ui-chat\"\n", "utf8");
    await dsh.registerWithDsh();
    const removed = await dsh.unregisterFromDsh();
    expect(removed.ok).toBe(true);
    const rest = await fs.readFile(patch, "utf8");
    expect(rest).toContain("ui-chat");
    expect(rest).not.toContain("dashbear-research-kernel");
  });

  it("只有管理台区块时移除会删除文件", async () => {
    await dsh.registerWithDsh();
    const removed = await dsh.unregisterFromDsh();
    expect(removed.ok).toBe(true);
    expect(await exists(dsh.patchPath())).toBe(false);
  });

  it("拒绝改写用户手工写入的同 id 条目", async () => {
    const patch = dsh.patchPath();
    await fs.mkdir(path.dirname(patch), { recursive: true });
    const manual = "- insert:\n    - id: dashbear-research-kernel\n      name: '@deepseek-ai/dsh-mcp-client'\n";
    await fs.writeFile(patch, manual, "utf8");
    const result = await dsh.registerWithDsh();
    expect(result.ok).toBe(false);
    expect(result.foreign).toBe(true);
    expect(await fs.readFile(patch, "utf8")).toBe(manual);
  });
});

describe("MiniMax Code MCP 接入", () => {
  const id = "dashbear-research";
  const entry = {
    type: "streamable-http", url: ENDPOINT, enabled: true,
    headers: { Authorization: "Bearer " + TOKEN }, description: "DashBear 科研内核",
  };
  const target = () => process.env.DASHBEAR_MCODE_MCP_CONFIG!;
  const raw = () => fs.readFile(target(), "utf8");
  const config = async () => JSON.parse(await raw());
  const document = (server: unknown) => JSON.stringify({ mcpServers: { [id]: server } });
  const ensure = vi.fn();
  const probe = vi.fn(async () => ({ ready: false }));
  const manager = createAgentConnections("", {
    discover: () => discoverAgents({ home: tempRoot, platform: "win32", env: {
      PATH: tempRoot, DASHBEAR_MCODE_MCP_CONFIG: target(),
    } }),
    probe, ensure,
  });
  const toggle = (value: boolean) => manager.setEnabled("mcode", value);
  const scan = async () => {
    const result = await manager.scan();
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    return result.agents.find((a: { id: string }) => a.id === "mcode");
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    await fs.writeFile(path.join(tempRoot, "mcode.cmd"), "");
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("检测只读，显式开启后写入本机凭据，重复切换幂等且不改环境变量", async () => {
    expect(await scan()).toMatchObject({ kind: "switch", registered: false, config: target() });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(await exists(target())).toBe(false);
    await toggle(true);
    expect(await config()).toEqual({ mcpServers: { [id]: entry } });
    const write = vi.spyOn(fs, "writeFile");
    await toggle(true);
    expect(write).not.toHaveBeenCalled();
    expect(await scan()).toMatchObject({ kind: "switch", registered: true, needsHeader: false });
    await toggle(false);
    expect(await raw()).not.toContain(TOKEN);
    expect((await config()).mcpServers).toEqual({});
    await toggle(false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("识别客户端保存过的片段，重启用已停用条目，解绑只移除自己的配置", async () => {
    const other = { custom: 1, mcpServers: { other: { command: "keep", args: ["--flag"] } } };
    const saved = { ...entry, configured: true, builtin: false };
    for (const enabled of [true, false]) {
      await fs.writeFile(target(), JSON.stringify({ ...other, mcpServers: { ...other.mcpServers, [id]: { ...saved, enabled } } }));
      expect(await scan()).toMatchObject({ kind: "switch", registered: enabled });
      if (!enabled) await toggle(true);
      expect((await config()).mcpServers[id].enabled).toBe(true);
      await toggle(false);
      expect(await config()).toEqual(other);
    }
  });

  it.each([
    { ...entry, description: undefined, headers: { authorization: "Bearer ${DASHBEAR_KERNEL_TOKEN}" } },
    { ...entry, headers: { Authorization: "Bearer expired" } },
    { ...entry, headers: undefined },
  ])("旧凭据可主动更新或直接解绑", async saved => {
    const original = document(saved);
    await fs.writeFile(target(), original);
    expect(await scan()).toMatchObject({ kind: "switch", registered: true, needsHeader: true });
    expect(await raw()).toBe(original);
    await toggle(true);
    expect((await config()).mcpServers[id]).toEqual(entry);
    expect((await scan()).needsHeader).toBe(false);
    await fs.writeFile(target(), original);
    await toggle(false);
    expect((await config()).mcpServers).toEqual({});
  });

  it("保留损坏、重复、归属不明或手工扩展的配置", async () => {
    for (const text of [
      "{", "[]", '{"mcpServers":null}', '{"mcpServers":{},}', '{"mcpServers":{},"mcpServers":{}}',
      document(null), document({ ...entry, url: "https://other.test/mcp" }),
      document({ ...entry, builtin: true }), document({ ...entry, type: "stdio" }),
      document({ ...entry, description: "用户配置" }), document({ ...entry, timeout: 123 }),
      document({ ...entry, headers: { ...entry.headers, "X-Custom": "keep" } }),
      document({ ...entry, headers: { Authorization: "Basic other" } }),
      document({ ...entry, description: undefined, headers: { Authorization: "Bearer other" } }),
      document(entry).replace('"url":', '"url":"other","url":'),
      document(entry).replace('"Authorization":', '"Authorization":"other","Authorization":'),
    ]) {
      await fs.writeFile(target(), text);
      expect((await scan()).kind).toBe("blocked");
      for (const enabled of [false, true]) await expect(toggle(enabled)).rejects.toThrow();
      expect(await raw()).toBe(text);
    }
  });

  it("写入前 MiniMax 改动文件时保留对方内容并清理临时文件", async () => {
    await fs.writeFile(target(), "{}");
    const write = fs.writeFile;
    vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
      await write(...args);
      await write(target(), '{"external":true}');
    });
    await expect(toggle(true)).rejects.toThrow("改变");
    expect(await config()).toEqual({ external: true });
    expect((await fs.readdir(tempRoot)).some(name => name.endsWith(".tmp"))).toBe(false);
  });
});

describe("Antigravity MCP 接入", () => {
  it("配置文件不存在或为空白时报告未登记，不创建文件", async () => {
    const missing = await antigravity.inspectAntigravityRegistration();
    expect(missing.registered).toBe(false);
    expect(missing.configPath).toBe(path.join(tempRoot, "gemini-config", "mcp_config.json"));
    expect(await exists(missing.configPath)).toBe(false);

    await fs.mkdir(path.dirname(missing.configPath), { recursive: true });
    await fs.writeFile(missing.configPath, "", "utf8");
    const empty = await antigravity.inspectAntigravityRegistration();
    expect(empty.registered).toBe(false);
    expect(empty.message).not.toContain("无法解析");
  });

  it("接入仅写入 dashbear-research 并保留其他服务器与顶级字段，重复接入幂等", async () => {
    const target = antigravity.configPath();
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify({
      customTopLevel: true,
      mcpServers: {
        "other-server": { command: "other-mcp", args: ["--stdio"] },
      },
    }, null, 2), "utf8");

    const first = await antigravity.registerWithAntigravity();
    expect(first.registered).toBe(true);
    expect(first.headerState).toBe("token");
    const parsed = JSON.parse(await fs.readFile(target, "utf8"));
    expect(parsed.customTopLevel).toBe(true);
    expect(parsed.mcpServers["other-server"]).toEqual({ command: "other-mcp", args: ["--stdio"] });
    expect(parsed.mcpServers["dashbear-research"]).toEqual({
      url: ENDPOINT,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });

    const beforeSecond = await fs.readFile(target, "utf8");
    const second = await antigravity.registerWithAntigravity();
    expect(second.registered).toBe(true);
    expect(second.headerState).toBe("token");
    expect(await fs.readFile(target, "utf8")).toBe(beforeSecond);
  });

  it("移除仅删除 dashbear-research 并保留其他服务器，重复移除幂等", async () => {
    const target = antigravity.configPath();
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify({
      customTopLevel: "keep",
      mcpServers: {
        "other-server": { url: "https://example.com/mcp" },
      },
    }, null, 2), "utf8");

    await antigravity.registerWithAntigravity();
    const removed = await antigravity.unregisterFromAntigravity();
    expect(removed.ok).toBe(true);
    expect(removed.registered).toBe(false);
    const parsed = JSON.parse(await fs.readFile(target, "utf8"));
    expect(parsed.customTopLevel).toBe("keep");
    expect(parsed.mcpServers["other-server"]).toEqual({ url: "https://example.com/mcp" });
    expect(parsed.mcpServers["dashbear-research"]).toBeUndefined();

    const again = await antigravity.unregisterFromAntigravity();
    expect(again.ok).toBe(true);
    expect(again.registered).toBe(false);
  });

  it("兼容 serverUrl 字段，并区分 disabled、端点不一致与请求头待修正", async () => {
    const target = antigravity.configPath();
    await fs.mkdir(path.dirname(target), { recursive: true });

    await fs.writeFile(target, JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          serverUrl: ENDPOINT,
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    }, null, 2), "utf8");
    const legacy = await antigravity.inspectAntigravityRegistration();
    expect(legacy.registered).toBe(true);
    expect(legacy.headerState).toBe("token");

    await fs.writeFile(target, JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          url: ENDPOINT,
          headers: { Authorization: "Bearer ${DASHBEAR_KERNEL_TOKEN}" },
        },
      },
    }, null, 2), "utf8");
    const placeholder = await antigravity.inspectAntigravityRegistration();
    expect(placeholder.registered).toBe(true);
    expect(placeholder.headerState).toBe("placeholder");
    expect(placeholder.ok).toBe(false);
    expect(placeholder.message).toContain("Invalid Bearer token");

    await fs.writeFile(target, JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          url: ENDPOINT,
          headers: { Authorization: "Bearer wrong-token" },
        },
      },
    }, null, 2), "utf8");
    const mismatch = await antigravity.inspectAntigravityRegistration();
    expect(mismatch.registered).toBe(true);
    expect(mismatch.headerState).toBe("mismatch");
    expect(mismatch.ok).toBe(false);

    await fs.writeFile(target, JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          url: ENDPOINT,
          headers: { Authorization: `Bearer ${TOKEN}` },
          disabled: true,
        },
      },
    }, null, 2), "utf8");
    expect((await antigravity.inspectAntigravityRegistration()).registered).toBe(false);

    await fs.writeFile(target, JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          url: "http://127.0.0.1:2/mcp",
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    }, null, 2), "utf8");
    expect((await antigravity.inspectAntigravityRegistration()).registered).toBe(false);
  });

  it("配置文件 JSON 非法时检查报错，接入与移除都拒绝覆盖原文件", async () => {
    const target = antigravity.configPath();
    await fs.mkdir(path.dirname(target), { recursive: true });
    const broken = "{ invalid json";
    await fs.writeFile(target, broken, "utf8");

    const inspected = await antigravity.inspectAntigravityRegistration();
    expect(inspected.registered).toBe(false);
    expect(inspected.message).toContain("无法解析");

    const reg = await antigravity.registerWithAntigravity();
    expect(reg.ok).toBe(false);
    expect(await fs.readFile(target, "utf8")).toBe(broken);

    const unreg = await antigravity.unregisterFromAntigravity();
    expect(unreg.ok).toBe(false);
    expect(await fs.readFile(target, "utf8")).toBe(broken);
  });
});
