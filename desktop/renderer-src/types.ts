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

export type TopicModuleId = "overview" | "tasks" | "reports" | "files" | "git" | "sessions" | `plugin:${string}`;
export const globalViewTitles = {
  kernel: "内核服务",
  mcp: "MCP 连接",
  agents: "Agent 管理",
  policy: "调度与偏好",
  plugins: "插件管理",
  guidance: "AI 指导中心",
  tools: "命令与接口",
  diagnostics: "诊断与日志",
  appearance: "外观与通用",
} as const;
export type GlobalViewId = keyof typeof globalViewTitles;

export interface RunFileItem {
  relativePath: string;
  title: string;
  directory: boolean;
}

export interface RunTreeNode {
  name: string;
  relativePath: string;
  type: "directory" | "file";
}

export interface AgentConnection {
  id: string;
  name: string;
  source: string;
  evidence: string;
  config?: string;
  kind: "switch" | "blocked";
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
  activity?: { latest: string; total: number; recent: number };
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

export interface DirectoryInspection {
  exists: boolean;
  isDirectory: boolean;
  canonicalPath?: string;
  isEmpty: boolean;
  fileCount: number;
  dirCount: number;
  hasGit: boolean;
  hasTopicAuth: boolean;
  existingTopic?: { id: string; title: string };
  looksLikeTopicsParent: boolean;
  sampleEntries: Array<{ name: string; directory: boolean }>;
  devModeBase?: string;
  outsideDevBase?: boolean;
}

export interface TopicWorkspaceSession {
  topicId: string;
  activeModule: TopicModuleId;
  /** 只在课题页签存续期间保留，关闭页签或重启后默认收起。 */
  paneExpanded?: boolean;
  focusRunId: string | null;
  filePath?: string;
  refreshToken: number;
  lastActiveAt: number;
}

export interface TopicFileRequest { topicId: string; relativePath: string }
export interface TopicFileEntry { name: string; directory: boolean; link: boolean }

export type TopicReportKind = "markdown" | "pdf" | "html" | "slides" | "doc" | "text" | "bundle";
export interface TopicReportOutlineItem { level: number; text: string; id: string }
export interface TopicReportReference { kind: "run" | "plugin" | "file" | "external"; label: string; href: string }
export interface TopicReportAsset {
  name: string;
  relativePath: string;
  ext: string;
  category: "image" | "pdf" | "slides" | "doc" | "data" | "html" | "markdown" | "other";
  size: number;
  updatedAt: string;
}
export interface TopicReportStats {
  images: number;
  tables: number;
  runs: number;
  plugins: number;
  files: number;
  external: number;
  links: number;
}
export interface TopicReportItem {
  key: string;
  isBundle: boolean;
  kind: TopicReportKind;
  fileName: string;
  primaryPath: string | null;
  containerPath: string;
  title: string;
  date: string;
  hasExplicitDate: boolean;
  updatedAt: string;
  size: number;
  excerpt: string;
  outline: TopicReportOutlineItem[];
  wordCount: number;
  readingMinutes: number;
  stats: TopicReportStats;
  references: TopicReportReference[];
  assets: TopicReportAsset[];
  imageAssetCount: number;
}
export interface TopicReportsSummary {
  total: number;
  markdownCount: number;
  pdfCount: number;
  bundleCount: number;
  totalWords: number;
  totalAssets: number;
  totalEvidenceLinks: number;
  latestDate: string | null;
  months: Array<{ month: string; count: number }>;
}
export interface TopicReportsPayload {
  exists: boolean;
  directory: string;
  items: TopicReportItem[];
  summary: TopicReportsSummary;
}

export interface AgentUsageWindow {
  id: string;
  group?: string;
  name: string;
  usedPercent: number;
  remainingPercent: number;
  windowMinutes?: number;
  resetsAt?: number;
}
export interface AgentUsageBalance {
  kind: "unlimited" | "credits";
  amount?: number;
  label: string;
}
export interface AgentExtraUsage {
  kind: "extra_usage";
  currencyCode: string;
  used: number;
  limit: number;
  usedPercent: number | null;
}
export interface AgentPrepaidBalance {
  currencyCode: string;
  total: number;
  granted: number;
  toppedUp: number;
}
export interface AgentUsageItem {
  provider: string;
  name: string;
  installed: boolean;
  status: "ok" | "unavailable" | "error";
  planType?: string;
  message?: string;
  windows: AgentUsageWindow[];
  balance?: AgentUsageBalance | null;
  extraUsage?: AgentExtraUsage | null;
  prepaidBalances?: AgentPrepaidBalance[];
  localSpend?: { currencyCode: string; totalCost: number } | null;
  updatedAt: number;
}
export interface AgentUsageSnapshot {
  items: AgentUsageItem[];
  checkedAt: number;
}
export interface TopicFilePreview {
  kind: "directory" | "markdown" | "code" | "image" | "pdf" | "docx" | "binary";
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
  packaged?: boolean;
  gitMissing?: boolean;
  downloadBytes?: number;
  autoCheck?: boolean;
  lastChecked?: string;
  plugin?: {
    id: string;
    displayName: string;
    current?: string;
    latest?: string;
    action: "install" | "update" | "none";
    cli?: string;
    note?: string;
  };
  progress?: { label: string; step?: number; total?: number };
  message: string;
  error: string;
}
export type AppUpdateAction =
  | "status"
  | "check"
  | "prepare"
  | "activate"
  | "rollback"
  | "install"
  | "install-plugin"
  | "auto-on"
  | "auto-off";
export interface DashBearBridge {
  windows?: {
    reserve(key: string, x?: number, y?: number): string;
    release(key: string): void;
    focus(key: string): void;
    onClose(fn: (key: string) => void): () => void;
    onVisibility(fn: (key: string, visible: boolean) => void): () => void;
  };
  workspaceFrames?: {
    reserve(): string;
    place(id: string, key: string, bounds: { x: number; y: number; width: number; height: number } | null): void;
    release(id: string): void;
  };
  browser: import("./browser-api.js").BrowserApi;
  developmentRoot?: string;
  chat: import("./chat-types.js").ChatBridge;
  speech: import("./speech-types.js").SpeechBridge;
  appUpdate: (action: AppUpdateAction) => Promise<AppUpdateState>;
  onAppUpdate: (callback: (state: AppUpdateState) => void) => () => void;
  listTopicFiles: (request: TopicFileRequest) => Promise<TopicFileEntry[]>;
  watchTopicDirectory?: (request: TopicFileRequest, onChange: () => void, onError: () => void) => () => void;
  listTopicReports: (topicId: string) => Promise<TopicReportsPayload>;
  ensureReportsDir: (topicId: string) => Promise<string>;
  mcodeAccount: {
    status(): Promise<{ selected?: string; region: "cn" | "en"; status: "signedIn" | "signedOut" | "expired" }>;
    login(id: string, region: "cn" | "en"): Promise<"signedIn" | "cancelled" | "timeout" | "failed">;
    cancel(id: string): Promise<void>;
    onChallenge(callback: (data: { id: string; lease: string; partition: string; code: string }) => void): () => void;
  };
  getAgentUsage: (options?: { force?: boolean }) => Promise<AgentUsageSnapshot>;
  saveTopicFile: (request: TopicFileRequest & { expectedHash: string; content: string }) => Promise<{ hash: string; size: number }>;
  readTopicFile: (request: TopicFileRequest & { full?: boolean; forceText?: boolean }) => Promise<TopicFilePreview>;
  readTopicDocx: (request: ({ topicId: string } | { runId: string }) & { relativePath: string }) => Promise<Uint8Array>;
  openTopicFile: (request: TopicFileRequest & { action: "default" | "choose" }) => Promise<void>;
  revealTopicFile: (request: TopicFileRequest) => Promise<void>;
  desk: (op: string, data?: Record<string,unknown>) => Promise<any>;
  terminal: (token: string, data: {text:string} | {cols:number;rows:number}) => void;
  onTerminal: (token:string, callback:(frame:{text?:string;error?:string})=>void) => () => void;
  sendFeedback: (data: { id: string; text: string; contact: string; images: Uint8Array[] }) =>
    Promise<{ receipt: string } | { error: string }>;
  getState: () => Promise<ManagerState>;
  startKernel: () => Promise<ManagerState>;
  stopKernel: () => Promise<ManagerState>;
  restartKernel: () => Promise<ManagerState>;
  detectAgents: () => Promise<ManagerState>;
  setAgentMcp: (id: string, enabled: boolean) => Promise<{ state: ManagerState; message?: string }>;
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
  renameTopic: (request: { topicId: string; expectedVersion: number; title: string }) => Promise<{ topic: TopicRecord }>;
  deleteTopic: (topic: { topicId: string; version: number; reason: string }) => Promise<any>;
  listCommits: (request: { topicId?: string; limit?: number; search?: string }) => Promise<any>;
  getCommit: (request: { topicId: string; commit: string }) => Promise<any>;
  listRuns: (request: any) => Promise<any>;
  getRun: (runId: string) => Promise<any>;
  previewRunCleanup: (settings: RunSettings) => Promise<RunCleanupPreview>;
  runCleanupHistory: () => Promise<{ items: RunCleanupEvent[] }>;
  restoreCleanedRun: (runId: string) => Promise<{runId: string}>;
  protectRunFiles: (topicId: string, paths: string[], runIds?: string[]) => Promise<unknown>;
  deleteRun: (run: {
    runId: string;
    expectedVersion: number;
    confirmRunId?: string;
    reason: string;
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
  listRunFiles: (request: { runId: string; directoryPath?: string; folder?: string; recursive?: boolean }) => Promise<RunFileItem[]>;
  readRunDocument: (request: { runId: string; relativePath?: string; directoryPath?: string }) => Promise<any>;
  openRunPath: (request: { runId: string; relativePath?: string; mode?: "open" | "reveal" }) => Promise<any>;
  listPlugins: () => Promise<PluginDescriptor[]>;
  reloadPlugins?: () => Promise<PluginDescriptor[]>;
  setEnabledPlugins: (enabledIds: string[]) => Promise<{ state: ManagerState; plugins: PluginDescriptor[] }>;
  /** 写入插件发现路径：桌面侧立即重扫，内核 MCP 工具面需重启内核后生效。 */
  setPluginPaths: (paths: string[]) => Promise<{ state: ManagerState; plugins: PluginDescriptor[] }>;
  listPluginGuidance: (pluginId?: string) => Promise<PluginGuidanceSnapshot[]>;
  previewL1: (topicId?: string) => Promise<L1Preview>;
  inspectL1: () => Promise<L1Scan>;
  syncL1: (request: { sourceVersion: string; scope: "outdated" | "single" | "install"; topicId?: string; expectedHash?: string | null }) => Promise<L1Scan>;
  savePluginGuidanceEntry: (request: PluginGuidanceSaveRequest) => Promise<PluginGuidanceMutationResult>;
  resetPluginGuidanceEntry: (request: PluginGuidanceResetRequest) => Promise<PluginGuidanceMutationResult>;
  pluginInvoke: (request: { pluginId: string; topicId: string; action: string; payload?: unknown }) => Promise<any>;
  onBackgroundRefresh?: (callback: (event: { topicId: string; pluginId: string }) => void) => () => void;
  listTopicArtifacts: (request: {
    topicId: string;
    pluginId?: string;
    query?: string;
    limit?: number;
  }) => Promise<ArtifactWorkspaceItem[]>;
  resolveArtifactWorkspace: (request: {
    topicId: string;
    pluginId: string;
    kind: string;
    key: string;
    path?: string;
  }) => Promise<ArtifactWorkspaceDetail | undefined>;
  resolvePluginAsset: (request: {
    topicId: string;
    uri: string;
    includeEmbedBytes?: boolean;
  }) => Promise<PluginAssetSnapshot | null>;
  listPluginBacklinks: (request: {
    topicId: string;
    targetPluginId: string;
    targetKind?: string;
    targetKey?: string;
  }) => Promise<{ items: Array<{
    sourcePluginId: string;
    sourcePluginName?: string;
    sourceKind: string;
    sourceKey: string;
    sourceTitle: string;
    sourceUri: string;
    sourceIsLatest?: boolean;
    sourceArchived?: boolean;
    sourceLineageRoot?: string;
    sourceVersionIndex?: number;
    sourceVersionTotal?: number;
    targetPluginId: string;
    targetKind: string;
    targetKey: string;
    targetUri: string;
    role?: string;
    label?: string;
    updatedAt?: string;
  }> }>;
  pluginFsRead: (request: { pluginId: string; topicId: string; relativePath: string }) => Promise<{ exists: boolean; content: string }>;
  pluginFsWrite: (request: { pluginId: string; topicId: string; relativePath: string; content: string }) => Promise<{ saved: boolean; bytes: number }>;
  pluginFsOpen: (request: { pluginId: string; topicId: string; relativePath?: string }) => Promise<{ ok: boolean }>;
  openPluginStandalone: (request: { pluginId: string; workspaceRoot?: string }) => Promise<{ ok: boolean; uiUrl: string; endpoint: string; started: boolean }>;
  validateLinkFile: (topicId: string, relativePath: string) => Promise<void>;
  openExternalUrl: (url: string) => Promise<{ ok: boolean }>;
  listGuidance: (options?: any) => Promise<GuidanceAdminPayload>;
  getGuidanceRaw: (input: Record<string, unknown>) => Promise<any>;
  saveGuidanceCategory: (category: GuidanceSaveCategoryInput) => Promise<any>;
  saveGuidanceEntry: (entry: GuidanceSaveEntryInput) => Promise<any>;
  resetGuidanceEntry: (entryId: string) => Promise<{ entry?: GuidanceEntryView; [key: string]: unknown }>;
  getGuidanceFlow: (options?: GuidanceFlowQueryOptions) => Promise<GuidanceFlowResponse>;
  manageGuidanceInstructions: (request: GuidanceInstructionsRequest) => Promise<GuidanceInstructionsResponse>;
  manageL4Rules: (request: GuidanceL4RulesRequest) => Promise<GuidanceL4RulesResponse>;
  importGuidanceMarkdown: () => Promise<GuidanceImportMarkdownResult>;
  listInteractions: (limit?: number) => Promise<any>;
  chooseRoot: (title?: string) => Promise<string | undefined>;
  inspectDirectory: (dirPath: string, mode?: "current" | "child") => Promise<DirectoryInspection>;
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

export interface ArtifactWorkspaceItem {
  id: string;
  pluginId: string;
  pluginName?: string;
  kind: string;
  key: string;
  title: string;
  relativeDir: string;
  readmePath: string;
  readmeExists: boolean;
  updatedAt?: string;
  recentSummary?: string;
}

export interface ArtifactWorkspaceDetail extends ArtifactWorkspaceItem {
  absoluteDir: string;
  recordPath?: string;
  subdirs?: Array<{ name: string; purpose: string; exists: boolean }>;
  linkedRunIds?: string[];
}

export interface PluginAssetSnapshot {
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
  embed?: {
    mime: string;
    relativePath: string;
    widthPx?: number;
    heightPx?: number;
    stale?: boolean;
    bytesBase64?: string;
    bytesSha256?: string;
  };
  citation?: {
    formattedGb7714?: string;
    authors?: string[];
    year?: string | number;
    venue?: string;
    doi?: string;
    pdfPath?: string;
    summary?: string;
  };
}

export interface RunCleanupPreview {
  count: number; bytes: number; examples: string[]; tmpCount: number; tmpBytes: number;
}
export interface RunCleanupEvent {
  runId:string; title:string; action:"tmp"|"removed"|"restored"|"purged"; at:string; bytes:number; recoverUntil?:string;
}
export interface RunSettings {
  tmpCleanupEnabled: boolean;
  tmpIdleHours: number;
  cleanupEnabled: boolean;
  retentionDays: number;
}

export type GuidanceStatus = "active" | "disabled" | "archived";

export interface GuidanceEntryView {
  id: string;
  categoryId: string;
  categorySlug?: string;
  categoryTitle?: string;
  categoryStatus?: GuidanceStatus;
  builtin?: boolean;
  overridden?: boolean;
  builtinContent?: string;
  builtinUpdateAvailable?: boolean;
  slug: string;
  title: string;
  summary: string;
  contentPath?: string;
  contentOmitted?: "budget";
  content?: string;
  taskTypes: string[];
  stages: string[];
  artifactTypes: string[];
  triggers: string[];
  prerequisites: string[];
  acceptanceChecks: string[];
  status: GuidanceStatus;
  version: number;
  source: string;
  createdBy?: string;
  createdByKind?: string;
  updatedBy?: string;
  updatedByKind?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface GuidanceCategoryView {
  id: string;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes: string[];
  status: GuidanceStatus;
  priority: number;
  version: number;
  createdBy?: string;
  createdByKind?: string;
  updatedBy?: string;
  updatedByKind?: string;
  createdAt?: string;
  updatedAt?: string;
  entries?: GuidanceEntryView[];
}

export interface GuidanceAdminPayload {
  traceId?: string;
  registryVersion?: number;
  mode?: "bootstrap" | "category" | "entry" | "entries" | "admin";
  philosophy?: string;
  philosophyEntryId?: string;
  entry?: GuidanceEntryView;
  entries?: GuidanceEntryView[];
  missingEntryIds?: Array<{ entryId: string; reason: "not_found" | "inactive" | "over_budget" }>;
  entryIndex?: GuidanceEntryView[];
  instructions?: string[];
  categories?: GuidanceCategoryView[];
}

export interface GuidanceSaveCategoryInput {
  categoryId?: string;
  expectedVersion?: number;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes?: string[];
  status?: GuidanceStatus;
  priority?: number;
}

export interface GuidanceSaveEntryInput {
  entryId?: string;
  expectedVersion?: number;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  taskTypes?: string[];
  stages?: string[];
  artifactTypes?: string[];
  triggers?: string[];
  prerequisites?: string[];
  acceptanceChecks?: string[];
  status?: GuidanceStatus;
  source?: string;
}

export interface GuidanceImportMarkdownResult {
  canceled: boolean;
  fileName?: string;
  content?: string;
}

export interface GuidanceFlowQueryOptions {
  limit?: number;
  sinceHours?: number;
  sinceIso?: string;
  callerId?: string;
  topicId?: string;
}

export interface GuidanceFlowTopic {
  topicId: string;
  title: string;
  queryCount: number;
  lastSeenAt: string;
}

export interface GuidanceFlowSummary {
  totalQueries: number;
  bootstrapCalls: number;
  contentReads: number;
  uniqueEntriesRead: number;
  totalActiveEntries: number;
  coverageRatio: number;
}

export interface GuidanceFlowCaller {
  callerId: string;
  callerKind: string;
  queryCount: number;
  lastSeenAt: string;
}

export interface GuidanceFlowNodeStat {
  entryId: string;
  title: string;
  categoryId: string;
  contentReadCount: number;
  indexSeenCount: number;
  lastHitAt?: string | null;
  lastReadAt?: string | null;
  callers: string[];
  overridden?: boolean;
}

export interface GuidanceFlowReturnedEntry {
  id: string;
  title: string;
  categoryId: string;
  overridden?: boolean;
}

export interface GuidanceFlowEvent {
  id: string;
  at: string;
  callerId: string;
  callerKind: string;
  topicId?: string | null;
  mode: string;
  category: string;
  entryId?: string;
  taskType?: string;
  artifactType?: string;
  query?: string;
  returnedEntryIds: string[];
  returnedEntries: GuidanceFlowReturnedEntry[];
}

export interface GuidanceFlowResponse {
  generatedAt: string;
  summary: GuidanceFlowSummary;
  callers: GuidanceFlowCaller[];
  topics?: GuidanceFlowTopic[];
  nodeStats: Record<string, GuidanceFlowNodeStat>;
  events: GuidanceFlowEvent[];
}

export interface GuidanceInstructionRule {
  id: string;
  text: string;
  builtin: boolean;
  enabled: boolean;
  overridden?: boolean;
  builtinText?: string;
}

export interface GuidanceInstructionsRequest {
  action: "list" | "save" | "reset";
  items?: GuidanceInstructionRule[];
}

export interface GuidanceInstructionsResponse {
  items: GuidanceInstructionRule[];
  activeInstructions: string[];
}

export type L4RuleTrigger = "create_run" | "resume_run" | "apply_patch" | "run_scaffold";

export interface CustomL4Rule {
  id: string;
  title: string;
  trigger: L4RuleTrigger;
  runTypes: string[];
  workflows: string[];
  hint: string;
  recommendedEntryIds: string[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomL4RuleInput {
  id?: string;
  title: string;
  trigger: L4RuleTrigger;
  runTypes?: string[];
  workflows?: string[];
  hint: string;
  recommendedEntryIds?: string[];
  enabled?: boolean;
}

export interface GuidanceL4RulesRequest {
  action: "list" | "upsert" | "delete";
  rule?: CustomL4RuleInput;
  ruleId?: string;
}

export interface GuidanceL4RulesResponse {
  rules: CustomL4Rule[];
}

export interface PluginGuidanceSavePayload {
  entryId?: string;
  categoryId?: string;
  title: string;
  summary?: string;
  content: string;
  triggers?: string[];
  taskTypes?: string[];
  status?: GuidanceStatus;
  isBootstrapPhilosophy?: boolean;
}

export interface PluginGuidanceSaveRequest {
  pluginId: string;
  payload: PluginGuidanceSavePayload;
}

export interface PluginGuidanceResetRequest {
  pluginId: string;
  payload: {
    entryId?: string;
    isBootstrapPhilosophy?: boolean;
  };
}

export interface PluginGuidanceMutationResult {
  result?: unknown;
  snapshots?: PluginGuidanceSnapshot[] | null;
}

export type L1Status = "synced" | "outdated" | "missing_block" | "marker_invalid" | "unreadable_or_missing";
export interface L1Segment {
  id: string;
  kind: "kernel" | "plugin" | "intro" | "marker" | "separator";
  pluginId?: string;
  title: string;
  content: string;
  startOffset: number;
  endOffset: number;
  startLine: number;
  endLine: number;
}
export interface L1Preview {
  sourceVersion: string;
  policyPath: string;
  pendingRestart: string[];
  diagnostics: string[];
  document: { renderedText: string; segments: L1Segment[] };
  actual?: string | null;
  status?: L1Status;
  reason?: string;
  hash?: string | null;
}
export interface L1Row {
  topicId: string;
  title: string;
  workspaceRoot: string;
  hash?: string | null;
  status: L1Status;
  reason?: string;
  canCreate?: boolean;
  outcome?: "changed" | "unchanged" | "skipped" | "failed";
}
export interface L1Scan { sourceVersion: string; topics: L1Row[] }
