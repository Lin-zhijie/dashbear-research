/** 课题聊天 IPC。主窗口持有订阅，CLI 和原生会话 ID 均由本机宿主管理。 */
import type { TopicMemoryBridge } from "./topic-memory.js";
export type ChatProvider = "codex" | "claude" | "agy" | "mcode" | "dsh" | "opencode";
export interface ChatScope {
  topicId: string;
  sessionId: string;
}
export interface ChatSelection {
  provider: ChatProvider;
  /** 显式传入 undefined 清除覆盖。选择客户端默认模型时同时清除推理强度。 */
  model?: string | undefined;
  effort?: string | undefined;
  permission?: "default" | "autoReview" | "fullAccess" | "readOnly";
  workMode?: "plan" | "default" | "build";
}
export interface ModelRoute {
  provider: ChatProvider;
  model?: string;
  effort?: string;
  autoSwitch?: boolean;
}
export interface PolicyRule {
  id: string;
  enabled: boolean;
  provider: ChatProvider;
  model?: string;
  effort?: string;
  tendency: string;
}
export type RunningSendMode = "queue" | "steer";
export interface ModelPolicy {
  version: 1;
  dispatch: {
    autoStart: boolean;
    wakeupParent: boolean;
    workerPermission?: "inherit" | "autoReview" | "fullAccess" | "default";
    botApproval?: boolean;
    runningSendMode?: RunningSendMode;
  };
  routing?: {
    enabled: boolean;
    instructions: string;
    rules?: PolicyRule[];
  };
  agentDefaults: Partial<Record<ChatProvider, {
    model?: string;
    effort?: string;
    effortByModel?: Record<string, string>;
  }>>;
  rolePolicies: Record<string, ModelRoute>;
  fallback: {
    mode: "prompt" | "auto";
    order: ModelRoute[];
  };
}
export interface CachedCatalogModel {
  id: string;
  label: string;
  group?: string;
  efforts?: string[];
}
export interface ModelCatalogSnapshot {
  byProvider: Partial<Record<ChatProvider, CachedCatalogModel[]>>;
  error?: string;
}
export interface ChatBot extends ChatSelection {
  topicId: string;
  title: string;
  homeChatId: string;
  selectedSessionId: string;
}
export type Quote = { messageId: string; text: string };
export type BranchMode = "native" | "tip" | "public";
export type BranchOffer = {
  mode: BranchMode;
  turn: number;
  rewind: boolean;
  anchor: string;
  truncated: boolean;
  attachments: number;
};
export interface ServiceLimit {
  blocked: boolean;
  observedAt: number;
  windows: { name: string; percent?: number; reset?: number }[];
}
export interface ChatRun {
  id: string;
  title: string;
  directoryPath?: string;
  unavailable?: boolean;
}
export interface ChatArtifact {
  id: string;
  pluginId: string;
  pluginName?: string;
  kind: string;
  key: string;
  title: string;
  relativeDir?: string;
  directoryPath?: string;
  readmePath?: string;
  readmeExists?: boolean;
  subdirs?: string[];
  status: string;
}
export type SoulScope = "shared" | "global" | "topic";
export type SoulFile = { path: string; text: string; version: string; exists: boolean };
export type RoleSouls = { merged?: string; shared?: SoulFile; sharedError?: string; global?: SoulFile; topic?: SoulFile };
type RoleScope = { roleId: string; topicId?: string };
type PreviewRequest = RoleScope & { provider: "codex" | "claude" | "other" };
export interface InstructionPreview {
  additions?: { id: string; title: string; text: string }[];
  clientNote?: string;
  text: string;
  sections: { id: string; title: string; text: string }[];
  warning?: string;
}
export interface ChatRole {
  id: string;
  name: string;
  description: string;
  source: string;
  version: string;
  icon?: string;
  available: boolean;
  reason?: string;
  instructions: string;
  defaultInstructions: string;
  common: string;
  workspaceDir?: string;
  bootstrapTool?: string;
  pluginVersion?: string;
}
export interface QueuedReport {
  dispatchId?: string;
  id: string;
  kind: "report" | "approval" | "question";
  title: string;
  preview?: string;
  createdAt: number;
}
export interface ChatSession extends ChatScope, ChatSelection {
  residentPage?: string;
  roleId?: string;
  roleName?: string;
  roleIcon?: string;
  runId?: string;
  assignment?: string;
  proposalId?: string;
  inputs?: string[];
  inputRunId?: string;
  runIds?: string[];
  currentRunId?: string;
  linkedRuns?: ChatRun[];
  artifactRefs?: string[];
  currentArtifactKey?: string;
  linkedArtifacts?: ChatArtifact[];
  residentDir?: string;
  serviceLimit?: ServiceLimit;
  goal?: { objective: string; status: string; updatedAt: number };
  deliveryOp?: string;
  canSteer?: boolean;
  queuedCount?: number;
  reportQueue?: QueuedReport[];
  /** 主 Bot 只在处理折叠的内部回报，尚无对外答复或待决请求。 */
  internalDispatchBusy?: true;
  /** 活跃派工的批次锚点，独立于当前阅读页。 */
  activeDispatches?: ChatMessage[];
  title: string;
  role: "home" | "parallel" | "subchat" | "worker";
  pendingCount?: number;
  activeTurnId?: string;
  source?: BranchOffer & { title: string; aside?: boolean };
  pendingHandoff?: boolean;
  reportToParent?: boolean;
  workerState?: "running" | "asking_bot" | "needs_you" | "settled" | "failed";
  interruptedByRestart?: boolean;
  lastTurnFailed?: boolean;
  pendingDecision?: ChatPendingDecisionSummary;
  pluginUpdateRequired?: boolean;
  createdAt?: number;
  lastUserMessageAt?: number;
  reportedAt?: number;
  parentSessionId?: string;
  linkedRunId?: string;
  nativeId?: string;
  archived: boolean;
  status: "idle" | "replying" | "needs_you";
  preview: string;
  unread: number;
  updatedAt: number;
  seq: number;
  generation: number;
}
export interface ChatUsage {
  used: number;
  limit: number | null;
  ratio: number | null;
  estimated: boolean;
}
export interface ChatAttachment {
  /** 仅首次接收时生成。旧消息可能没有可核对的原始摘要。 */
  sha256?: string;
  id: string;
  name: string;
  mime: string;
  size: number;
}
export interface ChatRequest {
  agentID?: string;
  agentMessageId?: string;
  agentName?: string;
  nativeAgentID?: string;
  decision?: string;
  requestId: string;
  kind: "approval" | "question";
  title: string;
  options: { id: string; label: string }[];
  questions?: { id: string; text: string; options: string[]; multiple?: boolean }[];
  state: "pending" | "answered" | "expired";
}
export type Delivery = "stored" | "dispatching" | "unknown" | "completed" | "dismissed" | "superseded";
/** 来源标识在本课题、本会话内解析。图片坐标以左上角为原点，范围 0 到 1。 */
export type NoteTarget =
  | { kind: "text"; messageId: string; start: number; text: string }
  // 没有外部消息标识时，原图必须就在本条普通附件中。
  | {
      kind: "image";
      messageId?: string;
      source: ChatAttachment;
      x: number;
      y: number;
      box?: { width: number; height: number };
    };
export type ChatNote = NoteTarget & { comment: string } & (
    | { kind: "text" }
    | { kind: "image"; marked: ChatAttachment }
  );
export type ChildTask = {
  id: string;
  name: string;
  agentId: string;
  turnId: string;
  createdAt: number;
  status: string;
  taskId?: string;
  runId?: string;
  parent?: string;
  parentId?: string;
  unresolved?: boolean;
  requestId?: string;
};
export type ChildPage = {
  events: {
    seq: number;
    text: string;
    time?: number;
    status?: string;
    request?: string;
    requestId?: string;
    continued?: boolean;
  }[];
  earlier: boolean;
  later: boolean;
  legacy: boolean;
  omitted: number;
  status: string;
  requestId?: string;
};
export type ChatDecisionOption = {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
};
export type ChatDecision = {
  decisionId: string;
  title: string;
  question: string;
  context?: string;
  options: ChatDecisionOption[];
  allowCustom?: boolean;
  state: "pending" | "answered" | "superseded";
  selectedOptionId?: string;
  selectedLabel?: string;
  customReply?: string;
  resolvedAt?: number;
  resolvedByMessageId?: string;
};
export type ChatPendingDecisionSummary = {
  decisionId: string;
  messageId: string;
  title: string;
  question: string;
  createdAt: number;
};
export type ChatDecisionAnswer = {
  decisionId: string;
  optionId?: string;
  selectedLabel?: string;
  customReply?: string;
};
export interface ChatMessage {
  /** 仅宿主确定来源。缺字段的历史记录保留原来的显示方式。 */
  internalDispatch?: boolean;
  dispatch?: {
    id: string;
    kind: "assignment" | "report" | "question" | "approval" | "work" | "final" | "attention";
    state?: "running" | "completed" | "interrupted" | "waiting";
    terminalId?: string;
    summaryInterrupted?: true;
    title?: string;
  };
  expertProposal?: { roleId: string; task: string; runId?: string; artifactRefs?: string[]; inputs?: string[] };
  decision?: ChatDecision;
  dispatchedSessionId?: string;
  dispatchedRoute?: {
    provider: ChatProvider;
    model?: string;
    effort?: string;
    label: string;
    fallbackReason?: string;
  };
  switchDivider?: {
    fromProvider: ChatProvider;
    fromProfileId?: string;
    fromModel?: string;
    fromLabel: string;
    toProvider: ChatProvider;
    toProfileId?: string;
    toModel?: string;
    toLabel: string;
    restored?: boolean;
  };
  /** 仅主聊天普通消息携带，保留已确认的课题阅读批注原文。 */
  reading?: string;
  paneLocation?: string;
  repairFailed?: boolean;
  recovery?: "billing" | "output" | "stopped" | "quota" | "disconnect" | "auth" | "context" | "restart" | "invalid_request";
  /** 内部合成触发行（如无感续跑），不作为用户气泡渲染。 */
  synthetic?: "resume";
  notes?: ChatNote[];
  steer?: boolean;
  delivery?: Delivery;
  mergedIntoNext?: boolean;
  clientOperationId?: string;
  id: string;
  type: "user" | "assistant" | "thinking" | "tool" | "request" | "error" | "notice" | "agent" | "media";
  text: string;
  createdAt: number;
  turnId: string;
  quote?: Quote;
  inherited?: boolean;
  omitted?: boolean;
  settled?: boolean;
  phase?: "commentary" | "partial_answer" | "final_answer";
  turnDurationMs?: number;
  boundary?: boolean;
  attachments?: ChatAttachment[];
  agent?: {
    taskId?: string;
    runId?: string;
    canStop?: boolean;
    stopping?: boolean;
    requestId?: string;
    id: string;
    parent?: string;
    name: string;
    status: "running" | "completed" | "failed" | "unknown";
    entries: string[];
    omitted: number;
  };
  request?: ChatRequest;
  tool?: {
    name: string;
    status: "running" | "completed" | "failed" | "declined" | "cancelled" | "unknown";
    kind?: "command" | "file" | "search" | "mcp" | "dynamic" | "other";
    input?: string;
    server?: string;
    exitCode?: number;
    error?: string;
    outputState?: "empty" | "hidden" | "truncated";
    detail?: string;
    diff?: string;
    durationMs?: number;
  };
}
export type QueueAction = "add" | "move" | "edit" | "remove" | "pause" | "once" | "resume" | "clear";
export type QueuedInput = {
  waitingForDispatch?: true;
  confirmedReading?: string;
  paneLocation?: string;
  failure?:
    | { reason: "prepare" }
    | { reason: "changed" | "unverified" | "missing" | "unavailable"; attachment: number };
  clientOperationId: string;
  text: string;
  attachments: ChatAttachment[];
  attachmentIds: string[];
  quote?: Quote;
};
export type Outbox = { items: QueuedInput[]; version: string; paused: string };
export type QueueInput = ChatScope & {
  paneLocation?: string;
  turnId?: string;
  clientOperationId: string;
  id?: string;
  version: string | 0;
  to?: number;
  text?: string;
  quote?: Quote;
  attachmentIds?: string[];
  confirmedReading?: string;
};
export type ChatSuggestion = { kind: "ask" | "advance" | "verify"; text: string };
export type SuggestionEvent = { sessionId: string; turnId: string; suggestions: ChatSuggestion[] };

export interface ChatDraft {
  notes?: ChatNote[];
  outbox?: Outbox;
  quote?: Quote;
  clientOperationId?: string;
  text: string;
  attachmentIds: string[];
  files?: ChatAttachment[];
}
export interface HistoryPage {
  seq: number;
  messages: ChatMessage[];
  earlier: boolean;
  later: boolean;
}
export interface ChatSnapshot {
  earlier?: boolean;
  pendingAnchor?: string;
  session: ChatSession;
  messages: ChatMessage[];
  usage: ChatUsage | null;
  draft: ChatDraft;
}
export type ChatFrame = ChatScope & { seq: number } & (
    | ({ type: "snapshot"; historyUnchanged?: boolean } & ChatSnapshot)
    | { type: "appended" | "replacement"; message: ChatMessage }
    | { type: "updated"; session: ChatSession; usage: ChatUsage | null; draft: ChatDraft }
  );
export interface ChatModel {
  id: string;
  label: string;
  efforts: string[];
  group?: string;
}
export interface ChatCommand {
  name: string;
  description: string;
  source: "builtin" | "provider";
}
export interface ChatOptions extends ChatSelection {
  modeStatus?: "known" | "unknown" | "error";
  workModes?: NonNullable<ChatSelection["workMode"]>[];
  models: ChatModel[];
  commands: ChatCommand[];
  permissions: NonNullable<ChatSelection["permission"]>[];
  supportsCompact?: boolean;
  error?: string;
}
export interface ChatSendResult {
  firstFailed?: boolean;
  queuedId?: string;
  delivery?: Delivery;
  messageId?: string;
  sessionId: string;
  turnId?: string;
  action?: string;
}
export type TopicCreatorFolderMode = "current" | "child" | "unset";

export interface TopicCreatorContext {
  folderPath?: string;
  folderMode: TopicCreatorFolderMode;
  subfolderName?: string;
  categoryId?: string;
  devModeBase?: string;
  inspection?: import("./types.js").DirectoryInspection;
}

export interface TopicCreatedFrame {
  type: "topicCreated";
  topicId: string;
  previousTopicId: string;
  sessionId: string;
  seq: number;
  topic: import("./types.js").TopicRecord;
  reused: boolean;
  promoted: boolean;
  categoryId?: string;
  homeChatId?: string;
  existingHomeChatId?: string;
}

/** Declarations visible to one configured role, never a grant of execution rights. */
export interface CapabilityItem {
  name: string;
  title: string;
  description: string;
  condition?: string;
  text?: string;
  origin?: string;
  inputSchema?: Record<string, unknown>;
  flags?: { name: string; description?: string; required?: boolean; type?: string }[];
}

export interface CapabilityGroup {
  type: "平台内置" | "MCP" | "CLI";
  heading: string;
  source: string;
  items: CapabilityItem[];
}

export interface CapabilityCatalog {
  groups: CapabilityGroup[];
  notices: string[];
}

export type PaneRequest = ChatScope & { messageId: string; href: string };
export type PaneReceipt = "accepted" | "hidden" | "busy" | "editing" | "invalid" | "missing" | "stale";

export interface ChatBridge extends TopicMemoryBridge {
  onOpenPane(receive: (request: PaneRequest, claim: () => Promise<boolean>) => Promise<PaneReceipt>): () => void;
  capabilityCatalog(input: { roleId: string }): Promise<CapabilityCatalog>;
  pageChat(input: import("./page-chat-types.js").PageAction): Promise<import("./page-chat-types.js").PageState>;
  listRoles(input: { topicId?: string }): Promise<ChatRole[]>;
  readSouls(input: RoleScope & { sharedOnly?: boolean }): Promise<RoleSouls>;
  saveSoul(input: RoleScope & { scope: SoulScope; expectedVersion: string; text: string }): Promise<RoleSouls>;
  previewRole(input: PreviewRequest & { detailed: true; sessionId?: string; systemOnly?: boolean }): Promise<InstructionPreview>;
  previewRole(input: PreviewRequest): Promise<string>;
  saveRole(input: { roleId: string; expectedVersion: string } & (
    { instructions: string | null } | { pageInstructions: string | null }
  )): Promise<ChatRole>;
  openOutput(input: ChatScope & {
    folder: "session" | "resident" | "run" | "artifact" | "input" | "work" | "output";
    runId?: string;
    artifactKey?: string;
  }): Promise<void>;
  refreshSessionRuns(input: ChatScope): Promise<ChatSession>;
  setSessionRuns(input: ChatScope & {
    runIds?: string[];
    currentRunId?: string;
    expectedRunIds?: string[];
    expectedCurrentRunId?: string | null;
    artifactRefs?: string[];
    currentArtifactKey?: string;
    expectedArtifactRefs?: string[];
    expectedCurrentArtifactKey?: string | null;
  }): Promise<ChatSession>;
  prepareRun(input: {
    topicId: string;
    title: string;
    requestId: string;
  }): Promise<{ id: string; title: string }>;
  openTopicCreator(
    input?: { topicId?: string; creatorContext?: TopicCreatorContext } & Partial<ChatSelection>,
  ): Promise<ChatSession>;
  updateTopicCreatorContext(input: ChatScope & { creatorContext?: TopicCreatorContext }): Promise<ChatSession>;
  discardTopicCreator(input: ChatScope): Promise<{ ok: boolean }>;
  onTopicCreated(callback: (frame: TopicCreatedFrame) => void): () => void;
  listTopicActivity(): Promise<ChatSession[]>;
  listBotSessions(input: { topicId: string; existingOnly: true }): Promise<{ bot: ChatBot | null; sessions: ChatSession[] }>;
  listBotSessions(topicId: string): Promise<{ bot: ChatBot; sessions: ChatSession[] }>;
  searchSessions(input: { topicId: string; query: string }): Promise<string[]>;
  configureBot(input: { topicId: string; title?: string } & Partial<ChatSelection>): Promise<ChatBot>;
  createSession(
    input: {
      topicId: string;
      title?: string;
      linkedRunId?: string;
      parallel?: boolean;
      roleId?: string;
      requestId?: string;
      assignment?: string;
      inputs?: string[];
      inputRunId?: string;
      runIds?: string[];
      currentRunId?: string;
      runId?: string;
      artifactRef?: string;
      artifactRefs?: string[];
      currentArtifactKey?: string;
      parentSessionId?: string;
      autoSend?: boolean;
      reportToParent?: boolean;
      tier?: "flagship" | "balanced" | "fast";
    } & Partial<ChatSelection>,
  ): Promise<ChatSession>;
  selectSession(input: ChatScope): Promise<ChatSession>;
  renameSession(input: ChatScope & { title: string }): Promise<ChatSession>;
  archiveSession(input: ChatScope): Promise<ChatSession>;
  resumeInterruptedWorkers(input?: { topicId?: string }): Promise<{
    count: number;
    resumed: { sessionId: string; title: string; topicId?: string }[];
  }>;
  restoreSession(input: ChatScope): Promise<ChatSession>;
  getBranchOffer(
    input: ChatScope & { messageId: string },
  ): Promise<BranchOffer | { mode: "unsupported"; reason: string }>;
  queueMessage(input: QueueInput & { action: QueueAction; waitingForDispatch?: true }): Promise<ChatSendResult>;
  steerMessage(input: QueueInput & { forceInterrupt?: boolean; fallbackInterrupt?: boolean; decisionAnswer?: ChatDecisionAnswer }): Promise<ChatSendResult>;
  branchSession(
    input: ChatScope & {
      messageId: string;
      mode: BranchMode;
      clientOperationId: string;
      slash: boolean;
      aside?: boolean;
      question?: string;
      command?: string;
    },
  ): Promise<ChatSendResult>;
  markRead(input: ChatScope & { seq: number }): Promise<void>;
  dismissDelivery(input: ChatScope & { clientOperationId: string }): Promise<ChatSendResult>;
  getReceipt(input: ChatScope & { clientOperationId: string }): Promise<ChatSendResult | null>;
  readHistory(input: ChatScope & { before?: string; after?: string; around?: string }): Promise<HistoryPage>;
  listTurnOutline?(input: ChatScope): Promise<
    Array<{
      id: string;
      createdAt?: number;
      text: string;
      firstAttachment?: string;
      attachmentCount?: number;
      noteCount?: number;
      quoteText?: string;
      hasReading?: boolean;
    }>
  >;
  listChildTasks(input: ChatScope): Promise<ChildTask[]>;
  readChildHistory(input: ChatScope & { card: string; before?: number; after?: number }): Promise<ChildPage>;
  findMessages(input: ChatScope & { query: string }): Promise<string[]>;
  getSnapshot(input: ChatScope): Promise<ChatSnapshot>;
  subscribe(
    input: ChatScope & { historySeq?: number },
    onFrame: (frame: ChatFrame) => void,
    onError?: (message: string) => void,
  ): () => void;
  readSuggestions(input: ChatScope): Promise<SuggestionEvent | null>;
  dismissSuggestions(input: ChatScope & { turnId: string }): Promise<void>;
  onSuggestion(receive: (event: SuggestionEvent) => void): () => void;
  onSessionChanged(callback: (session: ChatSession) => void, onOffline?: () => void): () => void;
  onPageActivity(callback: (scope: ChatScope) => void): () => void;
  saveDraft(input: ChatScope & ChatDraft): Promise<void>;
  sendMessage(
    input: ChatScope & {
      paneLocation?: string;
      confirmedReading?: string;
      notes?: ChatNote[];
      quote?: Quote;
      resume?: boolean | { recovery?: string };
      decisionAnswer?: ChatDecisionAnswer;
      text: string;
      attachmentIds?: string[];
      clientOperationId: string;
    },
  ): Promise<ChatSendResult>;
  stopTurn(input: ChatScope & { turnId: string }): Promise<void>;
  respond(
    input: ChatScope & { requestId: string; optionId?: string; answers?: Record<string, string[]> },
  ): Promise<void>;
  listProviders(input?: { refresh?: boolean }): Promise<{ provider: ChatProvider; available: boolean; version?: string }[]>;
  listModelCatalog(input?: { provider?: ChatProvider; refresh?: boolean }): Promise<ModelCatalogSnapshot>;
  getModelPolicy(): Promise<ModelPolicy>;
  saveModelPolicy(policy: ModelPolicy): Promise<ModelPolicy>;
  stopAgent(
    input: ChatScope & { turnId: string; agentID: string; taskId: string; runId: string },
  ): Promise<void>;
  serviceStatus(
    input: ChatScope & ({ action: "refresh" } | { action: "pauseGoal"; updatedAt: number }),
  ): Promise<ServiceLimit | undefined>;
  /** 只读预览其他助手的默认目录。省略 provider 时读取当前会话的目录。 */
  getOptions(input: ChatScope & { provider?: ChatProvider; refresh?: boolean; modelsOnly?: boolean }): Promise<ChatOptions>;
  setOption(
    input: ChatScope &
      Partial<ChatSelection> & {
        handoff?: boolean;
        approvePending?: boolean;
        clearWorkMode?: NonNullable<ChatSelection["workMode"]>;
      },
  ): Promise<ChatSession>;
  getContextUsage(input: ChatScope): Promise<ChatUsage | null>;
  uploadAttachment(
    input: ChatScope & { name: string; mime: string; bytes: Uint8Array },
  ): Promise<ChatAttachment>;
  readAttachment(input: ChatScope & { id: string; expectedSha256?: string | null }): Promise<Uint8Array>;
  removeAttachment(input: ChatScope & { id: string }): Promise<void>;
}
