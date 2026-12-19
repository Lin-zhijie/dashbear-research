import { invokeOperation } from "../src/protocol/operation-client.js";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { Client as McpClient, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { ArchiveService } from "../src/application/archive-service.js";
import { AutoArchiveService } from "../src/application/auto-archive-service.js";
import { GuidanceService } from "../src/application/guidance-service.js";
import type { L4RuleMatcher } from "../src/application/workflow-guidance.js";
import { createPluginPathsHotplug } from "../src/application/plugin-hotplug.js";
import { PluginHost } from "../src/application/plugin-host.js";
import { PatchService } from "../src/application/patch-service.js";
import { RunProgressService } from "../src/application/run-progress-service.js";
import { RunGovernanceService } from "../src/application/run-governance-service.js";
import { RunService } from "../src/application/run-service.js";
import { SuspendService } from "../src/application/suspend-service.js";
import { TopicService } from "../src/application/topic-service.js";
import { TopicHandoffService } from "../src/application/topic-handoff-service.js";
import { WorkspaceService } from "../src/application/workspace-service.js";
import { MemoryTraceSink } from "../src/audit/trace.js";
import { resolveKernelConfig, type KernelConfig } from "../src/config.js";
import { startKernelServer, type RunningKernelServer } from "../src/protocol/http-server.js";
import { KernelDatabase } from "../src/storage/database.js";

export const TOKEN_A = "test-token-a-0123456789-abcdef";
export const TOKEN_B = "test-token-b-0123456789-abcdef";
export const TOKEN_OUTSIDE = "test-token-outside-0123456789-abcdef";
export const TOKEN_UI = "test-token-ui-0123456789-abcdef";

export interface TestKernel {
  tempRoot: string;
  workspaceA: string;
  workspaceB: string;
  config: KernelConfig;
  database: KernelDatabase;
  service: TopicService;
  workspaceService: WorkspaceService;
  runService: RunService;
  guidanceService: GuidanceService;
  topicHandoffService: TopicHandoffService;
  runProgressService: RunProgressService;
  runGovernanceService: RunGovernanceService;
  suspendService: SuspendService;
  patchService: PatchService;
  archiveService: ArchiveService;
  autoArchiveService: AutoArchiveService;
  pluginHost: PluginHost;
  traceSink: MemoryTraceSink;
  running: RunningKernelServer;
  client: TestClient;
  close(): Promise<void>;
}

// Integration scenarios span MCP, CLI and desktop writes. Keep callTool untouched
// so protocol tests always exercise the actual SDK discovery and call behavior.
export function withOperations(client: Client, endpoint: string, token: string) {
  return Object.assign(client, {
    invoke: ({ name, arguments: args = {} }: { name: string; arguments?: Record<string, unknown> }) =>
      invokeOperation(endpoint, token, name, args, input => client.callTool({ name, arguments: input })),
  });
}
export type TestClient = ReturnType<typeof withOperations>;

export async function connectTestClient(endpoint: string, token: string): Promise<TestClient> {
  const client = new McpClient(
    { name: `kernel-test-${randomUUID()}`, version: "0.2.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return withOperations(client, endpoint, token);
}

export async function startTestKernel(options: {
  writeGuard?: unknown;
  enabledPluginIds?: readonly string[];
  /** 插件发现路径（显式入参供测试用）；省略时不挂载任何插件。 */
  pluginPaths?: readonly string[];
  /** 内核配置文件路径：给出时启用与生产一致的插件路径热拔插（每个 MCP 请求前重读 plugins.paths）。 */
  pluginConfigPath?: string;
  /** 可选：测试注入的自定义 L4 规则匹配器；缺省转发至 guidanceService.matchL4Rules。 */
  l4RuleMatcher?: L4RuleMatcher;
} = {}): Promise<TestKernel> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-kernel-test-"));
  const workspaceA = path.join(tempRoot, "workspace-a");
  const workspaceB = path.join(tempRoot, "workspace-b");
  await fs.mkdir(workspaceA);
  await fs.mkdir(workspaceB);

  const config = await resolveKernelConfig({
    host: "127.0.0.1",
    port: 37621,
    databasePath: path.join(tempRoot, "kernel.sqlite3"),
    traceLogPath: path.join(tempRoot, "trace.ndjson"),
    callers: [
      {
        token: TOKEN_A,
        callerId: "agent-a",
        kind: "external-agent",
      },
      {
        token: TOKEN_B,
        callerId: "agent-b",
        kind: "dsh-session",
      },
      {
        token: TOKEN_OUTSIDE,
        callerId: "agent-outside",
        kind: "external-agent",
      },
      {
        token: TOKEN_UI,
        callerId: "ui-admin",
        kind: "user-ui",
      },
    ],
  }, tempRoot);
  // The test-only port override is applied after validation so production configs cannot bind port zero.
  const testConfig: KernelConfig = { ...config, port: 0 };
  const database = await KernelDatabase.open(testConfig.databasePath);
  database.initialize();
  const service = new TopicService(database);
  const traceSink = new MemoryTraceSink();
  const workspaceService = new WorkspaceService(database);
  const runGovernanceService = new RunGovernanceService(database);
  const suspendService = new SuspendService(database, runGovernanceService);
  const patchService = new PatchService(database);
  const archiveService = new ArchiveService(
    database,
    workspaceService,
    runGovernanceService,
  );
  const autoArchiveService = new AutoArchiveService(database, archiveService);
  const guidanceService = new GuidanceService(database);
  await guidanceService.initialize();
  const l4RuleMatcher: L4RuleMatcher = options.l4RuleMatcher ?? guidanceService.matchL4Rules.bind(guidanceService);
  const runService = new RunService(
    database,
    workspaceService,
    runGovernanceService,
    suspendService,
    process.env.DASHBEAR_TIMEZONE ?? "Asia/Shanghai",
    autoArchiveService,
    l4RuleMatcher,
  );
  const pluginHost = await PluginHost.discover({
    database,
    traceSink,
    runtimeDataDir: tempRoot,
    ...(options.pluginPaths === undefined ? {} : { pluginPaths: options.pluginPaths }),
    ...(options.enabledPluginIds === undefined ? {} : { enabledPluginIds: options.enabledPluginIds }),
  });
  const topicHandoffService = new TopicHandoffService(database);
  const runProgressService = new RunProgressService(database, runGovernanceService.sync);
  const running = await startKernelServer({
    config: testConfig,
    topicService: service,
    workspaceService,
    runService,
    guidanceService,
    topicHandoffService,
    runProgressService,
    runGovernanceService,
    patchService,
    archiveService,
    pluginHost,
    ...(options.pluginConfigPath === undefined
      ? {}
      : {
          beforeMcpRequest: createPluginPathsHotplug({
            pluginHost,
            configPath: options.pluginConfigPath,
          }),
        }),
    traceSink,
    onTopicCreated: async topic => {
      await runGovernanceService.sync.syncTopic(topic);
    },
  });
  const client = await connectTestClient(running.endpoint, TOKEN_A);

  let closed = false;
  return {
    tempRoot,
    workspaceA,
    workspaceB,
    config: testConfig,
    database,
    service,
    workspaceService,
    runService,
    guidanceService,
    topicHandoffService,
    runProgressService,
    runGovernanceService,
    suspendService,
    patchService,
    archiveService,
    autoArchiveService,
    pluginHost,
    traceSink,
    running,
    client,
    async close() {
      if (closed) return;
      closed = true;
      await client.close().catch(() => undefined);
      await running.close();
      database.close();
      await fs.rm(tempRoot, { recursive: true, force: true });
    },
  };
}

export function structuredContent<T>(result: Awaited<ReturnType<Client["callTool"]>>): T {
  if (result.isError) {
    const text = result.content
      .filter(block => block.type === "text")
      .map(block => block.text)
      .join("\n");
    throw new Error(text || "tool returned an error");
  }
  if (result.structuredContent === undefined) {
    throw new Error("tool returned no structuredContent");
  }
  return result.structuredContent as T;
}
