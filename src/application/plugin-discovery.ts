import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DashBearPlugin, PluginRegistrationManifest } from "@dashbear/plugin-sdk";

export interface DiscoveredPluginDescriptor {
  pluginDir: string;
  manifestPath: string;
  manifest: PluginRegistrationManifest;
  entryPath: string;
  entryExists: boolean;
  uiDistDir?: string;
  uiDistDirExists?: boolean;
  uiEntryHtml?: string;
  standaloneCliPath?: string;
  standaloneCliExists?: boolean;
}

export interface PluginDiscoveryDiagnostic {
  level: "info" | "warning" | "error";
  pluginDir: string;
  message: string;
}

export interface PluginDiscoveryResult {
  plugins: DiscoveredPluginDescriptor[];
  diagnostics: PluginDiscoveryDiagnostic[];
}

interface SharedDiscoveryModule {
  discoverPlugins(options?: { pluginPaths?: readonly string[] }): PluginDiscoveryResult;
  loadDiscoveredPlugin(descriptor: DiscoveredPluginDescriptor, options?: unknown): Promise<DashBearPlugin>;
}

const require = createRequire(import.meta.url);
const modulePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "shared",
  "plugin-discovery.cjs",
);
const discovery = require(modulePath) as SharedDiscoveryModule;

/**
 * 按配置路径发现插件描述符。
 *
 * 插件路径来自内核配置 plugins.paths（相对路径按配置文件所在目录解析为绝对路径）；
 * 显式入参 pluginPaths 供单元测试与桌面端使用。未给出任何路径时零插件、零报错。
 */
export function discoverPluginDescriptors(
  options: { pluginPaths?: readonly string[] } = {},
): PluginDiscoveryResult {
  return discovery.discoverPlugins(
    options.pluginPaths === undefined ? {} : { pluginPaths: options.pluginPaths },
  );
}

export async function loadDiscoveredPlugin(
  descriptor: DiscoveredPluginDescriptor,
  options?: unknown,
): Promise<DashBearPlugin> {
  return discovery.loadDiscoveredPlugin(descriptor, options);
}
