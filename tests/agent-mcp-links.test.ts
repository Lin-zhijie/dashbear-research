import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const dsh = require("../desktop/lib/dsh-registration.cjs");
const mcode = require("../desktop/lib/mcode-registration.cjs");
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
  it("没有配置文件时报告未登记且不创建文件", async () => {
    const state = await mcode.inspectMcodeRegistration();
    expect(state.registered).toBe(false);
    expect(state.configPath).toBe(path.join(tempRoot, "mcp.json"));
    expect(await exists(state.configPath)).toBe(false);
  });

  it("片段写入当前内核 token 且不写任何文件", async () => {
    const prepared = await mcode.prepareMcodeRegistration();
    expect(prepared.ok).toBe(true);
    expect(prepared.snippet).toContain("Bearer " + TOKEN);
    expect(prepared.snippet).not.toContain("${");
    expect(await exists(mcode.configPath())).toBe(false);
  });

  it("已登记但请求头仍是占位符时报告待修正", async () => {
    await fs.writeFile(mcode.configPath(), JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          type: "streamable-http",
          url: ENDPOINT,
          headers: { Authorization: "Bearer ${DASHBEAR_KERNEL_TOKEN}" },
          enabled: true,
        },
      },
    }, null, 2), "utf8");
    const state = await mcode.inspectMcodeRegistration();
    expect(state.registered).toBe(true);
    expect(state.headerState).toBe("placeholder");
    expect(state.message).toContain("Invalid Bearer token");
  });

  it("请求头是当前内核 token 时不报告待修正", async () => {
    await fs.writeFile(mcode.configPath(), JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          type: "streamable-http",
          url: ENDPOINT,
          headers: { Authorization: "Bearer " + TOKEN },
          enabled: true,
        },
      },
    }, null, 2), "utf8");
    const state = await mcode.inspectMcodeRegistration();
    expect(state.registered).toBe(true);
    expect(state.headerState).toBe("token");
    expect(state.message).not.toContain("Invalid Bearer token");
  });

  it("读取已登记且启用的同名服务", async () => {
    await fs.writeFile(mcode.configPath(), JSON.stringify({
      mcpServers: {
        "dashbear-research": {
          type: "streamable-http",
          url: ENDPOINT,
          headers: { Authorization: "Bearer ${DASHBEAR_KERNEL_TOKEN}" },
          enabled: true,
        },
      },
    }, null, 2), "utf8");
    const state = await mcode.inspectMcodeRegistration();
    expect(state.registered).toBe(true);
  });

  it("端点不一致或停用时不算已登记", async () => {
    await fs.writeFile(mcode.configPath(), JSON.stringify({
      mcpServers: {
        "dashbear-research": { type: "streamable-http", url: "http://127.0.0.1:2/mcp", enabled: true },
      },
    }, null, 2), "utf8");
    expect((await mcode.inspectMcodeRegistration()).registered).toBe(false);
    await fs.writeFile(mcode.configPath(), JSON.stringify({
      mcpServers: {
        "dashbear-research": { type: "streamable-http", url: ENDPOINT, enabled: false },
      },
    }, null, 2), "utf8");
    expect((await mcode.inspectMcodeRegistration()).registered).toBe(false);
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