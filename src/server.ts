import path from "node:path";
import { TopicRepository } from "./storage/topic-repository.js";
import { logKernelEvent } from "./audit/kernel-log.js";
import { JsonlTraceSink } from "./audit/trace.js";
import { compactJsonLines } from "./audit/jsonl-retention.js";
import { ArchiveCleanup } from "./application/archive-cleanup.js";
import { readRunSettings, defaultRunSettings } from "./application/run-settings.js";
import { setGovernanceDefaults } from "./application/governance-config.js";
import { ArchiveService } from "./application/archive-service.js";
import { AutoArchiveService } from "./application/auto-archive-service.js";
import { registerBundledTopic } from "./application/bundled-topic.js";
import { syncTopicAgentsBlocks } from "./application/agent-attachment-sync.js";
import { ensureTopicAuthFile } from "./application/topic-auth-service.js";
import { PatchService } from "./application/patch-service.js";
import { createPluginPathsHotplug } from "./application/plugin-hotplug.js";
import { PluginHost } from "./application/plugin-host.js";
import { GuidanceService } from "./application/guidance-service.js";
import { RunProgressService } from "./application/run-progress-service.js";
import { RunGovernanceService } from "./application/run-governance-service.js";
import { RunService } from "./application/run-service.js";
import { SuspendService } from "./application/suspend-service.js";
import { TopicHandoffService } from "./application/topic-handoff-service.js";
import { TopicService } from "./application/topic-service.js";
import { WorkspaceService } from "./application/workspace-service.js";
import { loadKernelConfig, resolveKernelConfigPath } from "./config.js";
import type { TopicRecord } from "./domain/types.js";
import { startKernelServer } from "./protocol/http-server.js";
import { KernelDatabase } from "./storage/database.js";

async function compactLogBestEffort(logPath: string): Promise<void> {
  try {
    await compactJsonLines(logPath);
  } catch (error) {
    // 启动压缩只是保留窗口维护；占用或权限问题不能阻止 MCP 服务启动。
    console.error(`Failed to compact JSONL log at startup: ${logPath}`, error);
  }
}

async function main(): Promise<void> {
  const configPath = resolveKernelConfigPath();
  const config = await loadKernelConfig(configPath);
  const loadSettings = () => readRunSettings(configPath).catch(error => {
    logKernelEvent("run.settings_invalid", { reason: String(error) });
    return defaultRunSettings;
  });
  setGovernanceDefaults(await loadSettings());
  await Promise.all([
    compactLogBestEffort(config.traceLogPath),
    compactLogBestEffort(config.wireLogPath),
  ]);
  const database = await KernelDatabase.open(config.databasePath);
  database.initialize();
  const topics = new TopicService(database);
  const topicRepository = new TopicRepository(database.connection);
  await registerBundledTopic(topics, topicRepository).catch(error => {
    console.error("跳过内置示例课题登记", error);
  });
  const activeTopics = (database.connection.prepare("SELECT id FROM topics WHERE status = 'active'").all() as { id: string }[])
    .map(row => topicRepository.findById(row.id)!)
    .filter(Boolean);
  const traceSink = new JsonlTraceSink(config.traceLogPath);
  const pluginHost = await PluginHost.discover({
    database,
    traceSink,
    runtimeDataDir: path.dirname(config.databasePath),
    enabledPluginIds: config.enabledPlugins,
    pluginPaths: config.pluginPaths,
  });
  // 插件路径热拔插：每个 MCP 请求装配工具面前重读 plugins.paths；工具面变化后重渲染各课题受管区块。
  const syncActiveTopicAgentsBlocks = async (): Promise<void> => {
    const rows = database.connection.prepare("SELECT id FROM topics WHERE status = 'active'").all() as { id: string }[];
    const current = rows
      .map(row => topicRepository.findById(row.id))
      .filter((topic): topic is TopicRecord => topic !== null && topic !== undefined);
    await syncTopicAgentsBlocks(current, pluginHost);
  };
  const beforeMcpRequest = createPluginPathsHotplug({
    pluginHost,
    configPath,
    onReloaded: syncActiveTopicAgentsBlocks,
  });
  const workspaceService = new WorkspaceService(database);
  // 课题级能力暴露：内核维护课题工作区根目录 AGENTS.md 的受管区块（主干 + 已启用插件发现段）。
  // 注入失败只记录错误，不能让内核启动失败或让 MCP 服务不可用。
  for (const topic of activeTopics) {
    ensureTopicAuthFile(topic);
    await syncTopicAgentsBlocks([topic], pluginHost);
  }
  const runGovernanceService = new RunGovernanceService(database);
  const suspendService = new SuspendService(database, runGovernanceService);
  const archiveService = new ArchiveService(
    database,
    workspaceService,
    runGovernanceService,
  );
  const autoArchiveService = new AutoArchiveService(database, archiveService);
  const guidanceService = new GuidanceService(database);
  await guidanceService.initialize();
  const runService = new RunService(
    database,
    workspaceService,
    runGovernanceService,
    suspendService,
    process.env.DASHBEAR_TIMEZONE ?? "Asia/Shanghai",
    autoArchiveService,
    guidanceService.matchL4Rules.bind(guidanceService),
  );
  const patchService = new PatchService(database);
  const topicHandoffService = new TopicHandoffService(database);
  const runProgressService = new RunProgressService(database, runGovernanceService.sync);
  // 启动时先从各 active 课题工作区同步已签发 Run 到本机数据库（严格只读工作区，失败不阻止启动）。
  for (const topic of activeTopics) {
    try {
      await runGovernanceService.sync.syncTopic(topic);
    } catch (error) {
      console.error(`Failed to sync runs from workspace at startup: ${topic.workspaceRoot}`, error);
    }
  }
  // 启动时补一次过期挂起：只碰超期且未挂起的 Run，失败只记录，不阻止内核启动。
  try {
    const swept = await suspendService.sweep();
    logKernelEvent("run.suspend_sweep", {
      suspended: swept.suspended.length,
      skipped: swept.skipped.length,
    });
  } catch (error) {
    console.error("Failed to sweep stale runs at startup", error);
  }
  // 启动时补一次自动归档：归档活跃池里静止超过阈值的本机 Run，失败只记录，不阻止内核启动。
  try {
    const autoArchived = await autoArchiveService.sweep();
    logKernelEvent("run.auto_archive_sweep", {
      archived: autoArchived.archived.length,
      skipped: autoArchived.skipped.length,
    });
  } catch (error) {
    console.error("Failed to sweep auto-archive at startup", error);
  }
  const running = await startKernelServer({
    config,
    topicService: topics,
    workspaceService,
    runService,
    guidanceService,
    topicHandoffService,
    runProgressService,
    runGovernanceService,
    patchService,
    archiveService,
    pluginHost,
    beforeMcpRequest,
    traceSink,
    onTopicCreated: async topic => {
      // 新登记课题立即同步工作区既有 Run（只读投影到本机 SQLite）并注入受管区块；失败不影响课题创建结果。
      await runGovernanceService.sync.syncTopic(topic).catch(error => {
        console.error(`Failed to sync runs for newly created topic: ${topic.id}`, error);
      });
      void syncTopicAgentsBlocks([topic], pluginHost);
    },
  });

  console.error(`DashBear research kernel listening at ${running.endpoint}`);
  console.error(`Database: ${config.databasePath}`);
  console.error(`Trace log: ${config.traceLogPath}`);

  // Refresh local defaults separately from interactive Run reads. Never overlap sweeps.
  const cleanup = new ArchiveCleanup(database, runGovernanceService, configPath);
  let pending: Promise<void> | undefined;
  let nextSweep = 0;
  let lastRetention = 0;
  const tick = () => {
    if (pending) return;
    pending = loadSettings().then(async settings => {
      setGovernanceDefaults(settings);
      if (!settings.cleanupEnabled) {
        nextSweep = 0;
        return;
      }
      if (Date.now() < nextSweep && lastRetention === settings.retentionDays) return;
      lastRetention = settings.retentionDays;
      nextSweep = Date.now() + 3_600_000;
      await cleanup.sweep();
    }).catch(error => {
      logKernelEvent("run.archive_cleanup_failed", { reason: String(error) });
    }).finally(() => { pending = undefined; });
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  tick();

  const shutdown = async (signal: string) => {
    clearInterval(timer);
    await pending;
    console.error(`Received ${signal}; shutting down`);
    await running.close();
    database.close();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
