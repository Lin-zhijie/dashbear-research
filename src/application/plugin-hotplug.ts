import { readFile } from "node:fs/promises";
import path from "node:path";
import { resolvePluginPathsFromConfig } from "../config.js";
import type { PluginHost } from "./plugin-host.js";

export interface PluginPathsHotplugOptions {
  pluginHost: PluginHost;
  /** 内核配置文件路径：必须与启动时读取的是同一份。 */
  configPath: string;
  /** 工具面变化后的收尾动作（例如重渲染各课题 AGENTS.md 受管区块）；失败只记录，不影响请求。 */
  onReloaded?: () => Promise<void> | void;
}

/**
 * 插件路径热拔插：每个 MCP 请求装配工具面之前重新读取内核配置里的 `plugins.paths`，
 * 与当前已装配的路径不同就重新发现并加载，因此新增或移除路径后下一个请求即生效，不重启内核。
 *
 * 边界：
 * - 只热应用 `plugins.paths`；`plugins.enabled` 与内核自身代码仍以启动时为准；
 * - 插件代码更新仍需重启内核：入口模块由 Node ESM 缓存持有，热重载不会执行新代码；
 * - 配置暂时不可读或不可解析时保留当前工具面；同一份文本只报错一次，避免每个请求刷屏；
 * - 并发请求共享同一次重载。
 */
export function createPluginPathsHotplug(options: PluginPathsHotplugOptions): () => Promise<boolean> {
  let lastText: string | undefined;
  let lastFailure: string | undefined;
  let inflight: Promise<boolean> | null = null;

  const reportOnce = (key: string, message: string, error: unknown): void => {
    if (lastFailure === key) return;
    lastFailure = key;
    console.error(message, error);
  };

  const poll = async (): Promise<boolean> => {
    let text: string;
    try {
      text = await readFile(options.configPath, "utf8");
    } catch (error) {
      reportOnce(
        `read:${String(error)}`,
        `Failed to read kernel config for plugin hot-plug: ${options.configPath}`,
        error,
      );
      return false;
    }
    if (text === lastText) return false;
    lastText = text;
    let pluginPaths: readonly string[] | undefined;
    try {
      const raw: unknown = JSON.parse(text);
      const pluginsSection =
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as { plugins?: unknown }).plugins
          : undefined;
      pluginPaths = resolvePluginPathsFromConfig(pluginsSection, path.dirname(options.configPath));
    } catch (error) {
      // 文本已记录：文件再次变化才会重试，避免每个请求重复解析与报错。
      reportOnce(
        `parse:${text.length}:${String(error)}`,
        `Failed to parse plugin paths from kernel config: ${options.configPath}`,
        error,
      );
      return false;
    }
    const result = await options.pluginHost.reloadPluginPaths(pluginPaths);
    if (!result.changed) return false;
    if (options.onReloaded) {
      try {
        await options.onReloaded();
      } catch (error) {
        console.error("Failed to run plugin hot-plug follow-up", error);
      }
    }
    console.error(
      `Plugin paths changed; tool surface reloaded (added: ${result.added.join(", ") || "none"}; removed: ${result.removed.join(", ") || "none"})`,
    );
    return true;
  };

  return async function beforeMcpRequest(): Promise<boolean> {
    if (inflight) return inflight;
    const run = poll().finally(() => {
      inflight = null;
    });
    inflight = run;
    return run;
  };
}
