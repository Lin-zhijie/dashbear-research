import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TopicRecord } from "../domain/types.js";
import type { PluginHost } from "./plugin-host.js";

export interface TopicAgentsResult {
  workspaceRoot: string;
  targetPath: string;
  exists: boolean;
  installed: boolean;
  inSync: boolean;
  changed: boolean;
  skipped: boolean;
  reason?: string;
  error?: string;
}

interface RawTopicAgentsResult {
  targetPath: string;
  exists: boolean;
  installed: boolean;
  inSync: boolean;
  changed?: boolean;
  skipped?: boolean;
  reason?: string;
}

interface AttachmentsOptions {
  pluginsSection?: string;
  pluginToolCount?: number;
  topicId?: string;
}

interface AttachmentsModule {
  topicAgentsPath(workspaceRoot: string): string;
  ensureTopicAgentsBlock(workspaceRoot: string, options?: AttachmentsOptions): Promise<RawTopicAgentsResult>;
  removeTopicAgentsBlockSync(workspaceRoot: string): RawTopicAgentsResult;
}

const require = createRequire(import.meta.url);
const modulePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "shared",
  "agent-attachments.cjs",
);
const attachments = require(modulePath) as AttachmentsModule;

function toResult(topic: TopicRecord, raw: RawTopicAgentsResult): TopicAgentsResult {
  return {
    workspaceRoot: topic.workspaceRoot,
    targetPath: raw.targetPath,
    exists: raw.exists,
    installed: raw.installed,
    inSync: raw.inSync,
    changed: raw.changed === true,
    skipped: raw.skipped === true,
    ...(raw.reason === undefined ? {} : { reason: raw.reason }),
  };
}

function optionsForHost(pluginHost?: PluginHost): AttachmentsOptions | undefined {
  if (!pluginHost) return undefined;
  const manifests = pluginHost.enabledManifests();
  const pluginToolCount = manifests.reduce((sum, m) => sum + m.layer1.tools.length, 0);
  return {
    pluginsSection: pluginHost.renderLayer1PluginsBlock(),
    pluginToolCount,
  };
}

/**
 * 注入或更新一个课题工作区的受管区块（核心主干 + 动态已启用插件发现段）。
 */
export async function syncTopicAgentsBlock(
  topic: TopicRecord,
  pluginHost?: PluginHost,
): Promise<TopicAgentsResult> {
  const hostOptions = optionsForHost(pluginHost);
  const raw = await attachments.ensureTopicAgentsBlock(topic.workspaceRoot, {
    ...hostOptions,
    topicId: topic.id,
  });
  return toResult(topic, raw);
}

/** 批量同步；单个课题失败只记录错误，不影响其余课题，也不影响内核可用性。 */
export async function syncTopicAgentsBlocks(
  topics: TopicRecord[],
  pluginHost?: PluginHost,
): Promise<TopicAgentsResult[]> {
  const results: TopicAgentsResult[] = [];
  for (const topic of topics) {
    try {
      results.push(await syncTopicAgentsBlock(topic, pluginHost));
    } catch (error) {
      console.error(
        `Failed to inject DashBear AGENTS.md managed block for ${topic.workspaceRoot}`,
        error,
      );
      results.push({
        workspaceRoot: topic.workspaceRoot,
        targetPath: attachments.topicAgentsPath(topic.workspaceRoot),
        exists: false,
        installed: false,
        inSync: false,
        changed: false,
        skipped: true,
        reason: "error",
        error: (error as Error).message,
      });
    }
  }
  return results;
}

/** 同步移除课题工作区 AGENTS.md 的受管区块；失败只记录，不阻断课题删除或归档。 */
export function removeTopicAgentsBlock(workspaceRoot: string): boolean {
  try {
    return attachments.removeTopicAgentsBlockSync(workspaceRoot).changed === true;
  } catch (error) {
    console.error(
      `Failed to remove DashBear AGENTS.md managed block in ${workspaceRoot}`,
      error,
    );
    return false;
  }
}
