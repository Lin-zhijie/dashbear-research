import { checkpoint, type WebTab } from "../browser/navigation.js";
import type { ChatPreview } from "../interactive/preview.js";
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
  | { kind: "interactive"; topicId: string; source: ChatPreview; accepted: () => void }
  | { kind: "quote-preview"; topicId: string; sessionId: string; text: string; accepted: () => void }
  | { topicId: string; kind: "web"; url: string; accepted?: () => void }
  | { topicId: string; kind: "file"; path: string; anchor?: string }
  | { topicId: string; kind: "run"; runId: string; path?: string; anchor?: string }
  | { topicId: string; kind: "artifact"; item: ArtifactTabItem }
  | { topicId: string; kind: "terminal" }
  | { topicId: string; kind: "board" };

export type RoutedRequest = SessionPaneRequest & { sourceSessionId?: string | undefined };
type Listener = (request: RoutedRequest) => void;
const listeners = new Set<Listener>();

export function dispatchSessionPane(request: RoutedRequest) {
  listeners.forEach((fn) => fn(request));
}

// "board" is the persisted key of the overview, including pre-migration snapshots.
export const builtInTabs = ["board", "tasks", "reports", "files", "git", "terminal"] as const;
export type PluginTab = `plugin:${string}`;
export function isPluginTab(id: string): id is PluginTab {
  return /^plugin:[a-z0-9][a-z0-9-]{0,47}$/.test(id);
}

export type PaneTab = PluginTab | typeof builtInTabs[number] | `artifact:${string}` | WebTab["id"] | "interactive";

function isPaneTab(value: unknown): value is PaneTab {
  return typeof value === "string" && (value === "interactive" || isPluginTab(value) || builtInTabs.some(tab => tab === value) || value.startsWith("artifact:") || value.startsWith("web:"));
}

export interface SessionPaneSnapshot {
  interactive?: ChatPreview | undefined;
  openTabs: PaneTab[];
  tab: PaneTab | null;
  bottomTab: PaneTab | null;
  splitRatio: number;
  filePath: string;
  fileTreeOpen: boolean;
  selectedRunId: string | null;
  runTab: "overview" | "doc" | "patches" | "files";
  runDocPath: string;
  artifacts: ArtifactTabItem[];
  pages: WebTab[];
  shellId: string | null;
}

export type PaneLayout = Pick<SessionPaneSnapshot, "openTabs" | "tab" | "bottomTab">;

export function openPaneTab(layout: PaneLayout, id: PaneTab): PaneLayout {
  if (id === layout.bottomTab || id === layout.tab) return layout;
  const openTabs = layout.openTabs.includes(id) ? layout.openTabs : [...layout.openTabs, id];
  return { openTabs, tab: id, bottomTab: layout.bottomTab };
}

export function closePaneTab(layout: PaneLayout, id: PaneTab): PaneLayout {
  const index = layout.openTabs.indexOf(id);
  if (index < 0) return layout;
  const openTabs = layout.openTabs.filter(tab => tab !== id);
  if (id === layout.tab) {
    const tab = layout.bottomTab ?? openTabs[index] ?? openTabs[index - 1] ?? null;
    return { openTabs, tab, bottomTab: null };
  }
  return { openTabs, tab: layout.tab, bottomTab: id === layout.bottomTab ? null : layout.bottomTab };
}

/** index 是移动后在完整标签列表中的下标。 */
export function movePaneTab(layout: PaneLayout, id: PaneTab, index: number): PaneLayout {
  const from = layout.openTabs.indexOf(id);
  const to = Math.max(0, Math.min(layout.openTabs.length - 1, index));
  if (from < 0 || from === to || !Number.isInteger(to)) return layout;
  const openTabs = [...layout.openTabs];
  openTabs.splice(from, 1);
  openTabs.splice(to, 0, id);
  return { openTabs, tab: layout.tab, bottomTab: layout.bottomTab };
}

const LEGACY_KEY = "dashbear.sessionPane.snapshots.v1";
const STORAGE_KEY = "dashbear.sessionPane.snapshots.v2";
const MAX_SAVED_ARTIFACTS = 12;
const MAX_SAVED_PANES = 60;
const paneSnapshots = new Map<string, SessionPaneSnapshot>();
// 只将实际修改过的布局计入持久化限额，浏览空会话不会挤掉已有记录。
const savedSnapshots = new Map<string, SessionPaneSnapshot>();
let hydrated = false;

function defaultSnapshot(): SessionPaneSnapshot {
  return {
    openTabs: [],
    tab: null,
    bottomTab: null,
    splitRatio: 0.5,
    filePath: "",
    fileTreeOpen: true,
    selectedRunId: null,
    runTab: "overview",
    runDocPath: "README.md",
    artifacts: [],
    pages: [],
    shellId: null,
  };
}

function sanitizeArtifact(raw: unknown): ArtifactTabItem | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<ArtifactTabItem>;
  const preview = item.preview;
  if (typeof item.id !== "string" || !item.id || typeof item.pluginId !== "string" || !item.pluginId ||
      !preview || typeof preview.title !== "string") return null;
  if (preview.kind === "markdown") {
    if (typeof preview.markdown !== "string" || preview.markdown.length > 16_384) {
      if (typeof preview.path !== "string" || !preview.path) return null;
      const { markdown, ...reference } = preview;
      return { ...item, preview: reference } as ArtifactTabItem;
    }
  } else if ((preview.kind !== "image" && preview.kind !== "pdf") || typeof preview.path !== "string" || !preview.path) {
    return null;
  }
  return item as ArtifactTabItem;
}

function sanitizeSnapshot(raw: unknown, legacy = false): SessionPaneSnapshot {
  if (!raw || typeof raw !== "object") return defaultSnapshot();
  const s = raw as Partial<SessionPaneSnapshot>;
  const previews = new Map<PaneTab, ArtifactTabItem>();
  for (const rawItem of Array.isArray(s.artifacts) ? s.artifacts : []) {
    const item = sanitizeArtifact(rawItem);
    if (item) previews.set(`artifact:${item.id}`, item);
  }

  // v1 默认显示概览。仅有默认值时没有明确打开过任何工具。
  const candidates = legacy
    ? [s.tab, s.bottomTab, ...previews.keys()]
    : Array.isArray(s.openTabs) ? s.openTabs : [];
  const opened = new Set<PaneTab>();
  const pages = new Map<PaneTab, WebTab>();
  for (const value of Array.isArray(s.pages) ? s.pages : []) {
    const page = checkpoint(value);
    if (page) pages.set(page.id, page);
  }
  for (const id of candidates) {
    // The message is durable. Don't duplicate executable content in localStorage.
    if (id === "interactive") continue;
    if (typeof id === "string" && id.startsWith("web:") && !pages.has(id)) continue;
    if (isPaneTab(id) && (!id.startsWith("artifact:") || previews.has(id))) opened.add(id);
  }
  const selectedRunId = typeof s.selectedRunId === "string" ? s.selectedRunId : null;
  if (legacy && opened.size === 1 && !selectedRunId) opened.delete("board");

  // An old detail may be on top, below or the only remaining tab.
  // Recover its owner when active. Only genuine workspace tabs can split.
  const owner = typeof s.tab === "string" && s.tab.startsWith("inspector:")
    ? "plugin:" + s.tab.slice("inspector:".length) : null;
  if (owner && isPluginTab(owner)) opened.add(owner);
  const tab = owner && isPluginTab(owner) ? owner : s.tab && opened.has(s.tab) ? s.tab : opened.values().next().value ?? null;
  const lower = s.bottomTab;
  // The old host also swapped the workspace to the bottom on focus.
  const detachedPair = lower && isPluginTab(lower)
    && candidates.some(id => id === "inspector:" + lower.slice("plugin:".length));
  const bottomTab = lower && lower !== tab && opened.has(lower) && !detachedPair ? lower : null;
  // 优先保留分栏中的预览，再从最近加入的预览中补足。标签顺序独立于淘汰顺序。
  const retained = new Set<PaneTab>();
  for (const id of [tab, bottomTab, ...[...previews.keys()].reverse()]) {
    if (id && opened.has(id) && previews.has(id)) retained.add(id);
    if (retained.size === MAX_SAVED_ARTIFACTS) break;
  }
  const artifacts = [...previews].filter(([id]) => retained.has(id)).map(([, item]) => item);
  const openTabs = [...opened].filter(id => !id.startsWith("artifact:") || retained.has(id));
  const splitRatio =
    typeof s.splitRatio === "number" && Number.isFinite(s.splitRatio)
      ? Math.max(0.22, Math.min(0.78, Math.round(s.splitRatio * 1000) / 1000))
      : 0.5;
  return {
    openTabs,
    tab,
    bottomTab,
    splitRatio,
    filePath: typeof s.filePath === "string" ? s.filePath : "",
    fileTreeOpen: typeof s.fileTreeOpen === "boolean" ? s.fileTreeOpen : true,
    selectedRunId,
    runTab: s.runTab === "doc" || s.runTab === "patches" || s.runTab === "files" ? s.runTab : "overview",
    runDocPath: typeof s.runDocPath === "string" && s.runDocPath ? s.runDocPath : "README.md",
    artifacts,
    pages: [...pages.values()].filter(page => opened.has(page.id)),
    // PTY 进程不跨重启存活，冷启动时不恢复旧 shellId，避免指向已退出终端。
    shellId: null,
  };
}

function ensureHydrated() {
  if (hydrated) return;
  hydrated = true;
  if (typeof window === "undefined") return;
  try {
    const current = window.localStorage.getItem(STORAGE_KEY);
    const raw = current ?? window.localStorage.getItem(LEGACY_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    for (const [key, value] of Object.entries(parsed).slice(-MAX_SAVED_PANES)) {
      const snapshot = sanitizeSnapshot(value, current == null);
      paneSnapshots.set(key, snapshot);
      savedSnapshots.set(key, snapshot);
    }
  } catch {}
}

function persistSnapshot(key: string, snapshot: SessionPaneSnapshot) {
  if (typeof window === "undefined") return;
  try {
    savedSnapshots.delete(key);
    savedSnapshots.set(key, sanitizeSnapshot(snapshot));
    if (savedSnapshots.size > MAX_SAVED_PANES) savedSnapshots.delete(savedSnapshots.keys().next().value!);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(savedSnapshots)));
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
  const key = `${topicId}\0${sessionId}`;
  const current = getSessionPaneSnapshot(topicId, sessionId);
  const next = { ...current, ...patch };
  if (patch.openTabs) next.openTabs = patch.openTabs.filter(isPaneTab);
  if (next.tab && !isPaneTab(next.tab)) next.tab = current.tab;
  if (next.bottomTab && !isPaneTab(next.bottomTab)) next.bottomTab = null;
  // 兼容只指定目标页的旧调用方。显式传入的空列表始终生效。
  if (!patch.openTabs) {
    for (const id of [next.tab, next.bottomTab]) {
      if (id && !next.openTabs.includes(id)) next.openTabs = [...next.openTabs, id];
    }
  }
  paneSnapshots.set(key, next);
  persistSnapshot(key, next);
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
  savedSnapshots.clear();
  hydrated = false;
}
