// 从真实插件发行目录验证会话级发现、投递和工具分流。临时配置不接入用户的模型账号。
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { tsImport } from "tsx/esm/api";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const pluginPaths = process.argv.slice(2).map((p) => path.resolve(p));
assert(pluginPaths.length, "请提供至少一个插件目录");
const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-expert-"));
process.env.DASHBEAR_KERNEL_CONFIG = path.join(root, "config.json");
for (const domain of ["LITERATURE", "DIAGRAM", "NEWS"])
  process.env[`DASHBEAR_${domain}_GUIDANCE_OVERRIDES_PATH`] = path.join(root, domain + ".json");
const { startTestKernel, TOKEN_A, structuredContent } = await tsImport("../tests/helpers.ts", import.meta.url);
const { Host } = require("../desktop/lib/chat/host.cjs");
const { instructions } = require("../desktop/lib/chat/bot-context.cjs");
const { roleTools } = require("../desktop/lib/chat/role-tools.cjs");
const plugins = require("../desktop/lib/plugins.cjs");
let kernel, topicId, cwd, core;
const host = new Host(
  root,
  () => {},
  (s, dir, emit) => {
    let client, tools;
    return {
      async prepare() {
        assert(instructions(s).includes(topicId));
        assert.equal(s.guidance.topicRoot, cwd);
        assert.equal(s.guidance.residentRoot, path.join(cwd, s.guidance.workspaceDir));
        assert(!s.cwd.startsWith(cwd));
        tools = await roleTools(s);
        client = new Client({ name: "smoke", version: "1.0.0" });
        await client.connect(new StdioClientTransport(tools.servers.dashbear_role));
      },
      async send() {
        s.onGuidance("developerInstructions");
        const { tools: menu } = await client.listTools();
        const g = s.guidance;
        const name = g.bootstrapTool.split("(")[0];
        assert(menu.some((t) => t.name === name));
        const expected = JSON.parse(await fs.readFile(path.join(g.pluginRoot, "dashbear-plugin.json"), "utf8"));
        assert.deepEqual(menu.filter(t => t.name.startsWith("research_")).map(t => t.name), core);
        assert(menu.every(t => core.includes(t.name) || expected.layer1.tools.includes(t.name)));
        const reply = await client.callTool({ name, arguments: { category: "bootstrap" } });
        const data = reply.structuredContent || JSON.parse(reply.content[0].text);
        assert(!reply.isError);
        assert(data.philosophy);
        const runs = await client.callTool({ name: "research_list_runs", arguments: { topicId } });
        assert.deepEqual(structuredContent(runs).items, []);
        console.log(
          g.id,
          menu.map((t) => t.name),
          Object.keys(data),
        );
        emit({ type: "text", delta: "ok" });
      },
      async close() {
        try {
          await client?.close();
        } finally {
          tools?.close();
        }
      },
    };
  },
);
try {
  kernel = await startTestKernel();
  cwd = kernel.workspaceA;
  core = (await kernel.client.listTools()).tools.map(t => t.name);
  await fs.writeFile(process.env.DASHBEAR_KERNEL_CONFIG, JSON.stringify({
    port: kernel.running.port, plugins: { paths: pluginPaths },
    callers: [{ token: TOKEN_A, kind: "external-agent" }],
  }));
  topicId = structuredContent(await kernel.client.invoke({
    name: "research_create_topic",
    arguments: { title: "专家会话测试", goal: "验证本域工具", workspaceRoot: cwd, preferences: {},
      idempotencyKey: "test-expert-roles" },
  })).topic.id;
  const sources = await plugins.expertSources(undefined, { pluginPaths });
  assert.equal(sources.length, pluginPaths.length);
  assert(sources.every((s) => s.ready));
  await host.syncRoles({ sources, revision: 1 });
  const roles = await host.call("listRoles");
  assert.equal(roles.length, pluginPaths.length + 2);
  await host.call("listBotSessions", topicId, cwd);
  for (const role of roles.slice(2)) {
    const snap = await plugins.getPluginGuidanceSnapshots(undefined, { pluginPaths, pluginId: role.id });
    assert.equal(snap.length, 1);
    assert(role.available, role.reason);
    const session = await host.call("createSession", { topicId, roleId: role.id });
    const scope = { topicId, sessionId: session.sessionId };
    await host.call("sendMessage", { ...scope, text: "本域指导", clientOperationId: "smoke" });
    for (let i = 0; i < 150 && host.j.session(scope).status !== "idle"; i++)
      await new Promise((r) => setTimeout(r, 100));
    const { messages } = await host.call("getSnapshot", scope);
    assert.equal(messages.at(-1).text, "ok", JSON.stringify(messages.map((m) => m.text)));
    const history = await host.call("listGuidance", scope);
    assert.deepEqual(history.filter(r => r.tool?.ok).map(r => r.tool.tool).reverse(),
      [role.bootstrapTool.split("(")[0], "research_list_runs"]);
    console.log(
      role.name,
      history.map((r) => r.channel),
    );
  }
} finally {
  await host.close();
  await kernel?.close();
  await fs.rm(root, { recursive: true, force: true });
}
