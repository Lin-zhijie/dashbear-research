import { readFileSync, statSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type DashBearPlugin,
  type PluginCallerIdentity,
  type PluginGuidanceSnapshot,
  type PluginManifest,
  type PluginRuntimeContext,
  type PluginRuntimeDependencyStatus,
  type WorkspaceScope,
} from "@dashbear/plugin-sdk";
import type { TraceSink } from "../audit/trace.js";
import type { CallerIdentity } from "../domain/types.js";
import type { KernelDatabase } from "../storage/database.js";
import { TopicRepository } from "../storage/topic-repository.js";
import {
  discoverPluginDescriptors,
  loadDiscoveredPlugin,
  type PluginDiscoveryDiagnostic,
} from "./plugin-discovery.js";
import { requireTopic } from "./research-access.js";

export interface PluginHostOptions {
  database: KernelDatabase;
  traceSink: TraceSink;
  runtimeDataDir: string;
  /** undefined = 启用全部已发现插件；数组（含空数组）= 严格按交集启用，残留的已切走插件 id 自动忽略。 */
  enabledPluginIds?: readonly string[] | undefined;
  /** 显式注入插件对象（单元测试用）；给出时不做目录发现，也不支持路径热拔插。 */
  plugins?: readonly DashBearPlugin[] | undefined;
  /** 路径发现宿主的初始插件路径；省略时按零插件启动。 */
  pluginPaths?: readonly string[] | undefined;
  /** 透传给插件入口 createDashBearPlugin(options) 的构造参数。 */
  pluginOptions?: unknown;
  diagnostics?: readonly PluginDiscoveryDiagnostic[] | undefined;
}

export interface PluginHostDiscoverOptions {
  database: KernelDatabase;
  traceSink: TraceSink;
  runtimeDataDir: string;
  enabledPluginIds?: readonly string[] | undefined;
  /** 显式注入插件对象（单元测试用）；给出时跳过目录发现。 */
  plugins?: readonly DashBearPlugin[] | undefined;
  /** 插件发现路径（生产环境来自内核配置 plugins.paths；显式入参供单元测试使用）。 */
  pluginPaths?: readonly string[] | undefined;
  /** 透传给插件入口 createDashBearPlugin(options) 的构造参数。 */
  pluginOptions?: unknown;
}

export interface PluginReloadResult {
  /** 已启用插件集合（工具面与第一层渲染）是否发生变化。 */
  changed: boolean;
  added: readonly string[];
  removed: readonly string[];
  diagnostics: readonly PluginDiscoveryDiagnostic[];
}

interface LoadedPluginEntry {
  ui?: PluginManifest["ui"];
  workspaceDir?: string;
  cli?: NonNullable<PluginManifest["cli"]>;
  pluginDir: string;
  entryPath: string;
  manifestSignature: string;
  manifestPath?: string;
  layer1?: PluginManifest["layer1"];
  expert?: PluginManifest["expert"];
  entryMtime?: number;
  plugin: DashBearPlugin;
}

export class PluginHost {
  private readonly topics: TopicRepository;
  private readonly traceSink: TraceSink;
  private readonly runtimeDataDir: string;
  private readonly enabledPluginIds: readonly string[] | undefined;
  private readonly pluginOptions: unknown;
  /** 显式注入插件对象的宿主不参与目录发现，因此不支持路径热拔插。 */
  private readonly discoveryEnabled: boolean;
  /**
   * 进程内已加载实例缓存：路径被移除后保留，重新加入同一路径时复用同一实例，
   * 避免同一插件在进程内出现多份实例（内核不提供插件 dispose）。
   */
  private readonly loadedByDir = new Map<string, LoadedPluginEntry>();
  private entries: readonly LoadedPluginEntry[] = [];
  private enabledSet: ReadonlySet<string>;
  private diagnostics: readonly PluginDiscoveryDiagnostic[];
  private reloading: Promise<PluginReloadResult> | null = null;

  /**
   * 按配置路径发现 dashbear-plugin.json 并动态加载插件入口。
   * 单个插件加载失败只记录诊断，绝不阻塞大核启动与其他插件。
   */
  static async discover(options: PluginHostDiscoverOptions): Promise<PluginHost> {
    if (options.plugins) {
      return new PluginHost({
        database: options.database,
        traceSink: options.traceSink,
        runtimeDataDir: options.runtimeDataDir,
        ...(options.enabledPluginIds === undefined ? {} : { enabledPluginIds: options.enabledPluginIds }),
        plugins: options.plugins,
      });
    }
    const host = new PluginHost({
      database: options.database,
      traceSink: options.traceSink,
      runtimeDataDir: options.runtimeDataDir,
      ...(options.enabledPluginIds === undefined ? {} : { enabledPluginIds: options.enabledPluginIds }),
      pluginPaths: options.pluginPaths ?? [],
      pluginOptions: options.pluginOptions,
    });
    await host.reloadPluginPaths(options.pluginPaths);
    return host;
  }

  constructor(options: PluginHostOptions) {
    this.topics = new TopicRepository(options.database.connection);
    this.traceSink = options.traceSink;
    this.runtimeDataDir = options.runtimeDataDir;
    this.enabledPluginIds = options.enabledPluginIds;
    this.pluginOptions = options.pluginOptions;
    this.discoveryEnabled = options.plugins === undefined;
    this.entries = (options.plugins ?? []).map(plugin => ({
      pluginDir: "",
      entryPath: "",
      manifestSignature: "",
      plugin,
    }));
    this.diagnostics = options.diagnostics ?? [];
    this.enabledSet = new Set(this.enabledPluginIds ?? this.entries.map(entry => entry.plugin.manifest.id));
  }

  /**
   * 按新的插件路径重新发现并装配插件（路径增删即生效，不重启内核）。
   *
   * - 目录与入口未变的插件复用已加载实例，不重复实例化；
   * - 注册清单变更但入口模块已在 Node ESM 缓存中时只记诊断，仍需重启内核才能生效；
   * - 单个插件加载失败只记诊断，已装配的其它插件保持可用；
   * - 并发调用共享同一次重载，重载失败不影响当前工具面。
   */
  async reloadPluginPaths(pluginPaths: readonly string[] | undefined): Promise<PluginReloadResult> {
    if (!this.discoveryEnabled) {
      return { changed: false, added: [], removed: [], diagnostics: this.diagnostics };
    }
    if (this.reloading) return this.reloading;
    const run = this.loadFromPaths(pluginPaths).finally(() => {
      this.reloading = null;
    });
    this.reloading = run;
    return run;
  }

  private async loadFromPaths(pluginPaths: readonly string[] | undefined): Promise<PluginReloadResult> {
    const before = this.surfaceSignature();
    const beforeIds = new Set(this.enabledPlugins().map(plugin => plugin.manifest.id));
    const discovered = discoverPluginDescriptors(pluginPaths === undefined ? {} : { pluginPaths });
    const diagnostics: PluginDiscoveryDiagnostic[] = [...discovered.diagnostics];
    const next: LoadedPluginEntry[] = [];
    for (const descriptor of discovered.plugins) {
      const manifestSignature = JSON.stringify(descriptor.manifest);
      const cached = this.loadedByDir.get(descriptor.pluginDir);
      if (cached && cached.entryPath === descriptor.entryPath) {
        if (cached.manifestSignature !== manifestSignature) {
          diagnostics.push({
            level: "info",
            pluginDir: descriptor.pluginDir,
            message: `插件 ${descriptor.manifest.id} 的注册清单已变更；入口模块已在进程内缓存，需重启内核后生效`,
          });
        }
        next.push(cached);
        continue;
      }
      try {
        const plugin = await loadDiscoveredPlugin(descriptor, this.pluginOptions);
        const entry: LoadedPluginEntry = {
          pluginDir: descriptor.pluginDir,
          entryPath: descriptor.entryPath,
          manifestSignature,
          manifestPath: descriptor.manifestPath,
          layer1: descriptor.manifest.layer1,
          ui: descriptor.manifest.ui,
          workspaceDir: descriptor.manifest.workspaceDir,
          expert: descriptor.manifest.expert,
          entryMtime: statSync(descriptor.entryPath).mtimeMs,
          ...(descriptor.manifest.cli ? { cli: descriptor.manifest.cli } : {}),
          plugin,
        };
        this.loadedByDir.set(descriptor.pluginDir, entry);
        next.push(entry);
      } catch (error) {
        diagnostics.push({
          level: "error",
          pluginDir: descriptor.pluginDir,
          message: `插件 ${descriptor.manifest.id} 加载失败：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    this.entries = next;
    this.diagnostics = diagnostics;
    this.enabledSet = new Set(this.enabledPluginIds ?? next.map(entry => entry.plugin.manifest.id));
    const afterIds = new Set(this.enabledPlugins().map(plugin => plugin.manifest.id));
    return {
      changed: before !== this.surfaceSignature(),
      added: [...afterIds].filter(id => !beforeIds.has(id)),
      removed: [...beforeIds].filter(id => !afterIds.has(id)),
      diagnostics,
    };
  }

  /** 已启用插件的工具面签名：id、来源目录与入口都相同才算工具面未变。 */
  private surfaceSignature(): string {
    return this.entries
      .filter(entry => this.enabledSet.has(entry.plugin.manifest.id))
      .map(entry => `${entry.plugin.manifest.id}@${entry.pluginDir}#${entry.entryPath}`)
      .join("\n");
  }

  allPlugins(): readonly DashBearPlugin[] {
    return this.entries.map(entry => entry.plugin);
  }

  enabledPlugins(): readonly DashBearPlugin[] {
    return this.entries
      .filter(entry => this.enabledSet.has(entry.plugin.manifest.id))
      .map(entry => entry.plugin);
  }

  discoveryDiagnostics(): readonly PluginDiscoveryDiagnostic[] {
    return this.diagnostics;
  }

  isEnabled(pluginId: string): boolean {
    return this.enabledSet.has(pluginId);
  }

  getPlugin(pluginId: string): DashBearPlugin | undefined {
    return this.allPlugins().find(plugin => plugin.manifest.id === pluginId);
  }

  /** 不重新执行缓存模块，只在管理端请求时核对已加载的清单与入口。 */
  pendingRestart(): string[] {
    return this.entries.flatMap(entry => {
      if (!entry.manifestPath || !this.isEnabled(entry.plugin.manifest.id)) return [];
      try {
        const raw = readFileSync(entry.manifestPath, "utf8").replace(/^\uFEFF/, "");
        if (JSON.stringify(JSON.parse(raw)) === entry.manifestSignature &&
            statSync(entry.entryPath).mtimeMs === entry.entryMtime) return [];
        return [entry.plugin.manifest.id];
      } catch (error) {
        return [entry.plugin.manifest.id + "（检查失败 " + String(error) + "）"];
      }
    });
  }

  enabledManifests(): readonly PluginManifest[] {
    return this.entries.filter(({ plugin }) => this.enabledSet.has(plugin.manifest.id))
      // 对已装配实例采用装载时校验过的注册清单，不能把磁盘待重启版本混入当前快照。
      .map(({ plugin, layer1, cli, expert, ui, workspaceDir }) => {
        const manifest = { ...plugin.manifest, layer1: layer1 ?? plugin.manifest.layer1, ...(cli ? { cli } : {}),
          ...(expert ? { expert } : {}) };
        if (workspaceDir) {
          manifest.workspaceDir = workspaceDir;
          if (ui) manifest.ui = ui;
          else delete manifest.ui;
        }
        return manifest;
      });
  }

  createEmbeddedContext(): PluginRuntimeContext {
    return {
      mode: "embedded",
      runtimeDataDir: this.runtimeDataDir,
      traceSink: {
        write: async event => {
          await this.traceSink.write({
            traceId: event.traceId,
            tool: event.tool,
            callerId: event.callerId,
            callerKind: (event.callerKind === "user-ui" || event.callerKind === "dsh-session"
              ? event.callerKind
              : "external-agent"),
            startedAt: event.startedAt,
            durationMs: event.durationMs,
            status: event.ok ? "ok" : "error",
            input: event.inputSummary,
            ...(event.resultSummary === undefined ? {} : { output: event.resultSummary }),
            ...(event.error === undefined ? {} : { error: event.error }),
            steps: event.steps.map(step => ({
              at: step.at,
              name: step.name,
              ...(step.detail === undefined ? {} : { details: step.detail }),
            })),
          });
        },
      },
      resolveScope: async (input): Promise<WorkspaceScope> => {
        const topicId = input.topicId;
        if (!topicId) {
          throw new Error("topicId is required in embedded mode");
        }
        const topic = requireTopic(this.topics, topicId);
        return {
          scopeId: topic.id,
          workspaceRoot: topic.workspaceRoot,
          displayName: topic.title,
        };
      },
    };
  }

  registerMcpTools(server: McpServer, caller: CallerIdentity): void {
    const context = this.createEmbeddedContext();
    const pluginCaller: PluginCallerIdentity = {
      id: caller.id,
      kind: caller.kind,
    };
    for (const plugin of this.enabledPlugins()) {
      plugin.registerMcpTools(server, context, pluginCaller);
    }
  }

  async getGuidanceSnapshots(): Promise<PluginGuidanceSnapshot[]> {
    return Promise.all(this.enabledPlugins().map(plugin => plugin.getGuidanceSnapshot("embedded")));
  }

  async checkAllRuntimes(): Promise<Record<string, PluginRuntimeDependencyStatus[]>> {
    const entries = await Promise.all(
      this.allPlugins().map(async plugin => [plugin.manifest.id, await plugin.checkRuntime()] as const),
    );
    return Object.fromEntries(entries);
  }
}
