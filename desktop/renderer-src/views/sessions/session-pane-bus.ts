// 会话工作台右侧「工作区侧栏」的轻量事件总线、持久化快照与共享预览类型。
export type ArtifactPreview =
  | {
      kind: "pdf";
      title: string;
      subtitle?: string;
      path: string;
      page?: number;
    }
  | {
      kind: "image";
      title: string;
      subtitle?: string;
      path: string;
      variants?: Array<{ name: string; path?: string; primary?: boolean }>;
    }
  | {
      kind: "markdown";
      title: string;
      subtitle?: string;
      path?: string;
      markdown?: string;
      anchor?: string;
    };

export interface ArtifactTabItem {
  id: string;
  pluginId: string;
  pluginName: string;
  objectKind: string;
  key?: string;
  path?: string;
  page?: number;
  anchor?: string;
  preview: ArtifactPreview;
}

export type SessionPaneRequest =
  | { topicId: string; kind: "file"; path: string; anchor?: string }
  | { topicId: string; kind: "run"; runId: string; path?: string; anchor?: string }
  | { topicId: string; kind: "artifact"; item: ArtifactTabItem }
  | { topicId: string; kind: "terminal" }
  | { topicId: string; kind: "board" };

type Listener = (request: SessionPaneRequest) => void;
const listeners = new Set<Listener>();

export function dispatchSessionPane(request: SessionPaneRequest) {
  listeners.forEach((fn) => fn(request));
}

// "board" is the persisted key of the overview, including pre-migration snapshots.
export const builtInTabs = ["board", "tasks", "reports", "files", "git", "terminal"] as const;
export type PaneTab = typeof builtInTabs[number] | `artifact:${string}`;

function isPaneTab(value: unknown): value is PaneTab {
  return typeof value === "string" && (builtInTabs.some(tab => tab === value) || value.startsWith("artifact:"));
}

export interface SessionPaneSnapshot {
  tab: PaneTab;
  bottomTab: PaneTab | null;
  splitRatio: number;
  filePath: string;
  fileTreeOpen: boolean;
  selectedRunId: string | null;
  runDocPath: string;
  artifacts: ArtifactTabItem[];
  shellId: string | null;
}

const STORAGE_KEY = "dashbear.sessionPane.snapshots.v1";
const MAX_SAVED_PANES = 60;
const paneSnapshots = new Map<string, SessionPaneSnapshot>();
let hydrated = false;

function defaultSnapshot(): SessionPaneSnapshot {
  return {
    tab: "board",
    bottomTab: null,
    splitRatio: 0.5,
    filePath: "",
    fileTreeOpen: true,
    selectedRunId: null,
    runDocPath: "README.md",
    artifacts: [],
    shellId: null,
  };
}

function sanitizeArtifact(raw: unknown): ArtifactTabItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<ArtifactTabItem>;
  if (!item.id || !item.pluginId || !item.preview || typeof item.preview !== "object") return null;
  const preview = item.preview as ArtifactPreview;
  if (preview.kind === "markdown" && typeof preview.markdown === "string" && preview.markdown.length > 16_384) {
    return { ...item, preview: { ...preview, markdown: undefined } } as ArtifactTabItem;
  }
  return item as ArtifactTabItem;
}

function sanitizeSnapshot(raw: unknown): SessionPaneSnapshot {
  const base = defaultSnapshot();
  if (!raw || typeof raw !== "object") return base;
  const s = raw as Partial<SessionPaneSnapshot>;
  const tab = isPaneTab(s.tab) ? s.tab : "board";
  const artifacts = Array.isArray(s.artifacts)
    ? s.artifacts.map(sanitizeArtifact).filter((x): x is ArtifactTabItem => x !== null).slice(-12)
    : [];
  const resolvedTab: PaneTab =
    tab.startsWith("artifact:") && !artifacts.some((a) => `artifact:${a.id}` === tab)
      ? "board"
      : tab;
  const rawBottom = isPaneTab(s.bottomTab) ? s.bottomTab : null;
  const resolvedBottom: PaneTab | null =
    rawBottom &&
    rawBottom !== resolvedTab &&
    (!rawBottom.startsWith("artifact:") || artifacts.some((a) => `artifact:${a.id}` === rawBottom))
      ? rawBottom
      : null;
  const splitRatio =
    typeof s.splitRatio === "number" && Number.isFinite(s.splitRatio)
      ? Math.max(0.22, Math.min(0.78, Math.round(s.splitRatio * 1000) / 1000))
      : 0.5;
  return {
    tab: resolvedTab,
    bottomTab: resolvedBottom,
    splitRatio,
    filePath: typeof s.filePath === "string" ? s.filePath : "",
    fileTreeOpen: typeof s.fileTreeOpen === "boolean" ? s.fileTreeOpen : true,
    selectedRunId: typeof s.selectedRunId === "string" ? s.selectedRunId : null,
    runDocPath: typeof s.runDocPath === "string" && s.runDocPath ? s.runDocPath : "README.md",
    artifacts,
    // PTY 进程不跨重启存活，冷启动时不恢复旧 shellId，避免指向已退出终端。
    shellId: null,
  };
}

function ensureHydrated() {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    for (const [key, value] of Object.entries(parsed)) {
      if (paneSnapshots.size >= MAX_SAVED_PANES) break;
      paneSnapshots.set(key, sanitizeSnapshot(value));
    }
  } catch {}
}

function persistSnapshots() {
  if (typeof window === "undefined") return;
  try {
    const entries = [...paneSnapshots.entries()].slice(-MAX_SAVED_PANES);
    const out: Record<string, SessionPaneSnapshot> = {};
    for (const [k, v] of entries) {
      out[k] = {
        tab: v.tab,
        bottomTab: v.bottomTab,
        splitRatio: v.splitRatio,
        filePath: v.filePath,
        fileTreeOpen: v.fileTreeOpen,
        selectedRunId: v.selectedRunId,
        runDocPath: v.runDocPath,
        artifacts: v.artifacts.map(sanitizeArtifact).filter((x): x is ArtifactTabItem => x !== null).slice(-12),
        shellId: null,
      };
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(out));
  } catch {}
}

export function getSessionPaneSnapshot(topicId: string, sessionId: string): SessionPaneSnapshot {
  ensureHydrated();
  const key = `${topicId}\0${sessionId}`;
  let snap = paneSnapshots.get(key);
  if (!snap) {
    snap = defaultSnapshot();
    paneSnapshots.set(key, snap);
  }
  return snap;
}

export function patchSessionPaneSnapshot(
  topicId: string,
  sessionId: string,
  patch: Partial<SessionPaneSnapshot>,
): SessionPaneSnapshot {
  ensureHydrated();
  const key = `${topicId}\0${sessionId}`;
  const next = { ...getSessionPaneSnapshot(topicId, sessionId), ...patch };
  // Move updated key to the end so LRU cap always retains the most recently used sessions.
  paneSnapshots.delete(key);
  paneSnapshots.set(key, next);
  persistSnapshots();
  return next;
}

export function subscribeSessionPane(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 仅供测试清理内存缓存。 */
export function _resetSessionPaneCacheForTests() {
  paneSnapshots.clear();
  hydrated = false;
}
