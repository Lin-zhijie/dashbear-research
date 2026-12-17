import type { McpServer } from "@modelcontextprotocol/server";

export type PluginMode = "embedded" | "standalone";

export interface PluginCallerIdentity {
  id: string;
  kind: string;
}

export interface PluginTraceEvent {
  traceId: string;
  tool: string;
  callerId: string;
  callerKind: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  ok: boolean;
  inputSummary: unknown;
  resultSummary?: unknown;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  steps: Array<{ name: string; at: string; detail?: Record<string, unknown> }>;
}

export interface PluginTraceSink {
  write(event: PluginTraceEvent): Promise<void>;
}

export interface PluginTraceRecorder {
  readonly traceId: string;
  step(name: string, detail?: Record<string, unknown>): void;
}

export interface WorkspaceScope {
  /** 嵌入模式为 topicId；独立模式为本地工作区标识 */
  scopeId: string;
  /** 真实工作区根目录绝对路径 */
  workspaceRoot: string;
  /** 展示名（课题名或目录名） */
  displayName: string;
}

export interface PluginRuntimeContext {
  readonly mode: PluginMode;
  resolveScope(
    input: { topicId?: string; workspaceRoot?: string },
    caller: PluginCallerIdentity,
  ): Promise<WorkspaceScope>;
  readonly runtimeDataDir: string;
  readonly traceSink: PluginTraceSink;
}

export interface PluginLayer1Exposure {
  /** 第一层 AGENTS.md 展示标题，如 "能力插件（domain / capability）" */
  title: string;
  /** 覆盖范围与触发场景（精炼 1-2 句） */
  coverage: string;
  /** 命中即强制先读该插件 bootstrap 的典型场景关键词（可选，如 ["文献调研", "论文阅读", "领域分析"]） */
  triggerScenarios?: readonly string[];
  /** 工作区资产目录约定 */
  assetLocation: string;
  /** 本插件独立的 bootstrap 入口调用示例 */
  bootstrapTool: string;
  /** 本插件注册的 MCP 工具名清单 */
  tools: readonly string[];
}

export interface PluginUiRegistration {
  /** 宿主承载方式；目前只支持 iframe（方案 A） */
  mode: "iframe";
  /** 插件自带前端构建产物目录（相对插件根目录） */
  distDir: string;
  /** 前端入口 HTML 文件名 */
  entryHtml: string;
  /** 嵌入模式附加的查询串（如 ?mode=embedded） */
  embedQuery?: string;
}

export interface PluginStandaloneRegistration {
  /** 独立主页入口按钮文案 */
  label: string;
  /** 独立小核 CLI 入口（相对插件根目录） */
  cliEntry: string;
  defaultPort: number;
  healthPath: string;
  switchWorkspacePath?: string;
  commandHint?: string;
}

export interface PluginOverviewRegistration {
  /** 课题概览通用扩展点 action 名（如 overview.summary） */
  action: string;
  title?: string;
}

/** dashbear-plugin.json 注册清单（schemaVersion 1）。 */
export interface PluginRegistrationManifest extends PluginManifest {
  schemaVersion: number;
  /** 插件入口模块（相对插件根目录），需导出 createDashBearPlugin(options?) */
  entry: string;
  ui?: PluginUiRegistration;
  standalone?: PluginStandaloneRegistration;
  overview?: PluginOverviewRegistration;
}

export interface PluginCliRegistration {
  executable: string;
  catalog: string;
}

export interface CliCommand {
  command: string;
  title: string;
  description: string;
  flags: Array<{ name: string; type: string; required: boolean; description: string }>;
  examples: string[];
}

export interface CliCatalog {
  schemaVersion: 1;
  commands: CliCommand[];
}

export interface PluginManifest {
  /** Explicit user installation only. Relative path to the package's Node installer. */
  installer?: string;
  cli?: PluginCliRegistration;
  /** 稳定技术 ID（如 "domain-capability"） */
  id: string;
  /** 大 DashBear 左侧栏展示名（如 "文献台"） */
  displayName: string;
  /** 独立小核产品名（如 "Capability"） */
  standaloneName: string;
  version: string;
  description: string;
  /** 工作区专属子目录名（如 "domain-assets"） */
  workspaceDir: string;
  /** 左侧栏图标标识 */
  uiIcon: string;
  /** 第一层 AGENTS.md 受管区块的紧凑发现指引 */
  layer1: PluginLayer1Exposure;
  /** 独立小核启动提示命令 */
  standaloneCommand: string;
  /** 插件自带前端（iframe 宿主模式）声明 */
  ui?: PluginUiRegistration;
  /** 独立小核声明；存在即自动支持一键启动与独立主页入口 */
  standalone?: PluginStandaloneRegistration;
  /** 课题概览通用扩展点 */
  overview?: PluginOverviewRegistration;
}

export interface PluginGuidanceCategoryMeta {
  id: string;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes: readonly string[];
}

export interface PluginGuidanceEntryMeta {
  id: string;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  taskTypes: readonly string[];
  stages: readonly string[];
  artifactTypes: readonly string[];
  triggers: readonly string[];
  prerequisites: readonly string[];
  acceptanceChecks: readonly string[];
  fileName: string;
}

export interface PluginGuidanceEntryFull extends PluginGuidanceEntryMeta {
  content: string;
}

export interface PluginGuidanceSnapshot {
  pluginId: string;
  pluginTitle: string;
  bootstrapTool: string;
  philosophy: string;
  instructions: readonly string[];
  categories: readonly PluginGuidanceCategoryMeta[];
  entries: readonly PluginGuidanceEntryFull[];
}

export interface PluginRuntimeDependencyStatus {
  id: string;
  label: string;
  available: boolean;
  optional: boolean;
  detail: string;
}

export interface DashBearPlugin {
  readonly manifest: PluginManifest;
  registerMcpTools(
    server: McpServer,
    context: PluginRuntimeContext,
    caller: PluginCallerIdentity,
  ): void;
  getGuidanceSnapshot(mode?: PluginMode): Promise<PluginGuidanceSnapshot>;
  handleBridgeAction(
    scope: WorkspaceScope,
    action: string,
    payload: unknown,
  ): Promise<unknown>;
  checkRuntime(): Promise<PluginRuntimeDependencyStatus[]>;
}

/**
 * Frontend UI Host Bridge — 100% decoupled from Electron IPC / DashBear internals.
 * Implemented identically by Big DashBear (Electron IPC + dashbear-plugin://)
 * and Standalone Mini-Kernel (local HTTP /api/bridge + /assets).
 */
export interface PluginHostBridge {
  readonly mode: PluginMode;
  readonly scope: WorkspaceScope;
  invoke<T = unknown>(action: string, payload?: unknown): Promise<T>;
  readonly fs: {
    readText(relativePath: string): Promise<{ exists: boolean; content: string; relativePath: string }>;
    writeText(relativePath: string, content: string): Promise<{ saved: boolean; bytes: number }>;
    openInOs(relativePath: string): Promise<void>;
  };
  resolveAssetUrl(relativePath: string): string;
  resolveWorkspaceImageUrl?(relativePath: string): string;
  openExternalUrl(url: string): Promise<void>;
  readonly ui: {
    toast(message: string, level?: "info" | "success" | "error"): void;
  };
  /** Optional progressive enhancement available only in embedded host mode */
  readonly host?: {
    openRun?(runId: string): void;
    openFile?(relativePath: string): void;
  };
}

export class PluginError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "PluginError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Render one compact plugin discovery block for Layer-1 AGENTS.md managed section.
 * Strictly capped to concise discovery fields (never embeds full operating manuals).
 */
export function renderPluginLayer1Section(manifests: readonly PluginManifest[]): string {
  if (manifests.length === 0) return "";
  const blocks = manifests.map(manifest => {
    const toolList = manifest.layer1.tools.map(name => `\`${name}\``).join("、");
    const triggerLine =
      manifest.layer1.triggerScenarios && manifest.layer1.triggerScenarios.length > 0
        ? `- **强制触发场景**：${manifest.layer1.triggerScenarios.join("、")}。`
        : null;
    return [
      `### ${manifest.layer1.title}`,
      "",
      ...(triggerLine ? [triggerLine] : []),
      `- **覆盖范围**：${manifest.layer1.coverage}`,
      `- **资产位置**：${manifest.layer1.assetLocation}`,
      `- **独立启动入口（强制）**：涉及上述场景或本插件覆盖领域，且当前上下文尚无本插件有效 bootstrap（首次进入或上下文压缩后）时，**必须先调用** \`${manifest.layer1.bootstrapTool}\`；会话内有效时复用，不重复读取。`,
      `- **MCP 工具（${manifest.layer1.tools.length}）**：${toolList}`,
      ...(manifest.cli ? [`- **CLI** \`${manifest.cli.executable} --help\``] : []),
    ].join("\n");
  });
  return [
    "## 已挂载能力插件（独立四层，涉及对应领域强制读 bootstrap）",
    "",
    "下列插件由当前内核启用并挂载。**强制规则**：只要任务涉及任一插件的触发场景或覆盖领域，且当前上下文尚无该插件有效 bootstrap（首次进入该领域或上下文压缩后丢失），在开始检索、阅读、分析或落盘前**必须先调用对应插件的独立 bootstrap**；会话内已读且有效时复用。过程证据归当前 Run，长期资产归对应插件目录。",
    "",
    ...blocks.flatMap((block, index) => (index === 0 ? [block] : ["", block])),
  ].join("\n");
}
