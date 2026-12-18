import type {
  PluginGuidanceSnapshot,
  PluginManifest,
  PluginOverviewRegistration,
  PluginRuntimeDependencyStatus,
  PluginStandaloneRegistration,
  PluginUiRegistration,
} from "@dashbear/plugin-sdk";

// 大核壳层只依赖注册清单的通用形状：ui / standalone / overview 全部可选，
// 未声明即不显示对应入口（插件缺席时大核零痕迹）。
export type {
  PluginManifest,
  PluginOverviewRegistration,
  PluginStandaloneRegistration,
  PluginUiRegistration,
};

export type ThemeMode = "system" | "light" | "dark";
export type AccentMode = "graphite" | "indigo" | "emerald";

export type TopicModuleId = "overview" | "tasks" | "files" | "git" | "sessions" | `plugin:${string}`;
export const globalViewTitles = {
  kernel: "内核服务",
  mcp: "AI 客户端接入",
  agents: "AI 工具管理",
  plugins: "插件管理",
  guidance: "科研经验库",
  tools: "命令与接口",
  diagnostics: "诊断与日志",
  appearance: "外观与通用",
} as const;
export type GlobalViewId = keyof typeof globalViewTitles;

export interface ReportItem {
  relativePath: string;
  title: string;
  directory: boolean;
}

export interface RunTreeNode {
  name: string;
  relativePath: string;
  type: "directory" | "file";
  extension?: string;
  children?: RunTreeNode[];
}

export interface AgentConnection {
  id: string;
  name: string;
  source: string;
  evidence: string;
  config?: string;
  kind: "switch" | "manual" | "blocked";
  registered?: boolean;
  needsHeader?: boolean;
  hint?: string;
}

export interface KernelSnapshot {
  state: "stopped" | "starting" | "running" | "stopping" | "building" | "error";
  pid?: number;
  endpoint?: string;
  startedAt?: string;
  error?: string;
  logs: Array<{ at: string; stream: string; text: string } | string>;
}

export interface ConfigSummary {
  configPath: string;
  host: string;
  port: number;
  endpoint: string;
  databasePath: string;
  traceLogPath: string;
  wireLogPath: string;
  runtime: { mode: string; taskName?: string };
  /** undefined = 未显式配置（启用全部已发现插件）；数组（含空数组）= 严格按交集启用。 */
  plugins?: { enabled?: string[]; paths?: string[] };
}

export interface ManagerState {
  pluginGeneration?: number;
  kernel: KernelSnapshot;
  agentStatus: {
    agents: AgentConnection[];
    checkedAt?: string;
    error?: string;
    connectivity?: { ready: boolean; stage: string; toolCount?: number; message?: string };
  };
  config?: ConfigSummary;
  configPath: string;
}

export interface TopicRecord {
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  status: string;
  version: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface PluginDescriptor {
  manifest: PluginManifest;
  enabled: boolean;
  runtime: PluginRuntimeDependencyStatus[];
  /** 清单合法但插件入口未编译/加载失败时的如实说明。 */
  loadError?: string;
}

export interface TopicWorkspaceSession {
  topicId: string;
  activeModule: TopicModuleId;
  focusRunId: string | null;
  filePath?: string;
  refreshToken: number;
  lastActiveAt: number;
}

export interface TopicFileRequest { topicId: string; relativePath: string }
export interface TopicFileEntry { name: string; directory: boolean; link: boolean }
export interface TopicFilePreview {
  kind: "directory" | "markdown" | "code" | "image" | "pdf" | "binary";
  relativePath: string;
  content?: string;
  dataUrl?: string;
  size?: number;
  truncated?: boolean;
  hash?: string;
  eol?: "CRLF" | "LF";
  canExpand?: boolean;
  reason?: string;
}

export interface AppUpdateState {
  current: string;
  latest?: string;
  available: boolean;
  ready?: string;
  previous?: string;
  progress?: { label: string; step?: number; total?: number };
  message: string;
  error: string;
}
export interface DashBearBridge {
  appUpdate: (action: "status" | "check" | "prepare" | "activate" | "rollback") => Promise<AppUpdateState>;
  onAppUpdate: (callback: (state: AppUpdateState) => void) => () => void;
  listTopicFiles: (request: TopicFileRequest) => Promise<TopicFileEntry[]>;
  saveTopicFile: (request: TopicFileRequest & { expectedHash: string; content: string }) => Promise<{ hash: string; size: number }>;
  readTopicFile: (request: TopicFileRequest & { full?: boolean; forceText?: boolean }) => Promise<TopicFilePreview>;
  openTopicFile: (request: TopicFileRequest & { action: "default" | "choose" }) => Promise<void>;
  revealTopicFile: (request: TopicFileRequest) => Promise<void>;
  desk: (op: string, data?: Record<string,unknown>) => Promise<any>;
  terminal: (token: string, data: {text:string} | {cols:number;rows:number} | {scroll:number}) => void;
  onInstallProgress: (callback: (id: string, progress: InstallProgress) => void) => () => void;
  onSessionOpened: (token:string, callback:(session:import("./views/session-pages.js").Session)=>void) => () => void;
  onTerminal: (token:string, callback:(frame:{bytes?:Uint8Array;error?:string;localScroll?:number;capture?:{key:string;screens:string[]}})=>void) => () => void;
  sendFeedback: (data: { id: string; text: string; contact: string; images: Uint8Array[] }) =>
    Promise<{ receipt: string } | { error: string }>;
  getState: () => Promise<ManagerState>;
  startKernel: () => Promise<ManagerState>;
  stopKernel: () => Promise<ManagerState>;
  restartKernel: () => Promise<ManagerState>;
  detectAgents: () => Promise<ManagerState>;
  setAgentMcp: (id: string, enabled: boolean) => Promise<{ state: ManagerState; message?: string }>;
  copyMcodeConfig: () => Promise<void>;
  listCli: () => Promise<{ commands: Array<import("../../packages/plugin-sdk/src/index.js").CliCommand & {
    owner: string; executable: string;
  }>; errors: string[] }>;
  listTools: () => Promise<Array<{ name: string; title?: string; description?: string; inputSchema?: unknown }>>;
  listDocs: () => Promise<Array<{ name: string; title: string }>>;
  readDoc: (name: string) => Promise<{ name: string; content: string }>;
  listTopics: () => Promise<{ items?: TopicRecord[]; topics?: TopicRecord[] }>;
  getTopicAgents: (topicId: string) => Promise<any>;
  saveTopicAgents: (request: { topicId: string; userContent: string; expectedHash: string | null }) => Promise<any>;
  getTopicReadme: (topicId: string) => Promise<any>;
  saveTopicReadme: (request: { topicId: string; content: string; expectedHash: string | null }) => Promise<any>;
  createTopic: (request: {
    title: string;
    goal: string;
    workspaceRoot: string;
    idempotencyKey: string;
  }) => Promise<{ traceId?: string; topic: TopicRecord; reused?: boolean }>;
  deleteTopic: (topic: { topicId: string; version: number; reason: string }) => Promise<any>;
  listCommits: (request: { topicId?: string; limit?: number; search?: string }) => Promise<any>;
  getCommit: (request: { topicId: string; commit: string }) => Promise<any>;
  listRuns: (request: any) => Promise<any>;
  getRun: (runId: string) => Promise<any>;
  updateRun: (request: { runId: string; expectedVersion: number; patch: Record<string, unknown> }) => Promise<any>;
  resumeRun: (request: { runId: string; expectedVersion?: number; reason?: string }) => Promise<any>;
  archiveRun: (run: { runId: string; expectedVersion?: number; category: string; summary: string; dryRun?: boolean }) => Promise<any>;
  deleteRun: (run: {
    runId: string;
    expectedVersion: number;
    confirmRunId?: string;
    reason: string;
    /** 同步删除磁盘文件时必须带 topicId，用于核对目录是否位于归档区内。 */
    topicId?: string;
    deleteFiles?: boolean;
  }) => Promise<any>;
  getRunSettings: () => Promise<RunSettings>;
  saveRunSettings: (input: RunSettings) => Promise<RunSettings>;
  setRunFavorite: (request: { runId: string; favorite: boolean }) => Promise<any>;
  releaseRunWorkspace: (request: { runId: string; expectedVersion: number; reason: string }) => Promise<any>;
  validatePatch: (request: { runId: string; patchId: string }) => Promise<any>;
  applyPatch: (request: { runId: string; patchId: string }) => Promise<any>;
  reversePatch: (request: { runId: string; patchId: string; reason?: string }) => Promise<any>;
  reconcileRuns: (request: any) => Promise<any>;
  getTopicHandoff: (topicId: string) => Promise<any>;
  listRunReports: (request: { runId: string; directoryPath?: string; folder?: string }) => Promise<ReportItem[]>;
  readRunDocument: (request: { runId: string; relativePath?: string; directoryPath?: string }) => Promise<any>;
  listRunTree: (request: { runId: string; directoryPath?: string }) => Promise<RunTreeNode[]>;
  openRunPath: (request: { runId: string; relativePath?: string; mode?: "open" | "reveal" }) => Promise<any>;
  listPlugins: () => Promise<PluginDescriptor[]>;
  reloadPlugins?: () => Promise<PluginDescriptor[]>;
  setEnabledPlugins: (enabledIds: string[]) => Promise<{ state: ManagerState; plugins: PluginDescriptor[] }>;
  /** 写入插件发现路径：桌面侧立即重扫，内核 MCP 工具面需重启内核后生效。 */
  setPluginPaths: (paths: string[]) => Promise<{ state: ManagerState; plugins: PluginDescriptor[] }>;
  listPluginGuidance: () => Promise<PluginGuidanceSnapshot[]>;
  pluginInvoke: (request: { pluginId: string; topicId: string; action: string; payload?: unknown }) => Promise<any>;
  pluginFsRead: (request: { pluginId: string; topicId: string; relativePath: string }) => Promise<{ exists: boolean; content: string }>;
  pluginFsWrite: (request: { pluginId: string; topicId: string; relativePath: string; content: string }) => Promise<{ saved: boolean; bytes: number }>;
  pluginFsOpen: (request: { pluginId: string; topicId: string; relativePath?: string }) => Promise<{ ok: boolean }>;
  openPluginStandalone: (request: { pluginId: string; workspaceRoot?: string }) => Promise<{ ok: boolean; uiUrl: string; endpoint: string; started: boolean }>;
  openExternalUrl: (url: string) => Promise<{ ok: boolean }>;
  listGuidance: (options?: any) => Promise<any>;
  getGuidanceRaw: (input: Record<string, unknown>) => Promise<any>;
  saveGuidanceCategory: (category: any) => Promise<any>;
  saveGuidanceEntry: (entry: any) => Promise<any>;
  listInteractions: (limit?: number) => Promise<any>;
  chooseRoot: (title?: string) => Promise<string | undefined>;
  addPlugin: () => Promise<{ state: ManagerState; plugins: PluginDescriptor[]; installed: string[] } | undefined>;
  openConfig: () => Promise<void>;
  /** 同步窗口标题栏（系统窗口按钮区域）配色；仅 Windows 生效，其它平台返回 applied=false。 */
  setTitleBarTheme?: (request: { color: string; symbolColor: string }) => Promise<{ applied: boolean; reason?: string }>;
  onState: (callback: (state: ManagerState) => void) => () => void;
  onHistoryNavigate?: (
    callback: (payload: {
      direction: "back" | "forward";
      source: "ipc-app-command" | "ipc-swipe" | "ipc-keyboard";
    }) => void,
  ) => () => void;
}

declare global {
  interface Window {
    dashbear: DashBearBridge;
  }
}

export interface RunSettings {
  autoArchiveAfterHours: number;
  suspendAfterHours: number;
  cleanupEnabled: boolean;
  retentionDays: number;
}

export type InstallProgress = {
  stage: "prepare" | "winget" | "download" | "install" | "verify";
  percent?: number;
};
