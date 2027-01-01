import { windows, winKey, winItem, useWindows } from "./windows/manager.js";
import { WindowGrip, WindowMenu } from "./windows/controls.js";
import { Surface, WindowLayer } from "./windows/Surface.js";
import { isImeKey } from "./ime.js";
import { withPluginLabels } from "./plugin-labels.js";
import { watchSidebarHover } from "./sidebar-hover.js";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  BrandMark,
  CloseIcon,
  ExternalLinkIcon,
  FolderIcon,
  GridIcon,
  BotIcon,
  MoonIcon,
  PinIcon,
  HistoryIcon,
  RefreshIcon,
  SearchIcon,
  SettingsIcon,
  SidebarToggleIcon,
  SunIcon,
} from "./icons.js";
import { readTitleBarColors } from "./titlebar-theme.js";
import { watchTitleBarArea } from "./titlebar-area.js";
import {
  canGoBack,
  canGoForward,
  createHistoryState,
  NavigationTriggerDeduplicator,
  pruneHistory,
  pushHistory,
  replaceHistory,
  stepHistory,
  type GitSubRoute,
  type GuidanceSubRoute,
  type HistoryDirection,
  type HistoryState,
  type HistoryTriggerSource,
  type NavLocation,
  type TasksSubRoute,
  type ToolsSubRoute,
} from "./navigation-history.js";
import { referenceReader, revealReference } from "./annotations/reveal.js";
import { requestLink } from "./links.js";
import { globalViewTitles } from "./types.js";
import type {
  AccentMode,
  GlobalViewId,
  ManagerState,
  PluginDescriptor,
  ThemeMode,
  TopicModuleId,
  TopicRecord,
  TopicReportsPayload,
  TopicWorkspaceSession,
} from "./types.js";
import {
  closeTab,
  emptyTabsState,
  LEGACY_LAST_TOPIC_KEY,
  moveTab,
  openTab,
  parsePinnedTopics,
  parseTabsState,
  PINNED_TOPICS_STORAGE_KEY,
  reconcileTabs,
  serializeTabsState,
  togglePinned,
  TOPIC_TABS_STORAGE_KEY,
  type TopicTabsState,
} from "./topic-tabs.js";
import { createTopicRefresh, watchAllTopics } from "./topic-refresh.js";
import {
  createTopicActivitySync,
  listInterruptedSessions,
  summarizeTopicActivity,
  topicTabTooltip,
  type TopicActivityMap,
} from "./topic-activity.js";
import {
  TOPIC_LIBRARY_KEY, buildTopicIndex, moveTopic, parseTopicLibrary, searchTopics, UNCATEGORIZED,
  type TopicBrowseSession,
} from "./topic-library.js";
import { AllTopicsView } from "./views/AllTopicsView.js";
import { hasResearchTopics, showOnFirstVisit, rememberDismissal } from "./views/GettingStarted.js";
import { AiTopicCreatorModal } from "./views/AiTopicCreatorModal.js";
import type { TopicCreatedFrame } from "./chat-types.js";
import { canCloseEditors, forgetEditors } from "./views/file-editors.js";
import { DockedPage, isChatSurface, isTopicPage, TopicPane, type PaneHosts } from "./views/sessions/TopicPane.js";
import { TopicReportsView } from "./views/TopicReportsView.js";
import { TopicOverviewView } from "./views/TopicOverviewView.js";
import { AgentUsageWidget } from "./views/AgentUsageWidget.js";
import { TasksView } from "./views/TasksView.js";
import { GitHistoryView } from "./views/GitHistoryView.js";
import { PluginHostView } from "./views/PluginHostView.js";
import { useResourceNavigation, linkedLocation, type PageVisit } from "./resource-navigation.js";
import { currentPaneLocation } from "./views/sessions/PaneLocation.js";
import { isReportEditing } from "./report-editing.js";
import { PageWorkspace } from "./views/PageWorkspace.js";
import { GuidanceView } from "./views/GuidanceView.js";
import { SettingsModal, type SettingsSectionId } from "./views/SettingsModal.js";

const MAX_ALIVE_TOPICS = 10;
const TopicMemory = React.lazy(() => import("./views/TopicMemory.js"));
const Sessions = React.lazy(() => import("./views/Sessions.js"));
const Feedback = React.lazy(() => import("./views/Feedback.js"));
/** 跨所有课题的插件 iframe LRU 上限：超出即卸载最久未访问的 iframe。 */
const MAX_ALIVE_PLUGIN_IFRAMES = 4;

class RenderErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[DashBear UI ErrorBoundary]", error, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div className="db-empty" data-testid="ui-error-boundary" style={{ marginTop: 48 }}>
          <strong>模块渲染出现异常</strong>
          <pre className="db-code-block" style={{ maxWidth: 680, textAlign: "left" }}>
            {this.state.error.stack || this.state.error.message}
          </pre>
          <button
            type="button"
            className="db-btn"
            onClick={() => this.setState({ error: null })}
          >
            重试渲染
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Re-entering a chat restores the pane from its session snapshot.
function entryModule(last?: TopicModuleId): TopicModuleId {
  return last && !isTopicPage(last) ? last : "sessions";
}

function defaultSession(topicId: string): TopicWorkspaceSession {
  return {
    topicId,
    activeModule: "sessions",
    focusRunId: null,
    refreshToken: 1,
    lastActiveAt: Date.now(),
  };
}

// 每个课题持有自己的导航、会话挂载点及页面出口。换窗不改变它们的 React 身份。
function TopicOwner({ id, mount, children }: {
  id: string;
  mount: (topicId: string, page: keyof PaneHosts, node: HTMLDivElement | null) => void;
  children: (state: {
    sessionStage: HTMLDivElement | null;
    setSessionStage: React.RefCallback<HTMLDivElement>;
    openHomeRef: React.RefObject<(() => void) | null>;
    mountPage: React.ContextType<typeof TopicPane>["mount"];
  }) => React.ReactNode;
}) {
  const [sessionStage, setSessionStage] = useState<HTMLDivElement | null>(null);
  const openHomeRef = useRef<(() => void) | null>(null);
  const outlets = useRef(new Map<keyof PaneHosts, HTMLDivElement[]>());
  const mountPage = useCallback<React.ContextType<typeof TopicPane>["mount"]>((page, node, last) => {
    const old = outlets.current.get(page) ?? [];
    const next = old.filter(el => el !== node && el !== last);
    if (node) {
      if (old.includes(node)) next.unshift(node);
      else next.push(node);
    }
    outlets.current.set(page, next);
    if (old[0] !== next[0]) mount(id, page, next[0] ?? null);
  }, [id, mount]);
  return children({ sessionStage, setSessionStage, openHomeRef, mountPage });
}

// 本次定位取得的报告索引只随导航传给阅读器，不写入历史栈。
type NavApply = {
  seq: number;
  location: NavLocation;
  sessionId?: string | undefined;
  reportIndex?: TopicReportsPayload | undefined;
};

interface TopicSlotProps {
  hosts: PaneHosts;
  onOpenLocation: TopicSlotProps["onNavigateTopicLocation"];
  visit?: PageVisit;
  openHome: () => void;
  located: (seq:number,key?:string,error?:string)=>void;
  sessionStageRef: React.RefCallback<HTMLDivElement>;
  topic: TopicRecord;
  session: TopicWorkspaceSession;
  visible: boolean;
  plugins: PluginDescriptor[];
  navApply: NavApply | null;
  onUpdateSession: (patch: Partial<TopicWorkspaceSession>) => void;
  onNavigateTopicLocation: (
    module: TopicModuleId,
    sub?: {
      tasks?: TasksSubRoute;
      reportKey?: string;
      filePath?: string;
      git?: GitSubRoute;
      pluginState?: Record<string, unknown>;
    },
    mode?: "push" | "replace",
  ) => void;
  onTopicDeleted: (topicId: string) => void;
  onToast: (msg: string, isError?: boolean) => void;
  /** 全局插件 iframe LRU：当前允许驻留的 "<topicId>::<pluginId>" 键集合。 */
  alivePluginKeys: string[];
  /** 插件清单版本：路径或启用状态变更后递增，用于重新加载已挂载的插件 iframe。 */
  pluginsRevision: number;
  pluginGeneration: number;
  /** 宿主解析后的主题（light/dark）与强调色，原样下发给插件 iframe。 */
  resolvedTheme: "light" | "dark";
  resolvedAccent: string;
  /** 读取被 LRU 淘汰后用于恢复现场的插件现场缓存。 */
  getPluginState: (topicId: string, pluginId: string) => Record<string, unknown> | undefined;
  onPluginNavigate: (
    topicId: string,
    pluginId: string,
    state: Record<string, unknown>,
    mode: "push" | "replace",
  ) => void;
  onPluginStateSnapshot: (
    topicId: string,
    pluginId: string,
    state: Record<string, unknown>,
  ) => void;
  onHistoryTrigger: (
    direction: "back" | "forward",
    source: "dom-mouse" | "dom-keyboard",
  ) => void;
  onShortcut: (key: string) => void;
}

const TopicWorkspaceSlot: React.FC<TopicSlotProps> = ({
  visit, openHome, located,
  hosts, onOpenLocation, sessionStageRef,
  topic,
  session,
  visible,
  plugins,
  navApply,
  onUpdateSession,
  onNavigateTopicLocation,
  onTopicDeleted,
  onToast,
  alivePluginKeys,
  pluginsRevision,
  pluginGeneration,
  resolvedTheme,
  resolvedAccent,
  getPluginState,
  onPluginNavigate,
  onPluginStateSnapshot,
  onHistoryTrigger,
  onShortcut,
}) => {
  const handleOpenRun = useCallback(
    (runId: string) => {
      onUpdateSession({ activeModule: "tasks", focusRunId: runId });
      onOpenLocation("tasks", {
        tasks: { runId, docPath: "README.md", detailTab: "files" },
      });
    },
    [onUpdateSession, onOpenLocation],
  );

  const openTopicFile = useCallback((filePath: string) => {
    onOpenLocation("files", { filePath });
  }, [onOpenLocation]);

  const handleNavigateModule = useCallback(
    (mod: TopicModuleId, opts?: { reportKey?: string }) => {
      onOpenLocation(
        mod,
        mod === "reports" && opts?.reportKey ? { reportKey: opts.reportKey } : undefined,
      );
    },
    [onOpenLocation],
  );

  const handleAskBot = useCallback(
    (prompt: string) => {
      const text = prompt.trim();
      if (text && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).then(
          () => onToast("已复制建议，可粘贴到课题 Bot 后发送"),
          () => onToast("无法复制建议，请直接告诉课题 Bot 你的目标", true),
        );
      }
      openHome();
      onUpdateSession({ activeModule: "sessions" });
      onNavigateTopicLocation("sessions");
    },
    [openHome, onUpdateSession, onNavigateTopicLocation, onToast],
  );

  const active = session.activeModule;
  // 驻留页签保留各自的刷新版本，隐藏模块不跟着当前页发请求。
  const moduleTokens = useRef(new Map<TopicModuleId, number>());
  useLayoutEffect(() => {
    if (visible) moduleTokens.current.set(active, session.refreshToken);
  }, [active, visible, session.refreshToken]);
  const tokenFor = (id: TopicModuleId) => visible && (active === id || (isTopicPage(id) && id !== "files" && hosts[id]))
    ? session.refreshToken : moduleTokens.current.get(id) ?? session.refreshToken;
  const topicLoc =
    navApply && navApply.location.kind === "topic" && navApply.location.topicId === topic.id
      ? { seq: navApply.seq, location: navApply.location }
      : null;

  const tasksNavRequest =
    topicLoc && topicLoc.location.module === "tasks"
      ? { seq: topicLoc.seq, sub: topicLoc.location.tasks }
      : null;
  const reportsNavRequest =
    topicLoc && topicLoc.location.module === "reports"
      ? { seq: topicLoc.seq, reportKey: topicLoc.location.reportKey, index: navApply?.reportIndex }
      : null;
  const gitNavRequest =
    topicLoc && topicLoc.location.module === "git"
      ? { seq: topicLoc.seq, sub: topicLoc.location.git }
      : null;
  const pluginNavRequestFor = (pluginId: string) =>
    topicLoc && topicLoc.location.module === "plugin:" + pluginId
      ? { seq: topicLoc.seq, state: topicLoc.location.pluginState }
      : null;

  return (
    <div
      className={`db-topic-slot ${visible ? "" : "is-hidden"}`}
      data-topic-slot={topic.id}
      data-topic-visible={visible ? "true" : "false"}
    >
      <DockedPage host={visible ? hosts.overview : null}>
        <TopicOverviewView
          topic={topic}
          visible={visible && !!hosts.overview}
          refreshToken={tokenFor("overview")}
          onNavigateModule={handleNavigateModule}
          onAskBot={handleAskBot}
          onTopicDeleted={onTopicDeleted}
          onToast={onToast}
        />
      </DockedPage>

      <DockedPage host={visible ? hosts.tasks : null}>
        <TasksView
          topic={topic}
          visible={visible && !!hosts.tasks}
          onAskBot={handleAskBot}
          focusRunId={session.focusRunId}
          navRequest={tasksNavRequest}
          directLink={visit?.module === "tasks" ? visit.link : undefined}
          onLocated={located}
          onNavChange={(sub, mode) => onNavigateTopicLocation("tasks", { tasks: sub }, mode)}
          refreshToken={tokenFor("tasks")}
          onFocusConsumed={() => onUpdateSession({ focusRunId: null })}
          onToast={onToast}
        />
      </DockedPage>

      <DockedPage host={visible ? hosts.reports : null}>
        <TopicReportsView
          topic={topic}
          visible={visible && !!hosts.reports}
          refreshToken={tokenFor("reports")}
          navRequest={reportsNavRequest}
          onNavChange={(reportKey, mode) =>
            onNavigateTopicLocation("reports", { reportKey }, mode)
          }
          onOpenFile={openTopicFile}
          onAskBot={handleAskBot}
          onToast={onToast}
        />
      </DockedPage>

      {visible && isChatSurface(active) && (
        <div className="db-topic-slot" data-session-topic={topic.id} ref={sessionStageRef} />
      )}
      <DockedPage host={visible ? hosts.git : null}>
        <GitHistoryView
          visible={visible && !!hosts.git}
          topic={topic}
          navRequest={gitNavRequest}
          onNavChange={(sub, mode) => onNavigateTopicLocation("git", { git: sub }, mode)}
          refreshToken={tokenFor("git")}
          onToast={onToast}
        />
      </DockedPage>

      {plugins
        .filter(p => p.enabled)
        .map(p => {
          const modId = `plugin:${p.manifest.id}` as const;
          const frameKey = topic.id + "::" + p.manifest.id;
          const host = visible ? hosts[modId] : null;
          const activeFrame = !!host;
          if (!activeFrame && !alivePluginKeys.includes(frameKey)) return null;
          return (
            <PageWorkspace key={p.manifest.id} pageId={modId} host={host} onLocated={located}
              link={host && visit?.module === modId ? visit.link : undefined}>
              {!pluginGeneration ? <div className="db-empty" data-testid="plugin-paused">
                内核未就绪，嵌入插件已暂停。内核启动后自动恢复。
              </div> : <PluginHostView key={pluginGeneration + ":" + pluginsRevision}
                visible={activeFrame}
                onOpenFile={openTopicFile}
                plugin={p}
                topic={topic}
                theme={resolvedTheme}
                accent={resolvedAccent}
                refreshToken={tokenFor(modId)}
                alive={activeFrame || alivePluginKeys.includes(frameKey)}
                pluginsRevision={pluginsRevision}
                navRequest={pluginNavRequestFor(p.manifest.id)}
                readCachedState={() => getPluginState(topic.id, p.manifest.id)}
                onPluginNavigate={(state, mode) =>
                  onPluginNavigate(topic.id, p.manifest.id, state, mode)
                }
                onPluginStateSnapshot={state =>
                  onPluginStateSnapshot(topic.id, p.manifest.id, state)
                }
                onHistoryTrigger={onHistoryTrigger}
                onShortcut={onShortcut}
                onOpenRun={handleOpenRun}
                onToast={onToast}
              />}
            </PageWorkspace>
          );
        })}
    </div>
  );
};

export const App: React.FC = () => {
  const [managerState, setManagerState] = useState<ManagerState | null>(null);
  const [topics, setTopics] = useState<TopicRecord[]>([]);
  const [pluginDescriptors, setPlugins] = useState<PluginDescriptor[]>([]);
  const plugins = useMemo(() => pluginDescriptors.map(withPluginLabels), [pluginDescriptors]);
  // 插件清单版本：路径或启用状态变更后递增，让已挂载的插件 iframe 重新加载。
  const [pluginsRevision, setPluginsRevision] = useState(0);
  const [activeTopicId, setActiveTopicId] = useState<string | null>(null);
  const [globalView, setGlobalView] = useState<GlobalViewId | null>(null);
  const [memoryTopic, setMemoryTopic] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>("appearance");
  const [agentTarget, setAgentTarget] = useState("");

  // Per-topic session map + LRU Keep-Alive pool (max 3 mounted topics)
  const [sessions, setSessions] = useState<Record<string, TopicWorkspaceSession>>(() => {
    try {
      const raw = window.localStorage.getItem("dashbear.topicSessions.v1");
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return {};
      const out: Record<string, TopicWorkspaceSession> = {};
      for (const [id, v] of Object.entries(parsed)) {
        if (!v || typeof v !== "object") continue;
        const s = v as Partial<TopicWorkspaceSession>;
        out[id] = {
          topicId: id,
          activeModule: entryModule(typeof s.activeModule === "string" ? s.activeModule : undefined),
          focusRunId: null,
          ...(typeof s.filePath === "string" ? { filePath: s.filePath } : {}),
          refreshToken: 1,
          lastActiveAt: typeof s.lastActiveAt === "number" ? s.lastActiveAt : Date.now(),
        };
      }
      return out;
    } catch {
      return {};
    }
  });
  const [aliveTopicIds, setAliveTopicIds] = useState<string[]>([]);

  // VSCode 式课题页签：已打开页签的顺序、当前页签（null = 全部课题页面）与置顶课题
  const [openTabIds, setOpenTabIds] = useState<string[]>([]);
  const [pinnedTopicIds, setPinnedTopicIds] = useState<string[]>([]);
  const [topicLibrary, setTopicLibrary] = useState(() => parseTopicLibrary(localStorage.getItem(TOPIC_LIBRARY_KEY)));
  const topicBrowse = useRef<TopicBrowseSession>({ query: "", filter: null, scrollTop: 0 });
  const [guideOpen, setGuideOpen] = useState<boolean>();
  const dismissGuide = useCallback(() => { rememberDismissal(); setGuideOpen(false); }, []);
  const [topicReadFailed, setTopicReadFailed] = useState(false);
  const [aiCreator, setAiCreator] = useState<{ open: boolean; minimized: boolean; categoryId: string }>({
    open: false,
    minimized: false,
    categoryId: UNCATEGORIZED,
  });
  const topicIndex = useMemo(() => buildTopicIndex(topics, topicLibrary, pinnedTopicIds),
    [topics, topicLibrary, pinnedTopicIds]);
  /** 页签状态只在首次拿到真实课题列表后恢复一次；之后的刷新只剔除已不存在的课题。 */
  const tabsRestoredRef = useRef(false);
  const openTabIdsRef = useRef<string[]>([]);
  openTabIdsRef.current = openTabIds;
  const dragIndexRef = useRef<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  // 只在页签成为当前页时定位，后台刷新、手动横滚与排序不重置滚动条。
  const revealActiveTab = useCallback((tab: HTMLDivElement | null) => {
    if (tab && dragIndexRef.current === null) {
      tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, []);

  // 全局插件 iframe LRU 池（跨所有课题）+ 插件现场快照缓存（被淘汰后可恢复）
  const [alivePluginKeys, setAlivePluginKeys] = useState<string[]>([]);
  const pluginStateCacheRef = useRef(new Map<string, Record<string, unknown>>());

  /** 标记某个插件 iframe 为最近访问；超出上限时最久未访问者被卸载。 */
  const touchPluginFrame = useCallback((topicId: string, pluginId: string) => {
    if (!pluginId) return;
    const key = topicId + "::" + pluginId;
    setAlivePluginKeys(prev => {
      const without = prev.filter(item => item !== key);
      return [key, ...without].slice(0, MAX_ALIVE_PLUGIN_IFRAMES);
    });
  }, []);

  /** 读取插件现场缓存（LRU 淘汰后重新进入时用于恢复）。 */
  const getPluginState = useCallback(
    (topicId: string, pluginId: string) =>
      pluginStateCacheRef.current.get(topicId + "::" + pluginId),
    [],
  );

  /** 插件上报轻量现场快照：只更新缓存，不写历史栈。 */
  const handlePluginStateSnapshot = useCallback(
    (topicId: string, pluginId: string, state: Record<string, unknown>) => {
      pluginStateCacheRef.current.set(topicId + "::" + pluginId, state);
    },
    [],
  );

  // Browser-style Back / Forward navigation history stack
  const [historyState, setHistoryState] = useState<HistoryState<NavLocation>>(() => createHistoryState());
  const historyRef = useRef<HistoryState<NavLocation>>(historyState);
  const navDeduplicatorRef = useRef(new NavigationTriggerDeduplicator());
  const navApplySeqRef = useRef(0);
  // A material jump may precede the chat mount. Consume it once, even across remounts.
  const pendingPaneSeq = useRef<number | null>(null);
  const [navApply, setNavApply] = useState<NavApply | null>(null);
  const lastSubRef = useRef<
    Map<
      string,
      {
        tasks?: TasksSubRoute;
        reportKey?: string;
        git?: GitSubRoute;
        pluginState?: Record<string, unknown>;
        guidance?: GuidanceSubRoute;
        tools?: ToolsSubRoute;
      }
    >
  >(new Map());

  const activeTopicIdRef = useRef<string | null>(null);
  activeTopicIdRef.current = activeTopicId;
  const globalViewRef = useRef<GlobalViewId | null>(null);
  globalViewRef.current = globalView;
  const sessionsRef = useRef<Record<string, TopicWorkspaceSession>>(sessions);
  sessionsRef.current = sessions;
  const topicsRef = useRef<TopicRecord[]>(topics);
  topicsRef.current = topics;
  const enabledPluginIdsRef = useRef<Set<string>>(new Set());
  enabledPluginIdsRef.current = new Set(plugins.filter(p => p.enabled).map(p => p.manifest.id));

  // Topic quick switcher modal (Ctrl+K / All Topics dropdown)
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState("");
  const switcherInputRef = useRef<HTMLInputElement>(null);

  // Sidebar width & smooth drag-resize (Plan A unified single column)
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem("dashbear.sidebarWidth"));
    return Number.isFinite(saved) && saved >= 220 && saved <= 380 ? saved : 260;
  });
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return window.localStorage.getItem("dashbear.sidebarCollapsed") === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { window.localStorage.setItem("dashbear.sidebarCollapsed", String(sidebarCollapsed)); } catch {}
  }, [sidebarCollapsed]);
  useEffect(() => {
    try {
      const entries = Object.entries(sessions)
        .sort(([, a], [, b]) => b.lastActiveAt - a.lastActiveAt)
        .slice(0, 50);
      const out: Record<string, { activeModule: TopicModuleId; filePath?: string; lastActiveAt: number }> = {};
      for (const [id, s] of entries) {
        out[id] = {
          activeModule: s.activeModule,
          ...(s.filePath !== undefined ? { filePath: s.filePath } : {}),
          lastActiveAt: s.lastActiveAt,
        };
      }
      window.localStorage.setItem("dashbear.topicSessions.v1", JSON.stringify(out));
    } catch {}
  }, [sessions]);
  const [guidanceSidebar, setGuidanceSidebar] = useState<HTMLDivElement | null>(null);
  const [archiveSlot, setArchiveSlot] = useState<HTMLDivElement | null>(null);
  const [navHost, setNavHost] = useState<HTMLDivElement | null>(null);
  const [mountedPanes, setMountedPanes] = useState<Record<string, PaneHosts>>({});
  const hosts = activeTopicId ? mountedPanes[activeTopicId] ?? {} : {};
  const mount = useCallback((tid: string, page: keyof PaneHosts, node: HTMLDivElement | null) => {
    if (node && page.includes(":")) touchPluginFrame(tid, page.split(":")[1]);
    setMountedPanes(previous => {
      const current = previous[tid] ?? {};
      if ((current[page] ?? null) === node) return previous;
      return { ...previous, [tid]: { ...current, [page]: node } };
    });
  }, [touchPluginFrame]);
  const detached = useWindows();
  const [preservedPlugins, preservePlugins] = useState<string[]>([]);
  const [kept, setKept] = useState<string[]>([]);
  useLayoutEffect(() => windows.onChange(({ opening, returning, before, focus }) => {
    const current = activeTopicIdRef.current;
    // 超过普通的 LRU 限额时，正在转移的编辑器也不能被驱逐。
    const transferring = [current, opening?.topicId, ...returning.map(item => item.topicId)];
    preservePlugins(previous => [...new Set([...previous, ...transferring.flatMap(tid => tid
      ? Object.entries(mountedPanes[tid] ?? {}).filter(([page, host]) => host && page.startsWith("plugin:"))
        .map(([page]) => tid + "::" + page.slice("plugin:".length))
      : [])])]);
    // 收回时保留其他窗口中正在编辑的课题，直到明确关闭其页签。
    setKept(prev => [...new Set([...prev, ...[current, opening?.topicId].filter((x): x is string => !!x)])]);
    if (opening?.kind === "topic") {
      const tid = opening.topicId;
      setSessions(prev => prev[tid] ? prev : { ...prev, [tid]: defaultSession(tid) });
      if (tid === current) {
        const next = openTabIdsRef.current.find(id => !windows.get(winKey("topic", id)));
        setActiveTopicId(next ?? null);
        if (next) setSessions(prev => prev[next] ? prev : { ...prev, [next]: defaultSession(next) });
      }
    }
    const topic = returning.find(i => i.kind === "topic");
    if (topic && before !== undefined && before !== topic.topicId) {
      setOpenTabIds(prev => {
        const rest = prev.filter(id => id !== topic.topicId);
        const index = rest.indexOf(before);
        rest.splice(index < 0 ? rest.length : index, 0, topic.topicId);
        return rest;
      });
    }
    const back = focus ?? (returning.length === 1 ? returning[0] : !current ? topic : undefined);
    if (back && !current && !globalViewRef.current && !windows.get(winKey("topic", back.topicId)) &&
        !windows.get(winKey("session", back.topicId, back.sessionId))) {
      setGlobalView(null);
      setActiveTopicId(back.topicId);
      setAliveTopicIds(prev => [back.topicId, ...prev.filter(id => id !== back.topicId)].slice(0, MAX_ALIVE_TOPICS));
    }
  }), [mountedPanes]);
  const [isResizingSide, setIsResizingSide] = useState(false);
  const sideDragging = useRef(false);

  // Theme & Accent
  const [theme, setTheme] = useState<ThemeMode>(
    () => (window.localStorage.getItem("dashbear.theme") as ThemeMode) || "light",
  );
  const [accent, setAccent] = useState<AccentMode>(
    () => (window.localStorage.getItem("dashbear.accent") as AccentMode) || "graphite",
  );

  // Toast
  const [toast, setToast] = useState<{ message: string; isError: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((message: string, isError = false) => {
    setToast({ message, isError });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Apply theme tokens（放在布局阶段：标题栏配色要在首帧绘制前同步，避免露出一帧系统灰边）
  useLayoutEffect(() => {
    const apply = () => {
      const resolved =
        theme === "system"
          ? window.matchMedia("(prefers-color-scheme: dark)").matches
            ? "dark"
            : "light"
          : theme;
      document.documentElement.setAttribute("data-theme", resolved);
      document.documentElement.setAttribute("data-accent", accent);
      // 主题变量已写入 data-theme / data-accent，同步窗口标题栏（系统窗口按钮区域）配色
      const styles = window.getComputedStyle(document.documentElement);
      const synced = window.dashbear.setTitleBarTheme?.(
        readTitleBarColors(name => styles.getPropertyValue(name)),
      );
      void synced?.catch?.(() => undefined);
    };
    apply();
    window.localStorage.setItem("dashbear.theme", theme);
    window.localStorage.setItem("dashbear.accent", accent);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme, accent]);

  useLayoutEffect(() => watchTitleBarArea(window), []);

  // Smooth sidebar drag resize
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!sideDragging.current) return;
      const next = Math.min(380, Math.max(220, e.clientX));
      setSidebarWidth(next);
      window.localStorage.setItem("dashbear.sidebarWidth", String(next));
    };
    const onUp = () => {
      if (!sideDragging.current) return;
      sideDragging.current = false;
      setIsResizingSide(false);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const beginSideResize = (e: React.MouseEvent) => {
    e.preventDefault();
    sideDragging.current = true;
    setIsResizingSide(true);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  // Ctrl+K shortcut for Topic Switcher
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e) || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcherOpen(o => !o);
        setSwitcherQuery("");
      } else if (e.key === "Escape" && switcherOpen) {
        setSwitcherOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [switcherOpen]);

  useEffect(() => {
    if (switcherOpen) {
      window.setTimeout(() => switcherInputRef.current?.focus(), 30);
    }
  }, [switcherOpen]);

  const buildTopicLocation = useCallback(
    (
      topicId: string,
      module: TopicModuleId,
      subOverride?: {
        tasks?: TasksSubRoute;
        reportKey?: string;
        filePath?: string;
        git?: GitSubRoute;
        pluginState?: Record<string, unknown>;
      },
    ): NavLocation => {
      const cacheKey = `topic:${topicId}:${module}`;
      const cached = lastSubRef.current.get(cacheKey);
      const loc: Extract<NavLocation, { kind: "topic" }> = {
        kind: "topic",
        topicId,
        module,
      };
      if (module === "tasks") {
        const merged = { ...cached?.tasks, ...subOverride?.tasks };
        if (Object.keys(merged).length > 0) loc.tasks = merged;
      } else if (module === "reports") {
        const key = subOverride ? subOverride.reportKey : cached?.reportKey;
        if (key) loc.reportKey = key;
      } else if (module === "files") {
        loc.filePath = subOverride?.filePath ?? sessionsRef.current[topicId]?.filePath ?? "";
      } else if (module === "git") {
        const merged = { ...cached?.git, ...subOverride?.git };
        if (Object.keys(merged).length > 0) loc.git = merged;
      } else if (module.startsWith("plugin:")) {
        // 插件现场状态完全由插件自己定义（nav-push / state-snapshot），宿主只做透传与合并。
        const merged: Record<string, unknown> = {
          ...(cached?.pluginState ?? {}),
          ...(subOverride?.pluginState ?? {}),
        };
        if (Object.keys(merged).length > 0) loc.pluginState = merged;
      }
      if (subOverride) {
        lastSubRef.current.set(cacheKey, {
          ...(cached ?? {}),
          ...(module === "reports" ? { reportKey: loc.reportKey } : {}),
          ...(loc.tasks ? { tasks: loc.tasks } : {}),
          ...(loc.git ? { git: loc.git } : {}),
          ...(loc.pluginState ? { pluginState: loc.pluginState } : {}),
        });
      }
      return loc;
    },
    [],
  );

  const buildGlobalLocation = useCallback(
    (
      view: GlobalViewId,
      subOverride?: {
        guidance?: GuidanceSubRoute;
        tools?: ToolsSubRoute;
      },
    ): NavLocation => {
      const cacheKey = `global:${view}`;
      const cached = lastSubRef.current.get(cacheKey);
      const loc: Extract<NavLocation, { kind: "global" }> = {
        kind: "global",
        view,
      };
      if (view === "guidance") {
        const merged: GuidanceSubRoute = {
          scopeTab: "bots",
          ...cached?.guidance,
          ...subOverride?.guidance,
        };
        loc.guidance = merged;
      } else if (view === "tools") {
        const merged: ToolsSubRoute = {
          subTab: "tools",
          ...cached?.tools,
          ...subOverride?.tools,
        };
        loc.tools = merged;
      }
      if (subOverride) {
        lastSubRef.current.set(cacheKey, {
          ...(cached ?? {}),
          ...(loc.guidance ? { guidance: loc.guidance } : {}),
          ...(loc.tools ? { tools: loc.tools } : {}),
        });
      }
      return loc;
    },
    [],
  );

  const commitHistory = useCallback((next: NavLocation, mode: "push" | "replace" = "push") => {
    const updated =
      mode === "replace"
        ? replaceHistory(historyRef.current, next)
        : pushHistory(historyRef.current, next);
    historyRef.current = updated;
    setHistoryState(updated);
    if (mode === "push") {
      setNavApply(null);
    }
  }, []);

  const isLocationValid = useCallback((loc: NavLocation): boolean => {
    if (loc.kind === "global") return true;
    if (!topicsRef.current.some(t => t.id === loc.topicId)) return false;
    // 已关闭的页签不再通过历史栈复活：关闭页签即丢弃它的浏览现场。
    if (!openTabIdsRef.current.includes(loc.topicId)) return false;
    if (loc.module.startsWith("plugin:")) {
      const pid = loc.module.slice("plugin:".length);
      return enabledPluginIdsRef.current.has(pid);
    }
    return true;
  }, []);

  const [chatJump, routeChat] = useState<{topicId:string;sessionId:string;messageId?:string}>();
  const applyLocation = useCallback((loc: NavLocation, sourceSessionId?: string, reportIndex?: TopicReportsPayload) => {
    const chatTarget = loc.kind === "topic" && loc.module === "sessions" && loc.chat
      ? { topicId: loc.topicId, ...loc.chat } : undefined;
    routeChat(chatTarget);
    setSwitcherOpen(false);
    const seq = ++navApplySeqRef.current;
    // 定位到具体会话或消息只切换聊天。回退到纯聊天页面仍可收起右栏。
    pendingPaneSeq.current = loc.kind === "topic" && isChatSurface(loc.module) && !chatTarget ? seq : null;
    const sessionId = loc.kind === "topic" ? sourceSessionId ?? windows.focusedSession(loc.topicId) : undefined;
    setNavApply({ seq, location: loc, sessionId, reportIndex });

    if (loc.kind === "global") {
      if (loc.view === "guidance" && loc.guidance) {
        lastSubRef.current.set("global:guidance", { guidance: loc.guidance });
      } else if (loc.view === "tools" && loc.tools) {
        lastSubRef.current.set("global:tools", { tools: loc.tools });
      }
      setGlobalView(loc.view);
      return;
    }

    const cacheKey = `topic:${loc.topicId}:${loc.module}`;
    lastSubRef.current.set(cacheKey, {
      ...(loc.tasks ? { tasks: loc.tasks } : {}),
      ...(loc.reportKey ? { reportKey: loc.reportKey } : {}),
      ...(loc.git ? { git: loc.git } : {}),
      ...(loc.pluginState ? { pluginState: loc.pluginState } : {}),
    });

    const key = winKey("topic", loc.topicId);
    const detached = sessionId && (windows.get(winKey("session", loc.topicId, sessionId))
      || windows.get(winKey("pane", loc.topicId, sessionId)));
    if (!detached && windows.get(key)) windows.focus(key);
    else if (!detached) {
      setGlobalView(null);
      setActiveTopicId(loc.topicId);
    }
    setSessions(prev => {
      const existing = prev[loc.topicId] ?? defaultSession(loc.topicId);
      return {
        ...prev,
        [loc.topicId]: {
          ...existing,
          activeModule: loc.module,
          ...(loc.module === "files" ? { filePath: loc.filePath ?? "" } : {}),
          lastActiveAt: Date.now(),
        },
      };
    });
    setAliveTopicIds(prev => {
      const without = prev.filter(id => id !== loc.topicId);
      return [loc.topicId, ...without].slice(0, MAX_ALIVE_TOPICS);
    });
    if (loc.module.startsWith("plugin:")) {
      touchPluginFrame(loc.topicId, loc.module.slice("plugin:".length));
    }
    setOpenTabIds(prev => (prev.includes(loc.topicId) ? prev : [...prev, loc.topicId]));
  }, [touchPluginFrame]);

  const activePage = activeTopicId ? sessions[activeTopicId]?.activeModule : undefined;
  const {visit, pending:currentVisit, start:restoreVisit, dismiss:dismissOrigin, located} = useResourceNavigation({
    topicId:globalView ? null : activeTopicId, module:"sessions", activePage,
    topics,plugins:managerState?.pluginGeneration ? plugins : [],toast:showToast,
    paneGuard(source, page) {
      if (currentPaneLocation(source) === undefined) return "hidden";
      if (page === "reports" && isReportEditing(source.topicId)) return "editing";
      if (page && page !== "files" && page !== "sessions") {
        const owner = mountedPanes[source.topicId]?.[page]?.dataset.outletSession;
        if (owner && owner !== source.sessionId) return "busy";
      }
    },
    remember:loc=>commitHistory(loc,"replace"),
    navigate:(loc,mode,source,index)=>{commitHistory(loc,mode);applyLocation(loc,source,index);},
  });
  const navigateHistory = useCallback(
    (direction: HistoryDirection, source: HistoryTriggerSource) => {
      if (!navDeduplicatorRef.current.shouldTrigger(source, direction)) return;
      // 原生对话框挡得住点击，鼠标侧键和桌面历史快捷键仍可能卸载未保存的草稿。
      const editor = document.querySelector("dialog.db-profile[open]");
      if (editor) {
        if (direction === "back") editor.dispatchEvent(new Event("cancel", { cancelable: true }));
        return;
      }
      const { state: nextState, target } = stepHistory(historyRef.current, direction, isLocationValid);
      if (!target) return;
      historyRef.current = nextState;
      setHistoryState(nextState);
      restoreVisit(target);
      applyLocation(target);
    },
    [applyLocation, isLocationValid, restoreVisit],
  );

  /** 插件 iframe 上报的鼠标侧键/键盘导航：复用宿主既有去重器与历史栈。 */
  const handlePluginHistoryTrigger = useCallback(
    (direction: "back" | "forward", source: "dom-mouse" | "dom-keyboard") => {
      navigateHistory(direction, source);
    },
    [navigateHistory],
  );

  /** 插件 iframe 上报的快捷键（当前仅课题速切）。 */
  const handlePluginShortcut = useCallback((key: string) => {
    if (key === "topic-switcher") {
      setSwitcherOpen(true);
      setSwitcherQuery("");
    }
  }, []);

  // Mouse side buttons (XBUTTON1 = 3 Back, XBUTTON2 = 4 Forward) + Electron IPC + Keyboard shortcuts
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        navigateHistory("back", "dom-mouse");
      } else if (e.button === 4) {
        e.preventDefault();
        navigateHistory("forward", "dom-mouse");
      }
    };
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    };
    const onKeyNav = (e: KeyboardEvent) => {
      if (e.repeat || isImeKey(e)) return;
      const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform);
      const isBack =
        e.key === "BrowserBack" ||
        (!isMac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowLeft") ||
        (isMac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "[");
      const isForward =
        e.key === "BrowserForward" ||
        (!isMac && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowRight") ||
        (isMac && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key === "]");
      if (isBack || isForward) {
        e.preventDefault();
        navigateHistory(isBack ? "back" : "forward", "dom-keyboard");
      }
    };

    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("auxclick", onAuxClick, true);
    window.addEventListener("keydown", onKeyNav);
    const unsubIpc = window.dashbear?.onHistoryNavigate?.(payload => {
      if (payload?.direction === "back" || payload?.direction === "forward") {
        navigateHistory(payload.direction, payload.source ?? "ipc-app-command");
      }
    });

    return () => {
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("auxclick", onAuxClick, true);
      window.removeEventListener("keydown", onKeyNav);
      unsubIpc?.();
    };
  }, [navigateHistory]);

  function openMemorySettings() {
    setSettingsSection("memory");
    setSettingsOpen(true);
  }

  const openGlobalView = useCallback(
    (view: GlobalViewId) => {
      if (view === "guidance") {
        setSettingsOpen(false);
        dismissOrigin();
        setGlobalView("guidance");
        commitHistory(buildGlobalLocation("guidance"), "push");
        return;
      }
      setSettingsSection(view);
      setSettingsOpen(true);
    },
    [buildGlobalLocation, commitHistory, dismissOrigin],
  );

  useEffect(() => {
    const configureMiniMax = () => { setAgentTarget("mcode"); openGlobalView("agents"); };
    window.addEventListener("dashbear:mcode-configure", configureMiniMax);
    return () => window.removeEventListener("dashbear:mcode-configure", configureMiniMax);
  }, [openGlobalView]);

  const selectTopic = useCallback((topicId: string, moduleOverride?: TopicModuleId) => {
    const key = winKey("topic", topicId);
    if (windows.get(key)) { windows.focus(key); return; }
    dismissOrigin();
    pendingPaneSeq.current = null;
    const existing = sessionsRef.current[topicId];
    const targetModule = moduleOverride ?? entryModule(existing?.activeModule);
    if (targetModule.startsWith("plugin:")) {
      touchPluginFrame(topicId, targetModule.slice("plugin:".length));
    }
    setActiveTopicId(topicId);
    setGlobalView(null);
    setSessions(prev => {
      const current = prev[topicId];
      if (current) {
        return {
          ...prev,
          [topicId]: {
            ...current,
            activeModule: targetModule,
            refreshToken: current.refreshToken + 1,
            lastActiveAt: Date.now(),
          },
        };
      }
      const created = defaultSession(topicId);
      created.activeModule = targetModule;
      return { ...prev, [topicId]: created };
    });
    setAliveTopicIds(prev => {
      const without = prev.filter(id => id !== topicId);
      return [topicId, ...without].slice(0, MAX_ALIVE_TOPICS);
    });
    // 点一个课题开一个页签：已打开则只激活，不重复开、不改顺序。
    setOpenTabIds(prev => openTab({ open: prev, active: null }, topicId).open);
    commitHistory(buildTopicLocation(topicId, targetModule), "push");
  }, [buildTopicLocation, commitHistory, touchPluginFrame, dismissOrigin]);

  const recordTopicLocation = useCallback(
    (
      topicId: string,
      module: TopicModuleId,
      sub?: {
        tasks?: TasksSubRoute;
        reportKey?: string;
        filePath?: string;
        git?: GitSubRoute;
        pluginState?: Record<string, unknown>;
      },
      mode: "push" | "replace" = "push",
    ) => {
      const loc = buildTopicLocation(topicId, module, sub);
      // Hidden Keep-Alive slots/modules may finish background refreshes; only mutate active history for the visible view.
      const isVisibleTopic = !globalViewRef.current && activeTopicIdRef.current === topicId;
      if (!isVisibleTopic) return;
      const current = currentVisit.current;
      if (module.startsWith("plugin:")) {
        if (sessionsRef.current[topicId]?.activeModule !== module) return;
        // The explicit destination is already in history. Initial iframe navigation
        // describes that destination, never a second Back stop.
        if (current?.module === module && current.link) return;
      } else if (current && (current.module !== module ||
          (module === "tasks" && (sub?.tasks?.runId !== (current.link?.key ?? current.confirmedKey) ||
            (sub?.tasks?.docPath && sub.tasks.docPath !== current.docPath))) ||
          (module === "files" && sub?.filePath !== (current.link?.path ?? current.confirmedKey)))) {
        dismissOrigin();
      }
      if (mode === "replace") {
        const currentMod = sessionsRef.current[topicId]?.activeModule ?? "sessions";
        if (currentMod !== module) return;
      }
      commitHistory(loc, mode);
    },
    [buildTopicLocation, commitHistory,currentVisit,dismissOrigin],
  );

  /** 插件上报导航现场：写入统一历史栈与现场缓存。 */
  const handlePluginNavigate = useCallback(
    (
      topicId: string,
      pluginId: string,
      state: Record<string, unknown>,
      mode: "push" | "replace",
    ) => {
      const key = topicId + "::" + pluginId;
      pluginStateCacheRef.current.set(key, { ...pluginStateCacheRef.current.get(key), ...state });
      recordTopicLocation(topicId, `plugin:${pluginId}`, { pluginState: state }, mode);
    },
    [recordTopicLocation],
  );

  const recordGlobalSub = useCallback(
    (
      view: GlobalViewId,
      sub: {
        guidance?: GuidanceSubRoute;
        tools?: ToolsSubRoute;
      },
      mode: "push" | "replace" = "push",
    ) => {
      const loc = buildGlobalLocation(view, sub);
      if (globalViewRef.current !== view) return;
      commitHistory(loc, mode);
    },
    [buildGlobalLocation, commitHistory],
  );

  const applyTopics = useCallback((list: TopicRecord[]) => {
    setTopicReadFailed(false);
    setGuideOpen(open => open ?? showOnFirstVisit(hasResearchTopics(list)));
    setTopics(list);

    const validIds: string[] = list.map((t: TopicRecord) => t.id);

    if (!tabsRestoredRef.current) {
      // 课题列表为空（内核尚未就绪）时先不恢复，等拿到真实列表再读持久化，避免清空已保存的页签。
      if (list.length === 0) return;

      let restored: TopicTabsState | null = null;
      const rawTabs = window.localStorage.getItem(TOPIC_TABS_STORAGE_KEY);
      if (rawTabs !== null) {
        try {
          restored = parseTabsState(JSON.parse(rawTabs), validIds);
        } catch {
          restored = null;
        }
      }
      if (restored === null) {
        // 一次性迁移：旧版只记「上次打开的课题」，把它当作唯一已打开的页签。
        const legacy = window.localStorage.getItem(LEGACY_LAST_TOPIC_KEY);
        restored =
          legacy !== null && validIds.includes(legacy)
            ? { open: [legacy], active: legacy }
            : emptyTabsState();
      }

      let pinned: string[] = [];
      const rawPinned = window.localStorage.getItem(PINNED_TOPICS_STORAGE_KEY);
      if (rawPinned !== null) {
        try {
          pinned = parsePinnedTopics(JSON.parse(rawPinned), validIds);
        } catch {
          pinned = [];
        }
      }

      tabsRestoredRef.current = true;
      setOpenTabIds(restored.open);
      setPinnedTopicIds(pinned);
      setActiveTopicId(restored.active);
      const target = restored.active;
      if (target) {
        setSessions(prev => (prev[target] ? prev : { ...prev, [target]: defaultSession(target) }));
        setAliveTopicIds(prev => [target, ...prev.filter(id => id !== target)].slice(0, MAX_ALIVE_TOPICS));
        if (historyRef.current.entries.length === 0 && !globalViewRef.current) {
          const mod = sessionsRef.current[target]?.activeModule ?? "sessions";
          commitHistory(buildTopicLocation(target, mod), "replace");
        }
      }
      return;
    }

    // 之后的刷新只剔除已不存在的课题，不改页签顺序、当前页签与置顶。
    const reconciled = reconcileTabs(
      { open: openTabIdsRef.current, active: activeTopicIdRef.current },
      validIds,
    );
    if (reconciled.open.length !== openTabIdsRef.current.length) setOpenTabIds(reconciled.open);
    if (reconciled.active !== activeTopicIdRef.current) setActiveTopicId(reconciled.active);
    setPinnedTopicIds(prev => {
      const valid = new Set(validIds);
      return prev.some(id => !valid.has(id)) ? prev.filter(id => valid.has(id)) : prev;
    });
  }, [buildTopicLocation, commitHistory]);

  const refreshTopics = useMemo(
    () => createTopicRefresh(() => window.dashbear.listTopics(), applyTopics, () => setTopicReadFailed(true)),
    [applyTopics],
  );
  const pluginRequest = useRef(0);
  const refreshPlugins = useCallback(() => {
    const request = ++pluginRequest.current;
    void window.dashbear.listPlugins().then(list => {
      if (request === pluginRequest.current && Array.isArray(list)) setPlugins(list);
    }, () => {});
  }, []);
  const refreshTopicsAndPlugins = useCallback(() => {
    refreshPlugins();
    return refreshTopics(true);
  }, [refreshPlugins, refreshTopics]);

  const showingAll = !globalView && !activeTopicId;
  const stateReady = managerState !== null;
  useEffect(() => {
    if (switcherOpen && !showingAll && stateReady) void refreshTopics.forSwitcher();
  }, [switcherOpen, showingAll, stateReady, refreshTopics]);
  useEffect(() => {
    if (showingAll && stateReady) return watchAllTopics(refreshTopics);
  }, [showingAll, stateReady, refreshTopics]);

  useEffect(() => {
    let alive = true;
    let initialized = false;
    let previousGeneration: number | undefined;
    const receive = (next: ManagerState) => {
      setManagerState(next);
      if (!initialized || next.pluginGeneration !== previousGeneration) refreshPlugins();
      previousGeneration = next.pluginGeneration;
      if (next.kernel.state === "running") {
        // Initial entry is handled by watchAllTopics when the manager becomes ready.
        if (initialized || globalViewRef.current || activeTopicIdRef.current) void refreshTopics();
      }
      initialized = true;
    };
    void window.dashbear.getState().then(s => {
      if (alive && !initialized) receive(s);
    });
    const unsubscribe = window.dashbear.onState(receive);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [refreshPlugins, refreshTopics]);

  const activeTopic = useMemo(
    () => topics.find(t => t.id === activeTopicId) ?? null,
    [topics, activeTopicId],
  );

  const activeSession = activeTopicId ? (sessions[activeTopicId] ?? defaultSession(activeTopicId)) : null;

  const updateTopicSession = useCallback((topicId: string, patch: Partial<TopicWorkspaceSession>) => {
    setSessions(prev => ({
      ...prev,
      [topicId]: {
        ...(prev[topicId] ?? defaultSession(topicId)),
        ...patch,
        lastActiveAt: Date.now(),
      },
    }));
  }, []);

  const setPaneExpanded = useCallback((activeTopicId: string, expanded: boolean) => {
    if (!activeTopicId) return;
    setSessions(prev => {
      const session = prev[activeTopicId];
      if (!session || !!session.paneExpanded === expanded) return prev;
      return { ...prev, [activeTopicId]: { ...session, paneExpanded: expanded } };
    });
  }, []);

  const readingSource = globalView ? globalViewTitles[globalView]
    : plugins.find(p => activeSession?.activeModule === "plugin:" + p.manifest.id)?.manifest.displayName
      ?? ({ overview: "概览", tasks: "任务", reports: "报告", files: "文件", git: "Git", sessions: "课题 Bot" } as Record<string, string>)[activeSession?.activeModule ?? ""]
      ?? activeTopic?.title ?? "课题";
  const cancelReveal = useRef<(() => void) | undefined>(undefined);
  // 课题第一次激活时只建立本机主聊天指针。后台失败由打开会话时重新查询和展示。
  useEffect(() => () => cancelReveal.current?.(), [activeTopicId]);
  // 保留跨课题的轻状态活动索引（工作中 / 工作完成 / 待答 / 重启中断），仅在投影变化时刷新主壳，不持有正文与草稿。
  const [topicActivity, setTopicActivity] = useState<TopicActivityMap>({});
  const [resumingInterrupted, setResumingInterrupted] = useState(false);
  const [activitySync] = useState(() => createTopicActivitySync(setTopicActivity));
  const interruptedSessions = useMemo(() => listInterruptedSessions(topicActivity), [topicActivity]);
  const interruptedTooltip = useMemo(() => {
    if (!interruptedSessions.length) return "";
    const topicTitleById = new Map(topics.map((t) => [t.id, t.title]));
    const items = interruptedSessions.slice(0, 5).map((item) => {
      const topicName = topicTitleById.get(item.topicId);
      const roleTag = item.role === "home" ? "主干" : item.title;
      return topicName ? `${topicName}·${roleTag}` : roleTag;
    });
    const more = interruptedSessions.length > 5 ? ` 等 ${interruptedSessions.length} 个` : "";
    return `一键无感恢复 ${interruptedSessions.length} 个中断会话（${items.join("、")}${more}）`;
  }, [interruptedSessions, topics]);
  const handleGlobalResumeInterrupted = useCallback(async () => {
    if (resumingInterrupted || !interruptedSessions.length) return;
    setResumingInterrupted(true);
    try {
      const res = await window.dashbear.chat.resumeInterruptedWorkers({});
      if (res?.count) showToast(`已恢复 ${res.count} 个中断会话`);
      await activitySync.refresh(() => window.dashbear.chat.listTopicActivity());
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setResumingInterrupted(false);
    }
  }, [interruptedSessions.length, resumingInterrupted, showToast, activitySync]);
  useEffect(() => {
    const chat = window.dashbear.chat;
    const refresh = () => void activitySync.refresh(() => chat.listTopicActivity()).catch(() => {});
    const dispose = chat.onSessionChanged((row) => activitySync.update([row]), () => {
      if (activitySync.offline()) refresh();
    });
    refresh();
    return () => {
      activitySync.cancel();
      dispose();
    };
  }, [activitySync]);
  useEffect(() => {
    if (chatJump && (chatJump.topicId !== activeTopicId || globalView || activeSession?.activeModule !== "sessions"))
      routeChat(undefined);
  }, [chatJump, activeTopicId, globalView, activeSession?.activeModule]);
  function answerTopic(topicId: string) {
    const summary = summarizeTopicActivity(topicActivity, topicId);
    const sessionId = summary.pendingSessionId;
    if (!sessionId) return;
    selectTopic(topicId, "sessions");
    routeChat({ topicId, sessionId });
  }
  function openDecisionTopicSession(topicId: string) {
    const summary = summarizeTopicActivity(topicActivity, topicId);
    const target = summary.decisionSessions[0];
    if (!target) {
      activateTopicTab(topicId);
      return;
    }
    selectTopic(topicId, "sessions");
    routeChat({ topicId, sessionId: target.sessionId, messageId: target.messageId });
  }
  function openCompletedTopicSession(topicId: string) {
    const summary = summarizeTopicActivity(topicActivity, topicId);
    const target = summary.completedSessions[0];
    if (!target) {
      activateTopicTab(topicId);
      return;
    }
    selectTopic(topicId, "sessions");
    routeChat({ topicId, sessionId: target.sessionId });
  }
  function openWorkingTopicSession(topicId: string) {
    const summary = summarizeTopicActivity(topicActivity, topicId);
    const target = summary.workingSessions[0];
    if (!target) {
      activateTopicTab(topicId);
      return;
    }
    selectTopic(topicId, "sessions");
    routeChat({ topicId, sessionId: target.sessionId });
  }
  const openPage = (topicId: string, module: TopicModuleId, sub?: Parameters<typeof buildTopicLocation>[2]) => {
    dismissOrigin();
    const loc = buildTopicLocation(topicId, module, sub);
    commitHistory(loc, "push");
    applyLocation(loc);
  };

  /**
   * 管理台「新建课题」：经 user-ui 身份调用内核 research_create_topic，
   * 成功后刷新课题列表并直接打开新课题页签，让用户立刻看到登记结果。
   */
  const handleCreateTopic = useCallback(
    async (request: {
      title: string;
      goal: string;
      workspaceRoot: string;
      idempotencyKey: string;
    }, categoryId: string) => {
      const created = await window.dashbear.createTopic(request);
      const topic = created?.topic;
      if (topic === undefined) throw new Error("内核未返回课题记录");
      // 新登记的课题已有权威记录。即使随后的分页刷新中断，也能正常打开它。
      dismissGuide();
      setTopics(prev => prev.some(t => t.id === topic.id) ? prev : [topic, ...prev]);
      // 已登记目录只打开原有课题，不因从其他分类进入而改变归属。
      if (!created.reused && categoryId) {
        setTopicLibrary(prev => ({ ...prev, categories: moveTopic(prev.categories, topic.id, categoryId) }));
      }
      void refreshTopics(true);
      showToast(created.reused ? `已打开已有课题「${topic.title}」，原有信息保持不变` : `已登记课题：${topic.title}`);
      selectTopic(topic.id);
      return topic;
    },
    [refreshTopics, selectTopic, showToast],
  );
  const handleAiTopicReady = useCallback(
    (frame: TopicCreatedFrame, { autoEnter }: { autoEnter: boolean }) => {
      const topic = frame.topic;
      if (!topic?.id) return;
      dismissGuide();
      setTopics(prev => (prev.some(t => t.id === topic.id) ? prev : [topic, ...prev]));
      if (!frame.reused && frame.categoryId) {
        setTopicLibrary(prev => ({
          ...prev,
          categories: moveTopic(prev.categories, topic.id, frame.categoryId!),
        }));
      }
      void refreshTopics(true);
      if (autoEnter) {
        setAiCreator({ open: false, minimized: false, categoryId: UNCATEGORIZED });
        selectTopic(topic.id, "sessions");
        const targetSessionId = frame.homeChatId || frame.existingHomeChatId;
        if (targetSessionId) routeChat({ topicId: topic.id, sessionId: targetSessionId });
        showToast(
          frame.promoted
            ? `课题「${topic.title}」已建好，主 Bot 已无缝接续`
            : `已打开已有课题「${topic.title}」`,
        );
      } else {
        showToast(
          frame.promoted
            ? `课题「${topic.title}」已在后台建好，可随时进入主 Bot`
            : `已找到已有课题「${topic.title}」`,
        );
      }
    },
    [refreshTopics, selectTopic, showToast],
  );

  const handleEnterAiTopic = useCallback(
    (frame: TopicCreatedFrame) => {
      const topic = frame.topic;
      if (!topic?.id) return;
      dismissGuide();
      setTopics(prev => (prev.some(t => t.id === topic.id) ? prev : [topic, ...prev]));
      setAiCreator({ open: false, minimized: false, categoryId: UNCATEGORIZED });
      selectTopic(topic.id, "sessions");
      const targetSessionId = frame.homeChatId || frame.existingHomeChatId;
      if (targetSessionId) routeChat({ topicId: topic.id, sessionId: targetSessionId });
    },
    [selectTopic],
  );

  const handleRenameTopic = async (topic: TopicRecord, title: string) => {
    const { topic: updated } = await window.dashbear.renameTopic({
      topicId: topic.id, expectedVersion: topic.version, title,
    });
    if (updated?.id !== topic.id || !Number.isSafeInteger(updated.version) || updated.version <= topic.version || !updated.title) {
      void refreshTopics(true);
      throw new Error("内核未返回更新后的课题，请刷新后核对名称。");
    }
    refreshTopics.invalidate();
    setTopics(prev => prev.map(t => t.id === updated.id && t.version < updated.version ? updated : t));
    showToast(`课题已重命名为「${updated.title}」`);
  };

  const handleTopicDeleted = (deletedId: string) => {
    forgetEditors(deletedId);
    activitySync.prune(deletedId);
    setTopicLibrary(prev => ({ ...prev, categories: moveTopic(prev.categories, deletedId, UNCATEGORIZED) }));
    setOpenTabIds(prev => prev.filter(id => id !== deletedId));
    setPinnedTopicIds(prev => prev.filter(id => id !== deletedId));
    setAliveTopicIds(prev => prev.filter(id => id !== deletedId));
    setSessions(prev => {
      const next = { ...prev };
      delete next[deletedId];
      return next;
    });
    const pruned = pruneHistory(
      historyRef.current,
      entry => entry.kind !== "topic" || entry.topicId !== deletedId,
    );
    historyRef.current = pruned;
    setHistoryState(pruned);
    setTopics(prev => prev.filter(topic => topic.id !== deletedId));
    setActiveTopicId(null);
  };

  /** 点击页签：已是当前页签时不做任何事（与 VSCode 一致），否则激活它。 */
  const activateTopicTab = useCallback(
    (topicId: string) => {
      if (activeTopicIdRef.current === topicId && !globalViewRef.current) return;
      selectTopic(topicId);
    },
    [selectTopic],
  );

  /** 关闭页签：丢弃该课题的浏览现场；若是当前页签则激活相邻页签，全部关闭后回到全部课题页面。 */
  const closeTopicTab = useCallback(
    (topicId: string) => {
      const current: TopicTabsState = { open: openTabIdsRef.current, active: activeTopicIdRef.current };
      if (!current.open.includes(topicId)) return;
      if (windows.items().some(item => item.topicId === topicId)) {
        const key = winKey("topic", topicId);
        if (windows.get(key)) windows.dock(key);
        else windows.gather(topicId);
        return;
      }
      if (!canCloseEditors(topicId)) return;
      setKept(prev => prev.filter(id => id !== topicId));
      preservePlugins(prev => prev.filter(key => !key.startsWith(topicId + "::")));
      forgetEditors(topicId);
      const next = closeTab(current, topicId);
      const wasActive = current.active === topicId;

      setOpenTabIds(next.open);
      setAliveTopicIds(prev => prev.filter(id => id !== topicId));
      setSessions(prev => {
        const rest = { ...prev };
        delete rest[topicId];
        return rest;
      });
      for (const key of [...pluginStateCacheRef.current.keys()]) {
        if (key.startsWith(topicId + "::")) pluginStateCacheRef.current.delete(key);
      }
      setAlivePluginKeys(prev => prev.filter(key => !key.startsWith(topicId + "::")));
      const pruned = pruneHistory(
        historyRef.current,
        entry => entry.kind !== "topic" || entry.topicId !== topicId,
      );
      historyRef.current = pruned;
      setHistoryState(pruned);

      if (!wasActive) return;
      setGlobalView(null);
      if (next.active === null) {
        setActiveTopicId(null);
        return;
      }
      const neighbor = windows.get(winKey("topic", next.active))
        ? next.open.find(id => !windows.get(winKey("topic", id))) : next.active;
      if (!neighbor) { setActiveTopicId(null); return; }
      setActiveTopicId(neighbor);
      const activeModule = entryModule(sessionsRef.current[neighbor]?.activeModule);
      setSessions(prev => ({ ...prev, [neighbor]: { ...(prev[neighbor] ?? defaultSession(neighbor)), activeModule } }));
      setAliveTopicIds(prev => [neighbor, ...prev.filter(id => id !== neighbor)].slice(0, MAX_ALIVE_TOPICS));
      commitHistory(
        buildTopicLocation(neighbor, activeModule),
        "push",
      );
    },
    [buildTopicLocation, commitHistory],
  );

  /** 拖拽页签改变顺序（不改变当前页签）。 */
  const moveTopicTab = useCallback((fromIndex: number, toIndex: number) => {
    setOpenTabIds(prev => moveTab({ open: prev, active: activeTopicIdRef.current }, fromIndex, toIndex).open);
  }, []);

  /** 打开「全部课题」页面：不关闭任何已打开的页签，只切走当前视图。 */
  const openAllTopicsPage = useCallback(() => {
    if (showingAll) void refreshTopics(true);
    setGlobalView(null);
    setActiveTopicId(null);
  }, [showingAll, refreshTopics]);

  const toggleTopicPin = useCallback((topicId: string) => {
    setPinnedTopicIds(prev => togglePinned(prev, topicId));
  }, []);

  // 页签与置顶状态持久化：下次启动原样恢复（恢复完成前不写，避免覆盖尚未读取的记录）。
  useEffect(() => {
    if (!tabsRestoredRef.current) return;
    const active = activeTopicId !== null && openTabIds.includes(activeTopicId) ? activeTopicId : null;
    window.localStorage.setItem(TOPIC_TABS_STORAGE_KEY, serializeTabsState({ open: openTabIds, active }));
  }, [openTabIds, activeTopicId]);

  useEffect(() => {
    if (!tabsRestoredRef.current) return;
    window.localStorage.setItem(PINNED_TOPICS_STORAGE_KEY, JSON.stringify(pinnedTopicIds));
  }, [pinnedTopicIds]);

  const savedLibrary = useRef(topicLibrary);
  useEffect(() => {
    if (savedLibrary.current === topicLibrary) return;
    try {
      localStorage.setItem(TOPIC_LIBRARY_KEY, JSON.stringify(topicLibrary));
      savedLibrary.current = topicLibrary;
    } catch {
      showToast("课题分类和显示偏好未能保存到本机。", true);
    }
  }, [topicLibrary, showToast]);

  const canHistoryBack = useMemo(
    () => canGoBack(historyState, isLocationValid),
    [historyState, topics, plugins, isLocationValid],
  );
  const canHistoryForward = useMemo(
    () => canGoForward(historyState, isLocationValid),
    [historyState, topics, plugins, isLocationValid],
  );
  const isMacPlatform = useMemo(
    () => /Mac|iPhone|iPad|iPod/i.test(navigator.platform),
    [],
  );

  const enabledPlugins = useMemo(() => plugins.filter(p => p.enabled), [plugins]);
  /** 独立主页仅在对应插件的上下文与插件管理中提供，全局导航不生成插件直达项。 */
  const standalonePlugins = useMemo(
    () => enabledPlugins.filter(p => Boolean(p.manifest.standalone)),
    [enabledPlugins],
  );
  /** 当前模块是否为某个声明了独立主页的插件。 */
  const activeStandalonePlugin = useMemo(() => {
    if (globalView) return null;
    const moduleId = activeSession?.activeModule;
    if (!moduleId || !moduleId.startsWith("plugin:") || !hosts[moduleId as `plugin:${string}`]) return null;
    const pluginId = moduleId.slice("plugin:".length);
    return standalonePlugins.find(p => p.manifest.id === pluginId) ?? null;
  }, [globalView, activeSession?.activeModule, standalonePlugins, hosts]);
  const [openingStandaloneId, setOpeningStandaloneId] = useState<string | null>(null);

  const handleOpenPluginStandalone = useCallback(
    async (pluginId: string, workspaceRoot?: string) => {
      if (openingStandaloneId) return;
      setOpeningStandaloneId(pluginId);
      try {
        const res = await window.dashbear.openPluginStandalone({
          pluginId,
          workspaceRoot: workspaceRoot ?? activeTopic?.workspaceRoot,
        });
        const plugin = plugins.find(p => p.manifest.id === pluginId);
        const label =
          plugin?.manifest.standalone?.label ?? plugin?.manifest.standaloneName ?? pluginId;
        showToast(
          res.started
            ? `已启动并打开 ${label}（${res.uiUrl}）`
            : `已在浏览器打开 ${label}（${res.uiUrl}）`,
        );
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error), true);
      } finally {
        setOpeningStandaloneId(null);
      }
    },
    [openingStandaloneId, activeTopic?.workspaceRoot, plugins, showToast],
  );

  /** 顶部页签栏：固定「全部课题」入口 + 已打开的课题页签（按用户拖拽后的顺序）。 */
  const openTabs = useMemo(
    () =>
      openTabIds
        .map(id => topics.find(t => t.id === id))
        .filter((t): t is TopicRecord => Boolean(t)),
    [openTabIds, topics],
  );

  const filteredSwitcherTopics = useMemo(() => searchTopics(topicIndex, switcherQuery), [topicIndex, switcherQuery]);

  const kernelState = managerState?.kernel?.state ?? "stopped";
  const kernelDescription = kernelState === "running" ? "运行中" :
    kernelState === "starting" ? "启动中" : kernelState === "error" ? "内核异常" : "已停止";
  const resolvedDark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  /** 下发给插件 iframe 的主题与强调色（首帧 URL 与 init 消息共用同一份值）。 */
  const resolvedTheme: "light" | "dark" = theme === "system" ? (resolvedDark ? "dark" : "light") : theme;
  const resolvedAccent: string = accent;

  const globalTitle = globalView ? globalViewTitles[globalView] : null;
  const inGuidance = globalView === "guidance";
  const leaveGuidance = () => activeTopic ? activateTopicTab(activeTopic.id) : openAllTopicsPage();
  const guidanceButton = (
    <button type="button" className="db-icon-btn" data-testid="guidance-open"
      title="AI 指导中心" aria-label="AI 指导中心" aria-pressed={inGuidance}
      onClick={() => inGuidance ? leaveGuidance() : openGlobalView("guidance")}>
      <BookOpenIcon size={16} />
    </button>
  );
  // 没有课题或指导目录时只留全局入口，不改用户在课题页选择的宽度与折叠状态。
  const hasSidebar = !!activeTopic || inGuidance;
  const sidebarRef = useRef<HTMLElement>(null);
  const [floating, setFloating] = useState(false);
  const canFloat = sidebarCollapsed && !!activeTopic && !globalView;
  const sidebarFloating = canFloat && floating;
  const sidebarHidden = sidebarCollapsed && !sidebarFloating;
  const sidebarAction = sidebarFloating ? "固定侧栏" : sidebarHidden ? "展开侧栏" : "折叠侧栏";
  useLayoutEffect(() => {
    if (canFloat && sidebarRef.current) return watchSidebarHover(sidebarRef.current, setFloating);
  }, [canFloat, activeTopicId]);
  const topicSearch = (
    <button type="button" className="db-quick-search" data-testid="topic-switcher-trigger"
      title="搜索切换课题 (Ctrl+K)" aria-keyshortcuts="Control+k"
      onClick={() => { setSwitcherOpen(true); setSwitcherQuery(""); }}>
      <SearchIcon size={16} />搜索课题<kbd>Ctrl K</kbd>
    </button>
  );

  const pendingBot = (
    <>
      <div className="db-nav-group-head"><span className="db-nav-group-label">会话</span></div>
      <button type="button" className="db-nav-item" disabled data-nav-module="sessions">
        <span className="db-nav-item-left"><span className="db-nav-icon"><BotIcon /></span>课题 Bot</span>
      </button>
    </>
  );

  const [showFeedback, setShowFeedback] = useState(false);
  return (
    <div className="db-shell">
      <WindowLayer />
      <header className="db-topbar" data-testid="top-topic-bar">
        <div className="db-brand-left">
          <BrandMark size={27} />
          <span>DashBear</span>
          {window.dashbear.developmentRoot && (
            <span className="db-dev-badge" title={window.dashbear.developmentRoot}>开发版</span>
          )}
        </div>
        <div className="db-brand-actions">
          {hasSidebar && (
            <button
              type="button"
              className="db-icon-btn"
              data-testid="toggle-sidebar-btn"
              onClick={() => setSidebarCollapsed(value => !value)}
              aria-label={sidebarAction}
              title={sidebarAction}
              aria-expanded={!sidebarHidden}
              aria-controls="workspace-sidebar"
            >
              <SidebarToggleIcon size={15} />
            </button>
          )}
        </div>
        <div className="db-topbar-left">
          {/* Browser-style Back / Forward Navigation Controls */}
          <div className="db-nav-history" data-testid="history-nav-controls">
            <button
              type="button"
              className="db-icon-btn"
              data-testid="nav-history-back"
              disabled={!canHistoryBack}
              onClick={() => navigateHistory("back", "button")}
              title={isMacPlatform ? "后退（鼠标侧键 / Cmd+[）" : "后退（鼠标侧键 / Alt+←）"}
              aria-label="后退"
            >
              <ArrowLeftIcon size={15} />
            </button>
            <button
              type="button"
              className="db-icon-btn"
              data-testid="nav-history-forward"
              disabled={!canHistoryForward}
              onClick={() => navigateHistory("forward", "button")}
              title={isMacPlatform ? "前进（鼠标侧键 / Cmd+]）" : "前进（鼠标侧键 / Alt+→）"}
              aria-label="前进"
            >
              <ArrowRightIcon size={15} />
            </button>
          </div>

          {/* 固定入口独立于可滚动的课题页签，切换课题不重置滚动位置。 */}
          <button
            type="button"
            className={`db-tab db-tab-home ${showingAll ? "is-active" : ""}`}
            data-testid="all-topics-entry"
            onClick={openAllTopicsPage}
            aria-current={showingAll ? "page" : undefined}
            title="全部课题"
          >
            <GridIcon size={14} />
            <span className="db-tab-label">全部课题</span>
            <span className="db-tab-count">{topics.length}</span>
          </button>
          <div className="db-tabstrip" data-window-drop="topic" data-testid="topic-tabs-strip"
            onWheel={event => {
              if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.deltaX) {
                event.currentTarget.scrollLeft += event.deltaY;
              }
            }}>
            {openTabs.map((t, index) => {
              const isActiveTab = !globalView && activeTopicId === t.id;
              const isPinned = pinnedTopicIds.includes(t.id);
              // 窄窗仅能显示一字时，优先保留同前缀、同尾课题中真正不同的字符。
              const chars = Array.from(t.title.replace(/\s/g, ""));
              const peers = openTabs.filter(other => other.id !== t.id)
                .map(other => Array.from(other.title.replace(/\s/g, "")));
              const distinct = peers.length ? chars.findIndex((c, i) => peers.every(other => other[i] !== c)) : -1;
              const suffix = distinct >= 0 ? chars.slice(distinct, distinct + 3) : chars.slice(-3);
              const short = peers.length && distinct < 0 ? String(index + 1) : distinct >= 0 ? chars[distinct] : chars.at(-1);
              const activity = summarizeTopicActivity(topicActivity, t.id);
              const pending = activity.pendingCount;
              const decisions = activity.decisionCount;
              const working = activity.workingCount;
              const completed = activity.completedCount;
              const failedSessionId = activity.failedSessionId;
              const tabTip = topicTabTooltip(t.title, activity);
              const compactBadges = [working, completed, failedSessionId, decisions, pending].filter(Boolean).length > 1;
              return (
                <div
                  key={t.id}
                  className={`db-tab ${isActiveTab ? "is-active" : ""} ${dragOverIndex === index ? "is-drag-over" : ""}`}
                  ref={isActiveTab ? revealActiveTab : undefined}
                  data-topic-tab={t.id}
                  data-detached={!!windows.get(winKey("topic", t.id)) || undefined}
                  data-compact-activity={compactBadges || undefined}
                  data-working={working > 0 ? "true" : undefined}
                  data-completed={completed > 0 ? "true" : undefined}
                  data-decision={decisions > 0 ? "true" : undefined}
                  data-pending={pending > 0 ? "true" : undefined}
                  draggable
                  onDragStart={e => {
                    dragIndexRef.current = index;
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", t.id);
                  }}
                  onDragOver={e => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverIndex !== index) setDragOverIndex(index);
                  }}
                  onDragLeave={() => {
                    if (dragOverIndex === index) setDragOverIndex(null);
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    const from = dragIndexRef.current;
                    dragIndexRef.current = null;
                    setDragOverIndex(null);
                    if (from !== null && from !== index) moveTopicTab(from, index);
                  }}
                  onDragEnd={() => {
                    dragIndexRef.current = null;
                    setDragOverIndex(null);
                  }}
                  onAuxClick={e => {
                    if (e.button !== 1) return;
                    e.preventDefault();
                    closeTopicTab(t.id);
                  }}
                  title={tabTip}
                >
                  <button
                    type="button"
                    className="db-tab-main"
                    aria-label={t.title}
                    aria-current={isActiveTab ? "page" : undefined}
                    onClick={() => activateTopicTab(t.id)}
                    title={tabTip}
                  >
                    <FolderIcon size={14} />
                    <span className="db-tab-label">{t.title}</span>
                    <span className="db-tab-suffix" aria-hidden="true">
                      <span>{suffix.join("")}</span><b>{short}</b>
                    </span>
                    {isPinned && <PinIcon size={11} className="db-tab-pin" />}
                  </button>
                  {working > 0 && (
                    <button
                      type="button"
                      className="db-tab-working"
                      data-testid={`topic-tab-working-${t.id}`}
                      title={`${t.title} · ${working} 个 AI 工作中（${activity.workingSessions.slice(0, 3).map(s => s.title).join("、")}），点击查看`}
                      aria-label={`${t.title} · ${working} 个 AI 工作中`}
                      onClick={e => {
                        e.stopPropagation();
                        openWorkingTopicSession(t.id);
                      }}
                    >
                      <span className="db-tab-working-dot" aria-hidden="true" />
                      {working > 1 && <span className="db-tab-working-num">{working}</span>}
                    </button>
                  )}
                  {completed > 0 && (
                    <button
                      type="button"
                      className="db-tab-done"
                      data-testid={`topic-tab-completed-${t.id}`}
                      title={`${t.title} · ${completed} 个会话已完成（${activity.completedSessions.slice(0, 3).map(s => s.title).join("、")}），点击查看`}
                      aria-label={`${t.title} · ${completed} 个会话已完成`}
                      onClick={e => {
                        e.stopPropagation();
                        openCompletedTopicSession(t.id);
                      }}
                    >
                      <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M3.2 8.4l3.1 3.1 6.5-6.8" />
                      </svg>
                      <span>{completed > 1 ? completed : "完成"}</span>
                    </button>
                  )}
                  {failedSessionId && (
                    <button
                      type="button"
                      className="db-tab-done is-failed"
                      title={`${t.title} · 主聊天出错，点击查看`}
                      aria-label={`${t.title} · 主聊天出错`}
                      onClick={e => {
                        e.stopPropagation();
                        selectTopic(t.id, "sessions");
                        routeChat({ topicId: t.id, sessionId: failedSessionId });
                      }}
                    >
                      <b aria-hidden="true">!</b><span>出错</span>
                    </button>
                  )}
                  {decisions > 0 && (
                    <button
                      type="button"
                      className="db-tab-decision"
                      data-testid={`topic-tab-decision-${t.id}`}
                      title={`${t.title} · ${decisions} 项待决策（${activity.decisionSessions[0]?.title || ""}），点击查看`}
                      aria-label={`${t.title} · ${decisions} 项待决策`}
                      onClick={e => {
                        e.stopPropagation();
                        openDecisionTopicSession(t.id);
                      }}
                    >
                      <span className="db-tab-decision-dot" aria-hidden="true" />
                      <span>{decisions > 1 ? `${decisions} 待决策` : "待决策"}</span>
                    </button>
                  )}
                  {pending > 0 && (
                    <button type="button" className="db-chat-pending"
                      title={t.title + " · " + pending + " 待答"}
                      aria-label={t.title + " · " + pending + " 待答"}
                      onClick={() => void answerTopic(t.id)}>
                      {pending}<span> 待答</span>
                    </button>
                  )}
                  {windows.available && <WindowGrip compact item={winItem(t, "topic")} />}
                  <button
                    type="button"
                    className="db-tab-close"
                    data-testid={`topic-tab-close-${t.id}`}
                    onClick={e => {
                      e.stopPropagation();
                      closeTopicTab(t.id);
                    }}
                    title="关闭页签"
                    aria-label={`关闭 ${t.title}`}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              );
            })}

            {globalTitle && (
              <span className="db-tab is-active db-global-title" aria-current="page">
                {inGuidance && <BookOpenIcon size={15} />}
                {globalTitle}
              </span>
            )}
          </div>
        </div>

        <div className="db-topbar-right">
          <WindowMenu owner={window} />
          {interruptedSessions.length > 0 && (
            <button
              type="button"
              className="db-topbar-resume"
              data-testid="topbar-resume-interrupted"
              disabled={resumingInterrupted}
              title={interruptedTooltip}
              aria-label={interruptedTooltip}
              onClick={() => void handleGlobalResumeInterrupted()}
            >
              <span className="db-topbar-resume-dot" aria-hidden="true" />
              <span>
                {resumingInterrupted
                  ? "恢复中…"
                  : interruptedSessions.length === 1
                    ? "恢复中断"
                    : `恢复中断 · ${interruptedSessions.length}`}
              </span>
            </button>
          )}
          <div className="db-topbar-plugin">
            {activeStandalonePlugin && (
              <button
                type="button"
                className="db-btn"
                data-testid={"topbar-open-standalone-" + activeStandalonePlugin.manifest.id}
                aria-label={`打开 ${activeStandalonePlugin.manifest.standaloneName || activeStandalonePlugin.manifest.displayName} 主页`}
                disabled={openingStandaloneId !== null}
                onClick={() => void handleOpenPluginStandalone(activeStandalonePlugin.manifest.id)}
                title={
                  "在独立浏览器窗口打开 " +
                  (activeStandalonePlugin.manifest.standaloneName ||
                    activeStandalonePlugin.manifest.displayName) +
                  " 主页"
                }
              >
                <ExternalLinkIcon size={13} />
                <span>
                  {openingStandaloneId === activeStandalonePlugin.manifest.id
                    ? "启动中..."
                    : "独立窗口打开"}
                </span>
              </button>
            )}
          </div>
          <button
            type="button"
            className="db-icon-btn"
            data-testid="topic-switcher-trigger"
            title="搜索切换课题 (Ctrl+K)"
            aria-label="搜索切换课题"
            aria-keyshortcuts="Control+k"
            onClick={() => {
              setSwitcherOpen(true);
              setSwitcherQuery("");
            }}
          >
            <SearchIcon size={15} />
          </button>
          {activeSession && !globalView && ["overview", "tasks"].includes(activeSession.activeModule) && (
          <button
            type="button"
            className="db-btn db-btn-ghost"
            onClick={() => {
              if (activeTopic && !globalView && activeSession) {
                updateTopicSession(activeTopic.id, { refreshToken: activeSession.refreshToken + 1 });
              }
              void refreshTopicsAndPlugins();
            }}
            title="刷新数据" aria-label="刷新数据"
          >
            <RefreshIcon size={14} />
            <span>刷新</span>
          </button>)}
          {(!hasSidebar || sidebarCollapsed) && (
            <div className="db-topbar-utils">
              {guidanceButton}
              <AgentUsageWidget />
              <button
                type="button"
                className="db-icon-btn"
                data-testid="topbar-theme-toggle"
                onClick={() => setTheme(resolvedDark ? "light" : "dark")}
                aria-label={resolvedDark ? "切换浅色主题" : "切换深色主题"}
                title={resolvedDark ? "切换浅色主题" : "切换深色主题"}
              >
                {resolvedDark ? <SunIcon size={15} /> : <MoonIcon size={15} />}
              </button>
              <button
                type="button"
                className={`db-icon-btn db-settings-trigger-btn ${settingsOpen ? "active" : ""}`}
                data-testid="sidebar-settings-open"
                onClick={() => openGlobalView("appearance")}
                title={`设置 · 内核${kernelDescription}`}
                aria-label="设置"
              >
                <SettingsIcon size={15} />
                <span aria-hidden="true" className={`db-dot is-${kernelState}`} />
              </button>
            </div>
          )}
        </div>
      </header>

      {hasSidebar && (
        <aside
          ref={sidebarRef}
          className={`db-sidebar ${sidebarHidden ? "is-collapsed" : ""} ${isResizingSide ? "is-resizing" : ""}`}
          data-testid="sidebar"
          data-floating={sidebarFloating || undefined}
        >
          {canFloat && !sidebarFloating && (
            <div className="db-sidebar-hover-edge" data-testid="sidebar-hover-edge" aria-hidden="true" />
          )}
          <div
            className="db-sidebar-panes"
            id="workspace-sidebar"
            style={sidebarFloating ? { minWidth: sidebarWidth } : { width: sidebarHidden ? 0 : sidebarWidth }}
          >
            {activeTopic && (
              <div className="db-sidebar-scroll" hidden={inGuidance}>
                <div data-testid="sidebar-workspace-nav">
                  <div ref={setNavHost} data-window-drop="session" data-drop-topic={activeTopic.id} />
                </div>
              </div>
            )}
            {/* 保持课题和会话挂载，两个目录分别保留自己的滚动位置。 */}
            {inGuidance && (
              <div className="db-sidebar-scroll db-guidance-nav" data-testid="guidance-sidebar">
                {topicSearch}
                <button type="button" className="db-nav-item db-guidance-return" data-testid="guidance-return"
                  aria-label={activeTopic ? `返回 ${activeTopic.title}` : "返回全部课题"}
                  title={activeTopic ? `返回 ${activeTopic.title}` : "返回全部课题"}
                  onClick={leaveGuidance}>
                  <ArrowLeftIcon />
                  <span className="db-nav-item-label">返回 {activeTopic?.title ?? "全部课题"}</span>
                </button>
                <div ref={setGuidanceSidebar} />
              </div>
            )}

            {activeTopic && !inGuidance && !sidebarHidden && (
              <div className="db-sidebar-shortcuts">
                <div ref={setArchiveSlot} className="db-sidebar-archive" />
                <div className="db-sidebar-memory">
                  <button type="button" className="db-sidebar-settings-btn" data-testid="topic-memory-open"
                    onClick={() => setMemoryTopic(activeTopic.id)}>
                    <HistoryIcon size={15} />课题记忆
                  </button>
                  {sidebarFloating && (
                    <button type="button" className="db-sidebar-settings-btn" data-testid="sidebar-pin"
                      onClick={() => setSidebarCollapsed(false)}>
                      <PinIcon size={15} />固定侧栏
                    </button>
                  )}
                </div>
              </div>
            )}
            <div className="db-sidebar-footer" data-testid="sidebar-footer" hidden={sidebarCollapsed}>
              <button
                type="button"
                className={`db-sidebar-settings-btn ${settingsOpen ? "is-active" : ""}`}
                data-testid="sidebar-settings-open"
                onClick={() => openGlobalView("appearance")}
                title={`设置 · 内核${kernelDescription}`}
              >
                <span className="db-sidebar-settings-icon">
                  <SettingsIcon size={15} />
                  <span aria-hidden="true" className={`db-dot is-${kernelState}`} />
                </span>
                <span className="db-sidebar-settings-label">设置</span>
              </button>
              <div className="db-sidebar-footer-actions">
                {hasSidebar && !sidebarCollapsed && guidanceButton}
                <AgentUsageWidget />
                <button
                  type="button"
                  className="db-icon-btn"
                  data-testid="topbar-theme-toggle"
                  onClick={() => setTheme(resolvedDark ? "light" : "dark")}
                  aria-label={resolvedDark ? "切换浅色主题" : "切换深色主题"}
                  title={resolvedDark ? "切换浅色主题" : "切换深色主题"}
                >
                  {resolvedDark ? <SunIcon size={15} /> : <MoonIcon size={15} />}
                </button>
              </div>
            </div>
          </div>
          <div
            className={`db-side-edge ${isResizingSide ? "is-dragging" : ""}`}
            data-testid="sidebar-resizer"
            onMouseDown={beginSideResize}
            title="拖拽调整侧栏宽度"
          />
        </aside>
      )}

      <main className={`db-main ${!hasSidebar || sidebarCollapsed ? "is-full" : ""}`}>
        <div className="db-stage">
          <RenderErrorBoundary>
            {/* Keep-Alive LRU Topic Workspace Pool */}
            {[...new Set([...aliveTopicIds, ...kept.filter(id => openTabIds.includes(id)),
              ...detached.map(item => item.topicId), ...(activeTopicId ? [activeTopicId] : [])])].map(tid => {
              const topic = topics.find(t => t.id === tid);
              if (!topic) return null;
              const session = sessions[tid] ?? defaultSession(tid);
              const key = winKey("topic", tid);
              const outer = windows.entry(key);
              const isVisible = !globalView && activeTopicId === tid && !outer;
              const shown = isVisible || !!outer;
              const live = shown || detached.some(item => item.topicId === tid);
              const paneLocation = navApply?.location.kind === "topic" && navApply.location.topicId === tid
                && navApply.location.module === session.activeModule ? navApply.location : undefined;
              return (
                <TopicOwner key={tid} id={tid} mount={mount}>
                  {({ sessionStage, setSessionStage, openHomeRef, mountPage }) => <>
                    {(live || kept.includes(tid) || activeTopicId === tid) && (
                      <Surface name={"nav:" + tid} target={outer?.nav ?? (activeTopicId === tid ? navHost : null)}>
                        <nav className="db-topic-nav" aria-label="课题导航">
                          <React.Suspense fallback={pendingBot}>
                            <TopicPane.Provider value={{
                              mount: mountPage,
                              hosts: mountedPanes[tid],
                              plugins: enabledPlugins,
                              expanded: !!session.paneExpanded,
                              setExpanded: next => setPaneExpanded(tid, next),
                              module: !shown ? undefined : session.activeModule,
                              cancelPending: dismissOrigin,
                              request: paneLocation && navApply && (isTopicPage(paneLocation.module) || paneLocation.module === "sessions")
                                ? {
                                    page: paneLocation.module, seq: navApply.seq, sessionId: navApply.sessionId, path: paneLocation.filePath,
                                    anchor: paneLocation.object?.anchor, preview: paneLocation.preview,
                                    take: () => {
                                      if (pendingPaneSeq.current !== navApply.seq) return false;
                                      pendingPaneSeq.current = null;
                                      return true;
                                    },
                                  } : undefined,
                              select: (module, filePath) => {
                                dismissOrigin();
                                const sub = filePath === undefined ? undefined : { filePath };
                                updateTopicSession(tid, { activeModule: module, ...sub });
                                commitHistory(buildTopicLocation(tid, module, sub), "push");
                              },
                              navigateFile: (filePath, mode) => {
                                updateTopicSession(tid, { filePath, activeModule: "files" });
                                recordTopicLocation(tid, "files", { filePath }, mode);
                              },
                            }}>
                            <Sessions
                              openHomeRef={openHomeRef}
                              key={tid}
                              topic={topic}
                              active={shown && isChatSurface(session.activeModule)}
                              stage={sessionStage}
                              sidebarCollapsed={!outer && sidebarHidden}
                              archiveSlot={isVisible ? archiveSlot : null}
                              chatJump={chatJump?.topicId === tid ? chatJump : undefined}
                              syncPending={activitySync.update}
                              source={readingSource}
                              openRun={(runId, docPath) => {
                                dismissOrigin();
                                if (runId) {
                                  updateTopicSession(tid, { activeModule: "tasks", focusRunId: runId });
                                  openPage(tid, "tasks", { tasks: { runId, docPath: docPath || "README.md", detailTab: "files" } });
                                } else {
                                  openPage(tid, "tasks", { tasks: { runId: null } });
                                }
                              }}
                              openFile={(filePath) => {
                                dismissOrigin();
                                if (!outer) setGlobalView(null);
                                openPage(tid, "files", { filePath });
                              }}
                              openPlugin={(item, sessionId) => {
                                if (!outer) setGlobalView(null);
                                const mod = ("plugin:" + item.pluginId) as TopicModuleId;
                                const loc = linkedLocation(tid, mod, {
                                  key: item.key,
                                  kind: item.objectKind,
                                  path: item.path,
                                  page: item.page,
                                  anchor: item.anchor,
                                });
                                if (sessionId) {
                                  commitHistory({ kind: "topic", topicId: tid, module: "sessions", preview: { sessionId, id: item.id } }, "replace");
                                  restoreVisit(loc, { sessionId });
                                } else {
                                  restoreVisit(loc);
                                }
                                commitHistory(loc, "push");
                                applyLocation(loc, sessionId);
                              }}
                              jump={note => {
                                if (!note.path) return;
                                const filePath = note.path;
                                dismissOrigin();
                                if (!outer) setGlobalView(null);
                                const sessionId = windows.focusedSession(tid);
                                cancelReveal.current?.();
                                if (referenceReader(note) === "files") openPage(tid, "files", { filePath });
                                else requestLink({ topicId: tid, href: encodeURIComponent(filePath), ...(sessionId && {sessionId}) });
                                cancelReveal.current = revealReference(tid, note,
                                  () => showToast("已尝试打开来源，未找到完全匹配的原文。", true), sessionId);
                              }}
                              refreshToken={session.refreshToken ?? 0}
                              activate={() => updateTopicSession(tid, { activeModule: "sessions" })}
                              configure={agent => { setAgentTarget(agent); openGlobalView("agents"); }}
                              notify={showToast}
                            />
                            </TopicPane.Provider>
                          </React.Suspense>
                        </nav>
                      </Surface>
                  )}
                    <Surface inline={!live || shown} name={key} target={outer?.stage}>
                      <TopicWorkspaceSlot
                        hosts={mountedPanes[tid] ?? {}}
                        onOpenLocation={(module, sub) => openPage(tid, module, sub)}
                        sessionStageRef={setSessionStage}
                        visit={visit?.topicId===tid ? visit : undefined}
                        located={located}
                        openHome={() => openHomeRef.current?.()}
                        topic={topic}
                        session={session}
                        visible={live}
                        plugins={plugins}
                        navApply={navApply}
                        onUpdateSession={patch => updateTopicSession(tid, patch)}
                        onNavigateTopicLocation={(module, sub, mode) => recordTopicLocation(tid, module, sub, mode)}
                        onTopicDeleted={handleTopicDeleted}
                        onToast={showToast}
                        alivePluginKeys={preservedPlugins.length ? [...alivePluginKeys, ...preservedPlugins] : alivePluginKeys}
                        pluginGeneration={managerState?.pluginGeneration ?? 0}
                        pluginsRevision={pluginsRevision}
                        resolvedTheme={resolvedTheme}
                        resolvedAccent={resolvedAccent}
                        getPluginState={getPluginState}
                        onPluginNavigate={handlePluginNavigate}
                        onPluginStateSnapshot={handlePluginStateSnapshot}
                        onHistoryTrigger={handlePluginHistoryTrigger}
                        onShortcut={handlePluginShortcut}
                      />
                    </Surface>
                  </>}
                </TopicOwner>
              );
            })}

            {showingAll && (
              <AllTopicsView
                guide={guideOpen ? {
                  state: managerState, settingsOpen, hasTopics: hasResearchTopics(topics), dismiss: dismissGuide,
                  openSettings: section => { setSettingsSection(section); setSettingsOpen(true); },
                } : undefined}
                entries={topicIndex}
                library={topicLibrary}
                onLibraryChange={setTopicLibrary}
                session={topicBrowse.current}
                readFailed={topicReadFailed}
                pinnedTopicIds={pinnedTopicIds}
                openTabIds={openTabIds}
                onOpenTopic={topicId => selectTopic(topicId)}
                onTogglePin={toggleTopicPin}
                onRefresh={() => void refreshTopics(true)}
                onOpenMcp={() => openGlobalView("mcp")}
                onCreateTopic={handleCreateTopic}
                onCreateWithAi={cat =>
                  setAiCreator({ open: true, minimized: false, categoryId: cat || UNCATEGORIZED })
                }
                onRenameTopic={handleRenameTopic}
              />
            )}

            {globalView === "guidance" && (
              <GuidanceView
                sidebar={sidebarCollapsed ? null : guidanceSidebar}
                topics={topics}
                initialTopicId={activeTopic?.id ?? ""}
                initialRoute={lastSubRef.current.get("global:guidance")?.guidance}
                navRequest={
                  navApply && navApply.location.kind === "global" && navApply.location.view === "guidance"
                    ? { seq: navApply.seq, sub: navApply.location.guidance }
                    : null
                }
                onNavChange={(sub, mode) => recordGlobalSub("guidance", { guidance: sub }, mode)}
                onToast={showToast}
              />
            )}
          </RenderErrorBoundary>
        </div>
      </main>

      {memoryTopic !== null && (
        <React.Suspense fallback={null}>
          <TopicMemory key={memoryTopic} topics={topics} topicId={memoryTopic}
            suspended={settingsOpen || showFeedback} selectTopic={setMemoryTopic} openSettings={openMemorySettings} close={() => setMemoryTopic(null)} />
        </React.Suspense>
      )}
      <SettingsModal
        open={settingsOpen}
        section={settingsSection}
        agentTarget={agentTarget}
        state={managerState}
        plugins={plugins}
        toolsNavRequest={
          navApply && navApply.location.kind === "global" && navApply.location.view === "tools"
            ? { seq: navApply.seq, sub: navApply.location.tools }
            : null
        }
        onToolsNavChange={(sub, mode) => recordGlobalSub("tools", { tools: sub }, mode)}
        theme={theme}
        accent={accent}
        onThemeChange={setTheme}
        onAccentChange={setAccent}
        onSelectSection={next => {
          if (next === "agents") setAgentTarget("");
          setSettingsSection(next);
        }}
        onOpenGuide={() => { setMemoryTopic(null); openAllTopicsPage(); setGuideOpen(true); }}
        onOpenFeedback={() => setShowFeedback(true)}
        onClose={() => setSettingsOpen(false)}
        onPluginsUpdated={next => {
          setPlugins(next);
          setPluginsRevision(value => value + 1);
          void refreshTopicsAndPlugins();
        }}
        onStateUpdated={setManagerState}
        onToast={showToast}
      />

      {showFeedback && (
        <React.Suspense fallback={null}>
          <Feedback close={() => setShowFeedback(false)} />
        </React.Suspense>
      )}
      <AiTopicCreatorModal
        open={aiCreator.open}
        minimized={aiCreator.minimized}
        categoryId={aiCreator.categoryId}
        onClose={() => setAiCreator({ open: false, minimized: false, categoryId: UNCATEGORIZED })}
        onMinimize={() => setAiCreator(prev => ({ ...prev, open: false, minimized: true }))}
        onRestore={() => setAiCreator(prev => ({ ...prev, open: true, minimized: false }))}
        onOpenExistingTopic={topicId => selectTopic(topicId, "sessions")}
        onTopicReady={handleAiTopicReady}
        onEnterTopic={handleEnterAiTopic}
        onToast={showToast}
      />
      {/* ===== Topic Quick Switcher Modal (Ctrl+K / All Topics) ===== */}
      {switcherOpen && (
        <div className="db-modal-backdrop" onClick={() => setSwitcherOpen(false)}>
          <div className="db-modal" data-testid="topic-switcher-modal" style={{ width: 540, maxWidth: "92vw" }} onClick={e => e.stopPropagation()}>
            <div className="db-section-head">
              <h3>全部课题（{topics.length}）</h3>
              <button type="button" className="db-btn db-btn-ghost" onClick={() => setSwitcherOpen(false)}>Esc</button>
            </div>
            <input
              ref={switcherInputRef}
              className="db-input"
              style={{ width: "100%" }}
              data-testid="topic-switcher-search"
              value={switcherQuery}
              onChange={e => setSwitcherQuery(e.target.value)}
              placeholder="搜索全部课题的名称、分类、目标或路径…"
              onKeyDown={e => {
                if (e.key === "Enter" && !isImeKey(e) && filteredSwitcherTopics[0]) {
                  selectTopic(filteredSwitcherTopics[0].topic.id);
                  setSwitcherOpen(false);
                }
              }}
            />
            {topicReadFailed && <p role="status">未能刷新完整课题列表，请稍后重试。</p>}
            <div className="db-switcher-list">
              {filteredSwitcherTopics.length === 0 ? (
                <div className="db-empty"><span>没有匹配的课题。</span></div>
              ) : (
                filteredSwitcherTopics.map(({ topic: t, category }) => (
                  <button
                    key={t.id}
                    type="button"
                    className={`db-switcher-item ${t.id === activeTopicId ? "is-active" : ""}`}
                    data-switch-topic={t.id}
                    onClick={() => {
                      selectTopic(t.id);
                      setSwitcherOpen(false);
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13 }}>{t.title}</div>
                      {category && <span className="db-topic-switcher-category">{category.name}</span>}
                      <div style={{ fontSize: 11.5, fontFamily: "var(--db-font-mono)", color: "var(--db-ink-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {t.workspaceRoot}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      {aliveTopicIds.includes(t.id) && <span className="db-pill">状态驻留</span>}
                      {t.id === activeTopicId && <span className="db-pill">当前</span>}
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`db-toast ${toast.isError ? "error" : ""}`} role={toast.isError ? "alert" : "status"} data-testid="app-toast">
          {toast.message}
        </div>
      )}
    </div>
  );
};
