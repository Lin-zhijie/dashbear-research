import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { JsonlTraceSink } from "../dist/audit/trace.js";
import { ArchiveService } from "../dist/application/archive-service.js";
import { AutoArchiveService } from "../dist/application/auto-archive-service.js";
import { GuidanceService } from "../dist/application/guidance-service.js";
import { PluginHost } from "../dist/application/plugin-host.js";
import { PatchService } from "../dist/application/patch-service.js";
import { RunGovernanceService } from "../dist/application/run-governance-service.js";
import { RunProgressService } from "../dist/application/run-progress-service.js";
import { RunService } from "../dist/application/run-service.js";
import { SuspendService } from "../dist/application/suspend-service.js";
import { TopicHandoffService } from "../dist/application/topic-handoff-service.js";
import { TopicService } from "../dist/application/topic-service.js";
import { WorkspaceService } from "../dist/application/workspace-service.js";
import { resolveKernelConfig } from "../dist/config.js";
import { startKernelServer } from "../dist/protocol/http-server.js";
import { KernelDatabase } from "../dist/storage/database.js";

const token = "compiled-smoke-token-0123456789";
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-kernel-build-"));
const workspace = path.join(tempRoot, "workspace");
await fs.mkdir(workspace);

const validated = await resolveKernelConfig({
  host: "127.0.0.1",
  port: 37621,
  databasePath: path.join(tempRoot, "kernel.sqlite3"),
  traceLogPath: path.join(tempRoot, "trace.ndjson"),
  callers: [{
    token,
    callerId: "compiled-smoke",
    kind: "external-agent",
  }],
}, tempRoot);
const config = { ...validated, port: 0 };
const database = await KernelDatabase.open(config.databasePath);
database.initialize();
const traceSink = new JsonlTraceSink(config.traceLogPath);
const workspaceService = new WorkspaceService(database);
// 服务装配与 tests/helpers.ts 保持一致：缺了治理、挂起或自动归档，编译产物会在
// list_runs / get_run / 归档交付上静默失效，而工具清单仍然看起来正常。
const runGovernanceService = new RunGovernanceService(database);
const suspendService = new SuspendService(database, runGovernanceService);
const patchService = new PatchService(database);
const archiveService = new ArchiveService(database, workspaceService, runGovernanceService);
const autoArchiveService = new AutoArchiveService(database, archiveService);
const runService = new RunService(
  database,
  workspaceService,
  runGovernanceService,
  suspendService,
  process.env.DASHBEAR_TIMEZONE ?? "Asia/Shanghai",
  autoArchiveService,
);
const guidanceService = new GuidanceService(database);
await guidanceService.initialize();
const pluginHost = await PluginHost.discover({
  database,
  traceSink,
  runtimeDataDir: tempRoot,
});
const topicHandoffService = new TopicHandoffService(database);
const runProgressService = new RunProgressService(database, runGovernanceService.sync);
const running = await startKernelServer({
  config,
  topicService: new TopicService(database),
  workspaceService,
  runService,
  guidanceService,
  topicHandoffService,
  runProgressService,
  runGovernanceService,
  patchService,
  archiveService,
  pluginHost,
  traceSink,
});
const client = new Client(
  { name: "compiled-smoke", version: "0.2.0" },
  { versionNegotiation: { mode: { pin: "2026-07-28" } } },
);
const transport = new StreamableHTTPClientTransport(new URL(running.endpoint), {
  authProvider: { token: async () => token },
});

function structured(result) {
  if (result.isError) {
    const text = result.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    throw new Error(text || "tool returned an error");
  }
  if (result.structuredContent === undefined) throw new Error("tool returned no structuredContent");
  return result.structuredContent;
}

try {
  await client.connect(transport);
  const tools = await client.listTools();
  const { mcpNames } = await import("../dist/protocol/core-commands.js");
  const expected = [...mcpNames].sort();
  const actual = tools.tools.map(tool => tool.name);
  if (JSON.stringify(actual.sort()) !== JSON.stringify(expected)) {
    throw new Error(`compiled server advertised unexpected tools: ${actual.join(", ")}`);
  }

  // 走到治理路径：列表会顺带执行挂起与自动归档清扫，并读取工作区阈值配置。
  const { postCommand } = await import("../dist/protocol/operation-client.js");
  const topic = (await postCommand(running.endpoint, token, "topic create", {
      title: "编译冒烟",
      goal: "验证编译产物能完成课题与 Run 的基本治理流程",
      workspaceRoot: workspace,
      preferences: {},
      idempotencyKey: "compiled-smoke-topic",
  })).data.topic;
  const run = structured(await client.callTool({
    name: "research_create_run",
    arguments: {
      topicId: topic.id,
      runType: "change",
      title: "编译冒烟 Run",
      goal: "验证治理摘要、并发信号与阈值读取",
      workspaceMode: "none",
      idempotencyKey: "compiled-smoke-run",
      acceptance: ["编译产物可列出 Run 并给出治理摘要"],
    },
  })).run;
  const listed = structured(await client.callTool({
    name: "research_list_runs",
    arguments: { topicId: topic.id, view: "full" },
  }));
  const item = listed.items.find(entry => entry.run.id === run.id);
  if (item === undefined) throw new Error("compiled server did not list the created Run");
  if (item.queue !== "active") throw new Error(`unexpected queue for a fresh Run: ${item.queue}`);
  if (typeof item.signals?.archiveUrgency !== "string") {
    throw new Error("compiled server summary is missing concurrency and drift signals");
  }
  const detail = structured(await client.callTool({
    name: "research_get_run",
    arguments: { runId: run.id, detail: "full" },
  }));
  if (detail.summary?.queue !== "active") {
    throw new Error(`compiled server detail returned unexpected queue: ${detail.summary?.queue}`);
  }
  console.log(`Compiled server smoke test passed with ${actual.length} research tools and a working governance path.`);
} finally {
  await client.close().catch(() => undefined);
  await running.close();
  database.close();
  await fs.rm(tempRoot, { recursive: true, force: true });
}
