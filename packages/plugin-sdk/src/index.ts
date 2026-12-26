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

/** Desktop experts keep a private session directory and share live topic assets. */
export interface ExpertWorkspaceScope {
  /** This session's private working directory. */
  readonly workspaceRoot: string;
  /** Absolute topic root. Optional for older hosts. */
  readonly topicRoot?: string;
  /** Absolute resident directory under topicRoot, shared across this plugin's sessions. */
  readonly residentRoot?: string;
  /** Absolute directories of active artifact workspaces bound to this session. */
  readonly artifactRoots?: readonly string[];
  /** Optional plugin task, resolved by the host before tool registration. */
  readonly taskId?: string;
  /** @deprecated Used only by older hosts without a residentRoot. */
  readonly libraryMode?: "none" | "read" | "write";
  /** @deprecated Used only by older hosts without a residentRoot. */
  readonly libraryFolder?: string;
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

/** 注册在插件 ID 下的对象类型。后缀规则仅匹配 workspaceDir 内的普通路径。 */
export interface PluginLinkRegistration {
  kind: string;
  label: string;
  extensions?: string[];
}

export interface PluginUiInspectorRegistration {
  /** 宿主右侧栏标签中展示的检视面板名称（如「图示详情」） */
  label: string;
  /** 检视面板 iframe 附加查询串（如 ?mode=embedded&panel=inspector） */
  query?: string;
}

export interface PluginUiRegistration {
  links?: PluginLinkRegistration[];
  /** 宿主承载方式；目前只支持 iframe（方案 A） */
  mode: "iframe";
  /** 插件自带前端构建产物目录（相对插件根目录） */
  distDir: string;
  /** 前端入口 HTML 文件名 */
  entryHtml: string;
  /** 嵌入模式附加的查询串（如 ?mode=embedded） */
  embedQuery?: string;
  /** 可选：将插件详情/检视面板挂靠到宿主右侧栏统一标签与上下分栏体系 */
  inspector?: PluginUiInspectorRegistration;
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

export interface PluginArtifactWorkspaceRegistration {
  /** 解析单个产物定制化工作区的只读桥接动作名（推荐 "object.workspace"） */
  action: string;
  /** 列出当前课题下该插件全部产物工作区的只读桥接动作名（推荐 "object.workspaces"） */
  listAction?: string;
  /** 解析单个产物的活态引用/嵌入快照的只读桥接动作名（推荐 "object.asset"） */
  assetAction?: string;
  /** 列出当前课题下该插件产物对外引用其他插件对象的只读桥接动作名（推荐 "object.references"） */
  referencesAction?: string;
}

export interface ArtifactOutgoingReference {
  /** 发起引用的源插件与对象信息 */
  sourcePluginId: string;
  sourcePluginName?: string;
  sourceKind: string;
  sourceKey: string;
  sourceTitle: string;
  sourceUri: string;
  /** 引用源在其版本演进链中的状态（可选；缺省视作最新且未归档） */
  sourceIsLatest?: boolean;
  sourceArchived?: boolean;
  sourceLineageRoot?: string;
  sourceVersionIndex?: number;
  sourceVersionTotal?: number;
  /** 被引用的目标插件与对象信息 */
  targetPluginId: string;
  targetKind: string;
  targetKey: string;
  targetUri: string;
  role?: string;
  label?: string;
  updatedAt?: string;
}

export interface ArtifactAssetEmbed {
  mime: string;
  relativePath: string;
  widthPx?: number;
  heightPx?: number;
  stale?: boolean;
  bytesBase64?: string;
  bytesSha256?: string;
}

export interface ArtifactAssetCitation {
  formattedGb7714?: string;
  authors?: string[];
  year?: string | number;
  venue?: string;
  doi?: string;
  pdfPath?: string;
  summary?: string;
}

export interface ArtifactAssetSnapshot {
  uri: string;
  pluginId: string;
  pluginName?: string;
  kind: string;
  key: string;
  title: string;
  revisionSha256: string;
  updatedAt?: string;
  workspaceDir?: string;
  readmePath?: string;
  embed?: ArtifactAssetEmbed;
  citation?: ArtifactAssetCitation;
}

export interface ArtifactWorkspaceSubdir {
  name: string;
  purpose: string;
  exists: boolean;
}

export interface ArtifactWorkspaceDescriptor {
  pluginId: string;
  kind: string;
  key: string;
  title: string;
  /** 相对课题根路径，必须严格位于 <workspaceDir>/ 内 */
  relativeDir: string;
  /** 经边界与符号链接校验的绝对目录路径 */
  absoluteDir: string;
  /** 相对课题根路径的 README.md 入口 */
  readmePath: string;
  readmeExists: boolean;
  /** 相对课题根路径的 record.json 入口 */
  recordPath: string;
  subdirs: ArtifactWorkspaceSubdir[];
  linkedRunIds?: string[];
  recentSummary?: string;
  updatedAt?: string;
}

export interface ArtifactWorkspaceSummary {
  pluginId: string;
  kind: string;
  key: string;
  title: string;
  relativeDir: string;
  readmePath: string;
  readmeExists: boolean;
  updatedAt?: string;
  recentSummary?: string;
}

/** dashbear-plugin.json 注册清单（schemaVersion 1）。 */
export interface PluginRegistrationManifest extends PluginManifest {
  schemaVersion: number;
  /** 插件入口模块（相对插件根目录），需导出 createDashBearPlugin(options?) */
  entry: string;
  ui?: PluginUiRegistration;
  standalone?: PluginStandaloneRegistration;
  overview?: PluginOverviewRegistration;
  artifactWorkspace?: PluginArtifactWorkspaceRegistration;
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

export interface PluginExpert {
  name: string;
  description: string;
  /** Package-relative avatar and UTF-8 instruction file. */
  icon?: string;
  instructions: string;
}

export interface PluginManifest {
  /** Optional desktop role. Registration alone does not activate expert tools. */
  expert?: PluginExpert;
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
  /** 以产物为中心的定制化工作区（Artifact Workspace）只读桥接声明 */
  artifactWorkspace?: PluginArtifactWorkspaceRegistration;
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
  /** Only tools for the selected role. Never fall back to the embedded topic interface. */
  registerExpertTools?(server: McpServer, scope: ExpertWorkspaceScope): void;
  /** Human preview of the same guidance available through the expert tool. */
  getExpertGuidanceSnapshot?(): Promise<PluginGuidanceSnapshot>;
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
    openPluginLink?(uri: string, options?: { returnTo?: { label: string; uri: string } }): Promise<void>;
    resolvePluginObject?(
      uri: string,
      options?: { includeEmbedBytes?: boolean },
    ): Promise<ArtifactAssetSnapshot | null>;
    listPluginObjects?(options?: {
      pluginId?: string;
      query?: string;
      limit?: number;
    }): Promise<ArtifactWorkspaceSummary[]>;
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

// 保留独立插件使用的字符串接口，正文只由同一份紧凑模板生成。
import { pluginSections } from "./layer1.cjs";
export function renderPluginLayer1Section(manifests: readonly PluginManifest[]): string {
  return pluginSections(manifests).join("\n\n");
}
