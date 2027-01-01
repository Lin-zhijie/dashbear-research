import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, expect, it, vi } from "vitest";
import { startTestKernel, TOKEN_A, TOKEN_UI, type TestKernel } from "./helpers.js";

const require = createRequire(import.meta.url);
const { discoverAgents } = require("../desktop/lib/agent-discovery.cjs");
const { createAgentConnections } = require("../desktop/lib/agent-connections.cjs");
let kernel: TestKernel | undefined;
let client: Client | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await client?.close();
  await kernel?.close();
});

it.each([
  ["alma", ".config/alma/mcp.json", "legacy"],
  ["claude-desktop", "local/Claude-Data/claude_pzs8sxrjxfjjc/claude_desktop_config.json", "2026-07-28"],
] as const)("runs the saved %s command against an isolated kernel (%s, %s)", async (id, file, version) => {
  kernel = await startTestKernel();
  const home = path.join(kernel.tempRoot, "MCP 连接");
  const target = path.join(home, file);
  const original = { other: "保留", mcpServers: { existing: { command: "preserve" } } };
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(original));
  const config = path.join(home, "kernel.json");
  vi.stubEnv("DASHBEAR_KERNEL_CONFIG", config);
  vi.stubEnv("DASHBEAR_NODE_EXE", process.execPath);
  await fs.writeFile(config, JSON.stringify({
    host: "127.0.0.1", port: kernel.running.port,
    callers: [{ kind: "user-ui", token: "invalid-ui-token" }, { kind: "external-agent", token: TOKEN_A }],
  }));
  const discover = () => discoverAgents({ home, platform: "win32", env: {
    LOCALAPPDATA: path.join(home, "local"), APPDATA: path.join(home, "roaming"),
  } });
  const ensure = vi.fn();
  const manager = createAgentConnections(home, { discover, ensure, probe: async () => ({ ready: true }) });
  expect((await manager.scan()).agents).toMatchObject([{ id, kind: "switch", registered: false }]);
  await manager.setEnabled(id, true);
  const raw = await fs.readFile(target, "utf8");
  expect(raw).not.toContain(TOKEN_A);
  expect(raw).not.toContain(TOKEN_UI);
  expect(ensure).not.toHaveBeenCalled();
  const entry = JSON.parse(raw).mcpServers["dashbear-research"];
  expect(entry.args).toEqual([expect.stringMatching(/mcp-stdio\.cjs$/), config, target]);
  const transport = new StdioClientTransport({ ...entry, stderr: "pipe", cwd: home });
  let errors = "";
  transport.stderr?.on("data", data => { errors += data; });
  client = new Client({ name: "desktop-mcp-test", version: "1.0.0" }, {
    versionNegotiation: { mode: version === "legacy" ? "legacy" : { pin: version } },
  });
  await client.connect(transport);
  const tools = await client.listTools();
  expect(tools.tools.map(tool => tool.name)).toContain("research_list_topics");
  const result = await client.callTool({ name: "research_list_topics", arguments: {} });
  expect(result.isError).not.toBe(true);
  expect(result.content).not.toHaveLength(0);
  await manager.setEnabled(id, false);
  expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual(original);
  await expect(client.listTools()).rejects.toThrow();
  expect(errors).not.toContain(TOKEN_A);
}, 15000);

it("can call the local kernel with the saved Cascade HTTP settings after environment expansion", async () => {
  kernel = await startTestKernel();
  const home = kernel.tempRoot;
  const env = { APPDATA: path.join(home, "roaming") };
  const target = path.join(env.APPDATA, "devin/mcp_config.json");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, '{"mcpServers":{}}');
  const auth = { endpoint: kernel.running.endpoint, token: TOKEN_A };
  let token = "";
  const manager = createAgentConnections(home, {
    discover: () => discoverAgents({ home, platform: "win32", env }),
    credentials: async () => auth,
    ensure: async (value: string) => { token = value; return { ok: true }; },
  });
  await manager.setEnabled("windsurf", true);
  const raw = await fs.readFile(target, "utf8");
  expect(raw).not.toContain(TOKEN_A);
  const entry = JSON.parse(raw).mcpServers["dashbear-research"];
  const authorization = entry.headers.Authorization.replace("${env:DASHBEAR_KERNEL_TOKEN}", token);
  client = new Client({ name: "cascade-http-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(entry.serverUrl), {
    requestInit: { headers: { Authorization: authorization } },
  }));
  const result = await client.callTool({ name: "research_list_topics", arguments: {} });
  expect(result.isError).not.toBe(true);
  expect(result.content).not.toHaveLength(0);
  await manager.setEnabled("windsurf", false);
  expect(JSON.parse(await fs.readFile(target, "utf8"))).toEqual({ mcpServers: {} });
}, 15000);
