// 会话工作台右侧「工作区侧栏」的轻量事件总线与共享预览类型。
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

export type PaneTab = "board" | "files" | "terminal" | `artifact:${string}`;

export interface SessionPaneSnapshot {
  tab: PaneTab;
  filePath: string;
  fileTreeOpen: boolean;
  selectedRunId: string | null;
  runDocPath: string;
  artifacts: ArtifactTabItem[];
  shellId: string | null;
}

const paneSnapshots = new Map<string, SessionPaneSnapshot>();

export function getSessionPaneSnapshot(topicId: string, sessionId: string): SessionPaneSnapshot {
  const key = `${topicId}\0${sessionId}`;
  let snap = paneSnapshots.get(key);
  if (!snap) {
    snap = {
      tab: "board",
      filePath: "",
      fileTreeOpen: true,
      selectedRunId: null,
      runDocPath: "README.md",
      artifacts: [],
      shellId: null,
    };
    paneSnapshots.set(key, snap);
  }
  return snap;
}

export function patchSessionPaneSnapshot(
  topicId: string,
  sessionId: string,
  patch: Partial<SessionPaneSnapshot>,
): SessionPaneSnapshot {
  const next = { ...getSessionPaneSnapshot(topicId, sessionId), ...patch };
  paneSnapshots.set(`${topicId}\0${sessionId}`, next);
  return next;
}

export function subscribeSessionPane(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
