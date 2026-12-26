import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ImageReader, MarkdownReader, PdfReader, TextReader, prepareMarkdown } from "@dashbear/document-kit";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import type { ChatSession } from "../../chat-types.js";
import type { RunFileItem, TopicRecord } from "../../types.js";
import {
  ActivityIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  GitBranchIcon,
  HistoryIcon,
  ListChecksIcon,
  OverviewIcon,
  RefreshIcon,
  SparklesIcon,
  TerminalIcon,
  UsersIcon,
} from "../../icons.js";
import { requestLink } from "../../links.js";
import { dirty, sessionEditableFilesFor } from "../file-editors.js";
import { RoleIcon } from "../RoleUI.js";
import { topicImageUrl, TopicMarkdown, useTopicImages } from "../TopicMarkdown.js";
import { compareWorkersStable, providers, sessionDisplayState } from "./logic.js";
import {
  getSessionPaneSnapshot,
  patchSessionPaneSnapshot,
  subscribeSessionPane,
  type ArtifactTabItem,
  type PaneTab,
} from "./session-pane-bus.js";
import { computeTopTabClick } from "../right-split-dock.js";
import {
  SplitDockBottomHeader,
  SplitDockDivider,
  SplitDockDropOverlay,
  SplitVerticalIcon,
  useRightSplitDock,
} from "../RightSplitDock.js";
import SessionConsole from "../SessionConsole.js";
import "./session-right-pane.css";

const TopicFilesView = lazy(() => import("../TopicFilesView.js").then((m) => ({ default: m.TopicFilesView })));

export type { PaneTab };

interface Props {
  topic: TopicRecord;
  session: ChatSession;
  sessions?: ChatSession[];
  open: boolean;
  onToggleOpen: (next: boolean) => void;
  refreshToken: number;
  onSelectSession?: (sessionId: string, anchor?: string) => void;
  onOpenRunPage: (runId: string, docPath?: string) => void;
  onOpenFilePage: (path: string) => void;
  onOpenPluginPage: (item: ArtifactTabItem) => void;
  onNotify: (message: string, error?: boolean) => void;
  onBoardCount?: (counts: { attention: number; active: number }) => void;
}

const WIDTH_KEY = "dashbear.sessionPane.width";

function relativeTime(iso?: string | number): string {
  if (!iso) return "";
  const ts = typeof iso === "number" ? iso : Date.parse(iso);
  const diff = Date.now() - ts;
  if (!Number.isFinite(diff) || diff < 0) return "刚刚";
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins}分前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}时前`;
  const days = Math.floor(hours / 24);
  return `${days}天前`;
}

function runTypeLabel(type?: string): { text: string; cls: string } {
  if (type === "change") return { text: "变更", cls: "is-change" };
  if (type === "explore") return { text: "探索", cls: "is-explore" };
  return { text: "日常", cls: "" };
}

export interface BoardRunItem {
  id: string;
  title: string;
  goal: string;
  runType: string;
  status: string;
  disposition?: string;
  queue: string;
  progressSummary: string;
  updatedAt?: string;
  createdAt?: string;
  unlandedPatches: number;
  totalPatches: number;
  appliedPatches: number;
  workspaceState?: string;
  health?: string;
  nextAction?: string;
}

export function normalizeBoardRunItem(item: any): BoardRunItem | null {
  const run = item?.run ?? item;
  if (!run?.id) return null;
  const queue =
    item?.queue ||
    item?.summary?.queue ||
    run.queue ||
    (run.status === "archived" ? "archived" : "active");
  const progressSummary =
    item?.progress?.summary ||
    item?.summary?.progress?.summary ||
    run.progressSummary ||
    "";
  const patchesObj = item?.patches ?? item?.summary?.patches;
  const unlandedPatches = Number(patchesObj?.unlanded ?? 0);
  const totalPatches = Number(patchesObj?.total ?? 0);
  const appliedPatches = Number(patchesObj?.applied ?? 0);
  const workspaceState =
    item?.workspace?.state ||
    item?.summary?.workspace?.state ||
    run.candidateStatus ||
    undefined;
  return {
    id: String(run.id),
    title: String(run.title || run.slug || run.id),
    goal: String(run.goal || ""),
    runType: String(run.runType || "daily"),
    status: String(run.status || "active"),
    disposition: run.disposition,
    queue,
    progressSummary,
    updatedAt: run.updatedAt || run.lastActivityAt,
    createdAt: run.createdAt,
    unlandedPatches,
    totalPatches,
    appliedPatches,
    workspaceState,
    health: item?.health || item?.summary?.health,
    nextAction: item?.nextAction || item?.summary?.nextAction,
  };
}

/** 提取并按活跃度排序当前课题内关联到指定 Run 的全部未归档会话（子会话/执行会话优先于主聊天）。 */
export function sessionsForRun(sessions: ChatSession[], runId: string): ChatSession[] {
  if (!runId || !Array.isArray(sessions) || sessions.length === 0) return [];
  const matched = sessions.filter((s) => {
    if (s.archived) return false;
    return (
      s.currentRunId === runId ||
      s.runId === runId ||
      s.linkedRunId === runId ||
      (Array.isArray(s.runIds) && s.runIds.includes(runId)) ||
      (Array.isArray(s.linkedRuns) && s.linkedRuns.some((r) => r.id === runId))
    );
  });
  const rank = (s: ChatSession) => {
    const statusScore = s.status === "replying" ? 0 : s.status === "needs_you" ? 1 : 2;
    const roleScore = s.role === "subchat" ? 0 : s.role === "worker" ? 1 : 2;
    return statusScore * 10 + roleScore;
  };
  return matched.sort((a, b) => rank(a) - rank(b) || compareWorkersStable(a, b));
}

function sessionPrimaryRunId(s: ChatSession): string | undefined {
  return s.currentRunId || s.runId || s.linkedRunId || s.runIds?.[0] || s.linkedRuns?.[0]?.id;
}

function sessionStateMeta(s: ChatSession): { text: string; cls: string } {
  const st = sessionDisplayState(s);
  return { text: st.label, cls: st.cls };
}

function queueStatusBadge(run: BoardRunItem): { text: string; cls: string } | null {
  const q = run.queue;
  if (q === "unlanded") {
    return { text: run.unlandedPatches > 0 ? `待核 ${run.unlandedPatches} Patch` : "待核 Patch", cls: "is-warn" };
  }
  if (q === "suspended") return { text: "已挂起", cls: "is-warn" };
  if (run.status === "archived") {
    if (run.disposition === "adopted") return { text: "已采纳", cls: "is-ok" };
    if (run.disposition === "lessons") return { text: "经验", cls: "" };
    return { text: "已归档", cls: "" };
  }
  if (run.totalPatches > 0) {
    return {
      text: `Patch ${run.appliedPatches}/${run.totalPatches}`,
      cls: run.appliedPatches === run.totalPatches ? "is-ok" : "is-warn",
    };
  }
  return null;
}

type CockpitTab = "overview" | "doc" | "patches" | "files";
type BoardFilter = "overview" | "active" | "attention" | "archived";

export function SessionRightPane({
  topic,
  session,
  sessions = [],
  open,
  onToggleOpen,
  refreshToken,
  onSelectSession,
  onOpenRunPage,
  onOpenFilePage,
  onOpenPluginPage,
  onNotify,
  onBoardCount,
}: Props) {
  const initial = getSessionPaneSnapshot(topic.id, session.sessionId);
  const [tab, setTabState] = useState<PaneTab>(initial.tab);
  const [bottomTab, setBottomTabState] = useState<PaneTab | null>(initial.bottomTab);
  const [splitRatio, setSplitRatioState] = useState<number>(initial.splitRatio);
  const [percent, setPercent] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return saved >= 25 && saved <= 74 ? saved : 40;
  });
  const [filePath, setFilePathState] = useState(initial.filePath);
  const [fileTreeOpen, setFileTreeOpenState] = useState(initial.fileTreeOpen);
  const [fileAnchor, setFileAnchor] = useState<{ seq: number; value: string }>();
  const [fileRevealSeq, setFileRevealSeq] = useState(0);
  const [selectedRunId, setSelectedRunIdState] = useState<string | null>(initial.selectedRunId);
  const [runDocPath, setRunDocPathState] = useState(initial.runDocPath);
  const [drillInitialTab, setDrillInitialTab] = useState<CockpitTab>("overview");
  const [artifacts, setArtifactsState] = useState<ArtifactTabItem[]>(initial.artifacts);
  const [shellId, setShellIdState] = useState<string | null>(initial.shellId);
  const [boardSeq, setBoardSeq] = useState(0);
  const artifactDragIdxRef = useRef<number | null>(null);
  const [artifactDragOverIdx, setArtifactDragOverIdx] = useState<number | null>(null);

  const scopeRef = useRef({ topicId: topic.id, sessionId: session.sessionId });
  scopeRef.current = { topicId: topic.id, sessionId: session.sessionId };

  const setTab = useCallback((next: PaneTab) => {
    setTabState(next);
    patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { tab: next });
  }, []);
  const persistSplit = useCallback((nextBottom: PaneTab | null, nextRatio: number) => {
    setBottomTabState(nextBottom);
    setSplitRatioState(nextRatio);
    patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, {
      bottomTab: nextBottom,
      splitRatio: nextRatio,
    });
  }, []);
  const setFilePath = useCallback((next: string) => {
    setFilePathState(next);
    patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { filePath: next });
  }, []);
  const setFileTreeOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setFileTreeOpenState((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { fileTreeOpen: value });
      return value;
    });
  }, []);
  const setSelectedRunId = useCallback((next: string | null) => {
    setSelectedRunIdState(next);
    patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { selectedRunId: next });
  }, []);
  const setRunDocPath = useCallback((next: string) => {
    setRunDocPathState(next);
    patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { runDocPath: next });
  }, []);
  const setArtifacts = useCallback((next: (prev: ArtifactTabItem[]) => ArtifactTabItem[]) => {
    setArtifactsState((prev) => {
      const value = next(prev);
      patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { artifacts: value });
      return value;
    });
  }, []);
  const setShellId = useCallback((next: string | null) => {
    setShellIdState(next);
    patchSessionPaneSnapshot(scopeRef.current.topicId, scopeRef.current.sessionId, { shellId: next });
  }, []);

  const editors = sessionEditableFilesFor(topic.id, session.sessionId);
  useSyncExternalStore(editors.subscribe, editors.snapshot);
  const hasDirtyFiles = editors.tabs.some((t) => dirty(t));

  // Restore exact per-session right-pane state whenever switching topic or session
  useEffect(() => {
    const snap = getSessionPaneSnapshot(topic.id, session.sessionId);
    setTabState(snap.tab);
    setBottomTabState(snap.bottomTab);
    setSplitRatioState(snap.splitRatio);
    const validFile =
      snap.filePath && editors.tabs.some((t) => t.path === snap.filePath)
        ? snap.filePath
        : (editors.tabs[0]?.path ?? "");
    setFilePathState(validFile);
    setFileTreeOpenState(snap.fileTreeOpen);
    setSelectedRunIdState(snap.selectedRunId);
    setRunDocPathState(snap.runDocPath);
    setArtifactsState(snap.artifacts);
    setShellIdState(snap.shellId);
  }, [topic.id, session.sessionId, editors]);

  const tabIds = useMemo<PaneTab[]>(
    () => ["board", "files", "terminal", ...artifacts.map((a): PaneTab => `artifact:${a.id}`)],
    [artifacts],
  );

  const split = useRightSplitDock<PaneTab>({
    storageKey: `dashbear.splitDock.sessionPane:${topic.id}:${session.sessionId}`,
    tabIds,
    topTab: tab,
    setTopTab: setTab,
    bottomTabOverride: bottomTab,
    ratioOverride: splitRatio,
    onPersist: persistSplit,
  });

  const activeTopTab = split.resolved.topTab;
  const activeBottomTab = split.resolved.bottomTab;
  const isSplit = split.resolved.isSplit;

  const activateTab = useCallback(
    (target: PaneTab) => {
      if (isSplit && target === activeBottomTab) return;
      setTab(target);
    },
    [isSplit, activeBottomTab, setTab],
  );

  useEffect(() => {
    if ((activeTopTab === "files" || activeBottomTab === "files") && !filePath && editors.tabs.length > 0) {
      setFilePath(editors.tabs[0]!.path);
    }
  }, [activeTopTab, activeBottomTab, filePath, editors.tabs.length, setFilePath]);

  // Listen to session-pane link requests (file / run / artifact / terminal / board)
  useEffect(() => {
    return subscribeSessionPane((req) => {
      if (req.topicId !== topic.id) return;
      onToggleOpen(true);
      if (req.kind === "file") {
        editors.open(req.path);
        setFilePath(req.path);
        setFileRevealSeq((n) => n + 1);
        activateTab("files");
        if (req.anchor) setFileAnchor((prev) => ({ seq: (prev?.seq ?? 0) + 1, value: req.anchor! }));
      } else if (req.kind === "run") {
        setSelectedRunId(req.runId);
        setRunDocPath(req.path || "README.md");
        setDrillInitialTab(req.path ? "doc" : "overview");
        activateTab("board");
      } else if (req.kind === "artifact") {
        setArtifacts((prev) => {
          const exists = prev.find((x) => x.id === req.item.id);
          return exists ? prev.map((x) => (x.id === req.item.id ? req.item : x)) : [...prev, req.item];
        });
        activateTab(`artifact:${req.item.id}`);
      } else if (req.kind === "terminal") {
        activateTab("terminal");
      } else if (req.kind === "board") {
        activateTab("board");
      }
    });
  }, [topic.id, editors, onToggleOpen, setArtifacts, setFilePath, setRunDocPath, setSelectedRunId, activateTab]);

  const pendingDecisionCount = useMemo(
    () => sessions.filter((s) => !s.archived && Boolean(s.pendingDecision)).length,
    [sessions],
  );
  const [counts, setCounts] = useState({ attention: 0, active: 0 });
  const handleCounts = useCallback(
    (next: { attention: number; active: number }) => {
      setCounts(next);
    },
    [],
  );
  useEffect(() => {
    onBoardCount?.({ attention: counts.attention + pendingDecisionCount, active: counts.active });
  }, [counts.attention, counts.active, pendingDecisionCount, onBoardCount]);

  useEffect(() => {
    if (open) return;
    let alive = true;
    void window.dashbear
      .listRuns({ topicId: topic.id, view: "counts" })
      .then((res) => {
        if (!alive || !res) return;
        const c = res.queueCounts || res.counts || {};
        const attention = Number(c.unlanded ?? 0) + Number(c.suspended ?? 0);
        const active = Number(c.active ?? 0);
        handleCounts({ attention, active });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topic.id, open, refreshToken, handleCounts]);

  if (!open) return null;

  const updatePercent = (next: number) => {
    const clamped = Math.max(25, Math.min(74, Math.round(next * 10) / 10));
    setPercent(clamped);
    try {
      localStorage.setItem(WIDTH_KEY, String(clamped));
    } catch {}
  };

  const closeArtifact = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const key: PaneTab = `artifact:${id}`;
    setArtifacts((prev) => prev.filter((x) => x.id !== id));
    if (bottomTab === key) persistSplit(null, splitRatio);
    if (tab === key) setTab(bottomTab && bottomTab !== key ? bottomTab : "board");
  };

  const tabMeta = (id: PaneTab): { label: string; icon?: React.ReactNode } => {
    if (id === "board") return { label: "任务" };
    if (id === "files") return { label: "文件", icon: <FileIcon size={12} /> };
    if (id === "terminal") return { label: "终端", icon: <TerminalIcon size={12} /> };
    const art = artifacts.find((x) => `artifact:${x.id}` === id);
    return { label: art?.preview.title || "产物预览" };
  };

  const handleTopTabClick = (clicked: PaneTab) => {
    const next = computeTopTabClick(tabIds, activeTopTab, activeBottomTab, clicked);
    setTab(next.topTab);
    if (next.bottomTab !== activeBottomTab) {
      persistSplit(next.bottomTab, splitRatio);
    }
  };

  const renderPanel = (panelTab: PaneTab) => {
    if (panelTab === "board") {
      return (
        <RunBoardTab
          topic={topic}
          currentSessionId={session.sessionId}
          sessions={sessions}
          linkedRuns={(session.linkedRuns ?? []).map((r) => r.id)}
          selectedRunId={selectedRunId}
          docPath={runDocPath}
          initialDrillTab={drillInitialTab}
          refreshToken={refreshToken + boardSeq}
          onSelectRun={(id, initialTab = "overview") => {
            setSelectedRunId(id);
            setDrillInitialTab(initialTab);
            setRunDocPath("README.md");
          }}
          onSelectDoc={setRunDocPath}
          onSelectSession={onSelectSession}
          onRefresh={() => setBoardSeq((n) => n + 1)}
          onOpenRunPage={onOpenRunPage}
          onOpenFile={(p, anchor) => {
            editors.open(p);
            setFilePath(p);
            setFileRevealSeq((n) => n + 1);
            activateTab("files");
            if (anchor) setFileAnchor((prev) => ({ seq: (prev?.seq ?? 0) + 1, value: anchor }));
          }}
          onCounts={handleCounts}
          onNotify={onNotify}
        />
      );
    }
    if (panelTab === "files") {
      return (
        <div className="srp-files-wrap">
          <Suspense fallback={<div className="db-empty">正在打开文件工作区…</div>}>
            <TopicFilesView
              topic={topic}
              visible={open && (activeTopTab === "files" || activeBottomTab === "files")}
              refreshToken={refreshToken}
              path={filePath}
              onNavigate={(p) => setFilePath(p)}
              onToast={onNotify}
              embedded={{
                editors,
                treeOpen: fileTreeOpen,
                onToggleTree: () => setFileTreeOpen((v) => !v),
                onOpenFullPage: (p) => onOpenFilePage(p),
                anchor: fileAnchor,
                revealSeq: fileRevealSeq,
              }}
            />
          </Suspense>
        </div>
      );
    }
    if (panelTab === "terminal") {
      return (
        <EmbeddedTerminalTab
          topic={topic}
          shellId={shellId}
          onShellId={setShellId}
          onNotify={onNotify}
        />
      );
    }
    const art = panelTab.startsWith("artifact:")
      ? artifacts.find((x) => `artifact:${x.id}` === panelTab)
      : undefined;
    if (art) {
      return (
        <ArtifactPreviewTab
          topic={topic}
          item={art}
          refreshToken={refreshToken}
          onOpenPluginPage={() => onOpenPluginPage(art)}
          onOpenFile={(relPath) => {
            editors.open(relPath);
            setFilePath(relPath);
            setFileRevealSeq((n) => n + 1);
            activateTab("files");
          }}
          onNotify={onNotify}
        />
      );
    }
    return null;
  };

  return (
    <>
      <div
        role="separator"
        aria-label="调整工作区侧栏宽度"
        aria-orientation="vertical"
        aria-valuemin={25}
        aria-valuemax={74}
        aria-valuenow={Math.round(percent)}
        className="srp-resize"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          updatePercent(percent + (e.key === "ArrowLeft" ? 4 : -4));
        }}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const parent = e.currentTarget.parentElement;
          if (!parent) return;
          const rect = parent.getBoundingClientRect();
          if (rect.width > 0) updatePercent(((rect.right - e.clientX) * 100) / rect.width);
        }}
      />
      <aside className="srp" aria-label="会话工作区侧栏" data-testid="session-right-pane" style={{ width: `${percent}%` }}>
        <div
          className={`srp-head ${split.dropZone === "top" ? "db-split-head-drop-active" : ""}`}
          onDragOver={split.onTopBarDragOver}
          onDrop={split.onTopBarDrop}
        >
          <div className="srp-tabs" role="tablist" aria-label="工作区标签">
            <button
              type="button"
              role="tab"
              aria-selected={activeTopTab === "board"}
              className={`srp-tab ${activeTopTab === "board" ? "is-active" : ""} ${activeBottomTab === "board" ? "is-bottom-docked" : ""}`}
              data-testid="srp-tab-board"
              title="点击切换；向下拖到侧栏下半区可上下分栏"
              draggable={split.canSplit}
              onDragStart={(e) => split.startTabDrag("board", e, "top")}
              onDragEnd={split.endTabDrag}
              onClick={() => handleTopTabClick("board")}
            >
              <span className="srp-tab-label">任务</span>
              {(counts.attention > 0 || counts.active > 0) && (
                <span className={`srp-tab-badge ${counts.attention > 0 ? "is-warn" : ""}`}>
                  {counts.attention > 0 ? counts.attention : counts.active}
                </span>
              )}
              {activeBottomTab === "board" && <span className="db-tab-bottom-badge">下</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTopTab === "files"}
              className={`srp-tab ${activeTopTab === "files" ? "is-active" : ""} ${activeBottomTab === "files" ? "is-bottom-docked" : ""}`}
              data-testid="srp-tab-files"
              title="点击切换；向下拖到侧栏下半区可上下分栏"
              draggable={split.canSplit}
              onDragStart={(e) => split.startTabDrag("files", e, "top")}
              onDragEnd={split.endTabDrag}
              onClick={() => handleTopTabClick("files")}
            >
              <FileIcon size={13} />
              <span className="srp-tab-label">文件</span>
              {hasDirtyFiles && <span className="srp-tab-dot is-dirty" title="有未保存更改" />}
              {activeBottomTab === "files" && <span className="db-tab-bottom-badge">下</span>}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTopTab === "terminal"}
              className={`srp-tab ${activeTopTab === "terminal" ? "is-active" : ""} ${activeBottomTab === "terminal" ? "is-bottom-docked" : ""}`}
              data-testid="srp-tab-terminal"
              title="点击切换；向下拖到侧栏下半区可上下分栏"
              draggable={split.canSplit}
              onDragStart={(e) => split.startTabDrag("terminal", e, "top")}
              onDragEnd={split.endTabDrag}
              onClick={() => handleTopTabClick("terminal")}
            >
              <TerminalIcon size={13} />
              <span className="srp-tab-label">终端</span>
              {shellId && <span className="srp-tab-dot is-live" title="终端运行中" />}
              {activeBottomTab === "terminal" && <span className="db-tab-bottom-badge">下</span>}
            </button>
            {artifacts.map((item, idx) => {
              const key: PaneTab = `artifact:${item.id}`;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTopTab === key}
                  className={`srp-tab ${activeTopTab === key ? "is-active" : ""} ${activeBottomTab === key ? "is-bottom-docked" : ""} ${artifactDragOverIdx === idx ? "is-drag-over" : ""}`}
                  title={`${item.pluginName} · ${item.preview.title}（左右拖可排序，向下拖可上下分栏）`}
                  draggable
                  onDragStart={(e) => {
                    artifactDragIdxRef.current = idx;
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", item.id);
                    split.startTabDrag(key, e, "top");
                  }}
                  onDragOver={(e) => {
                    if (artifactDragIdxRef.current === null) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (artifactDragOverIdx !== idx) setArtifactDragOverIdx(idx);
                  }}
                  onDragLeave={() => {
                    if (artifactDragOverIdx === idx) setArtifactDragOverIdx(null);
                  }}
                  onDrop={(e) => {
                    if (artifactDragIdxRef.current === null) return;
                    e.preventDefault();
                    const from = artifactDragIdxRef.current;
                    artifactDragIdxRef.current = null;
                    setArtifactDragOverIdx(null);
                    split.endTabDrag();
                    if (from !== idx) {
                      setArtifacts((prev) => {
                        if (from < 0 || idx < 0 || from >= prev.length || idx >= prev.length) return prev;
                        const next = [...prev];
                        const [moved] = next.splice(from, 1);
                        if (!moved) return prev;
                        next.splice(idx, 0, moved);
                        return next;
                      });
                    }
                  }}
                  onDragEnd={() => {
                    artifactDragIdxRef.current = null;
                    setArtifactDragOverIdx(null);
                    split.endTabDrag();
                  }}
                  onClick={() => handleTopTabClick(key)}
                >
                  <span className="srp-tab-label">{item.preview.title}</span>
                  {activeBottomTab === key && <span className="db-tab-bottom-badge">下</span>}
                  <span
                    role="button"
                    aria-label={`关闭 ${item.preview.title}`}
                    className="srp-tab-x"
                    onClick={(e) => closeArtifact(item.id, e)}
                  >
                    <CloseIcon size={11} />
                  </span>
                </button>
              );
            })}
          </div>
          {split.canSplit && (
            <button
              type="button"
              className="db-split-toggle-btn srp-split-toggle"
              aria-pressed={isSplit}
              aria-label={isSplit ? "合并上下分栏" : "上下分栏显示"}
              title={isSplit ? "合并回单栏（也可把下半区标题拖回顶栏）" : "上下分栏显示（也可直接把任意标签拖到下半区）"}
              data-testid="srp-split-toggle"
              onClick={split.toggleSplit}
            >
              <SplitVerticalIcon size={14} />
            </button>
          )}
        </div>

        <div
          className={`srp-body db-split-body ${split.dragging ? "is-dragging-tab" : ""}`}
          ref={split.bodyRef}
          onDragOver={split.onBodyDragOver}
          onDragLeave={split.onBodyDragLeave}
          onDrop={split.onBodyDrop}
        >
          <div
            className="db-split-pane"
            data-testid="srp-pane-top"
            style={{ flex: isSplit ? `${split.ratio} 1 0` : "1 1 0" }}
          >
            {renderPanel(activeTopTab)}
          </div>

          {isSplit && activeBottomTab && (
            <>
              <SplitDockDivider
                containerRef={split.bodyRef}
                ratio={split.ratio}
                onRatioChange={split.setRatio}
              />
              <SplitDockBottomHeader
                tabId={activeBottomTab}
                label={tabMeta(activeBottomTab).label}
                icon={tabMeta(activeBottomTab).icon}
                onStartDrag={split.startTabDrag}
                onEndDrag={split.endTabDrag}
                onSwap={split.swapPanes}
                onMerge={() => split.mergeToTop(false)}
              />
              <div
                className="db-split-pane"
                data-testid="srp-pane-bottom"
                style={{ flex: `${1 - split.ratio} 1 0` }}
              >
                {renderPanel(activeBottomTab)}
              </div>
            </>
          )}

          <SplitDockDropOverlay
            zone={split.dropZone}
            label={split.dragging ? tabMeta(split.dragging.tabId).label : undefined}
          />
        </div>
      </aside>
    </>
  );
}

/* ── 子视图 1：智能任务调度看板 + 实时子会话动工实况 ── */
function RunBoardTab({
  topic,
  currentSessionId,
  sessions,
  linkedRuns,
  selectedRunId,
  docPath,
  initialDrillTab,
  refreshToken,
  onSelectRun,
  onSelectDoc,
  onSelectSession,
  onRefresh,
  onOpenRunPage,
  onOpenFile,
  onCounts,
  onNotify,
}: {
  topic: TopicRecord;
  currentSessionId: string;
  sessions: ChatSession[];
  linkedRuns: string[];
  selectedRunId: string | null;
  docPath: string;
  initialDrillTab: CockpitTab;
  refreshToken: number;
  onSelectRun: (runId: string | null, initialTab?: CockpitTab) => void;
  onSelectDoc: (path: string) => void;
  onSelectSession?: (sessionId: string, anchor?: string) => void;
  onRefresh: () => void;
  onOpenRunPage: (runId: string, docPath?: string) => void;
  onOpenFile: (path: string, anchor?: string) => void;
  onCounts: (counts: { attention: number; active: number }) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const [runs, setRuns] = useState<BoardRunItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<BoardFilter>("overview");
  const [expandedWorkers, setExpandedWorkers] = useState<Record<string, boolean>>({});

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void Promise.all([
      window.dashbear.listRuns({ topicId: topic.id, view: "summary", limit: 40 }).catch(() => null),
      window.dashbear
        .listRuns({ topicId: topic.id, queue: "archived", includeArchived: true, view: "summary", limit: 15 })
        .catch(() => null),
    ]).then(([openRes, archRes]) => {
      if (!alive) return;
      const openItems: BoardRunItem[] = (Array.isArray(openRes?.items) ? openRes.items : [])
        .map(normalizeBoardRunItem)
        .filter((x: BoardRunItem | null): x is BoardRunItem => !!x);
      const archItems: BoardRunItem[] = (Array.isArray(archRes?.items) ? archRes.items : [])
        .map(normalizeBoardRunItem)
        .filter((x: BoardRunItem | null): x is BoardRunItem => !!x);
      const byId = new Map<string, BoardRunItem>();
      for (const r of [...openItems, ...archItems]) {
        if (!byId.has(r.id)) byId.set(r.id, r);
      }
      setRuns([...byId.values()]);
      const attention = openItems.filter(
        (r) => r.status !== "archived" && (r.queue === "unlanded" || r.queue === "suspended"),
      ).length;
      const active = openItems.filter(
        (r) => r.status !== "archived" && r.queue !== "unlanded" && r.queue !== "suspended",
      ).length;
      onCounts({ attention, active });
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [topic.id, refreshToken, onCounts]);

  if (selectedRunId) {
    return (
      <RunDrillDown
        key={selectedRunId}
        topic={topic}
        runId={selectedRunId}
        currentSessionId={currentSessionId}
        sessions={sessions}
        docPath={docPath}
        initialTab={initialDrillTab}
        refreshToken={refreshToken}
        onBack={() => onSelectRun(null)}
        onSelectDoc={onSelectDoc}
        onSelectSession={onSelectSession}
        onRefreshBoard={onRefresh}
        onOpenRunPage={(doc) => onOpenRunPage(selectedRunId, doc ?? docPath)}
        onOpenFile={onOpenFile}
        onNotify={onNotify}
      />
    );
  }

  const linkedSet = new Set(linkedRuns);
  const runById = new Map(runs.map((r) => [r.id, r]));
  const attentionRuns = runs.filter(
    (r) => r.status !== "archived" && (r.queue === "unlanded" || r.queue === "suspended"),
  );
  const activeRuns = runs.filter(
    (r) => r.status !== "archived" && r.queue !== "unlanded" && r.queue !== "suspended",
  );
  const archivedRuns = runs.filter((r) => r.status === "archived");

  const activeSessions = sessions.filter((s) => !s.archived && s.role !== "worker");
  const liveWorkingSessions = activeSessions
    .filter((s) => {
      const kind = sessionDisplayState(s).kind;
      return kind === "running" || kind === "asking_bot" || kind === "needs_you";
    })
    .sort(compareWorkersStable);
  const replyingCount = liveWorkingSessions.filter((s) => {
    const kind = sessionDisplayState(s).kind;
    return kind === "running" || kind === "asking_bot";
  }).length;
  const waitingCount = liveWorkingSessions.filter((s) => sessionDisplayState(s).needsUserAttention).length;

  const toggleFilter = (next: Exclude<BoardFilter, "overview">) => {
    setFilter((prev) => (prev === next ? "overview" : next));
  };

  const renderCard = (run: BoardRunItem, tone: "warn" | "active" | "archived") => {
    const typeInfo = runTypeLabel(run.runType);
    const badge = queueStatusBadge(run);
    const isLinked = linkedSet.has(run.id);
    const summaryText = run.progressSummary || run.goal || "";
    const workers = sessionsForRun(sessions, run.id);
    const hasReplying = workers.some((w) => {
      const k = sessionDisplayState(w).kind;
      return k === "running" || k === "asking_bot";
    });
    const hasNeedsYou = workers.some((w) => sessionDisplayState(w).needsUserAttention);

    return (
      <div
        key={run.id}
        role="button"
        tabIndex={0}
        className={[
          "srp-run-card",
          tone === "warn" || hasNeedsYou ? "is-warn" : "",
          hasReplying ? "is-live" : "",
          isLinked ? "is-linked" : "",
          tone === "archived" ? "is-archived" : "",
        ].filter(Boolean).join(" ")}
        onClick={() => onSelectRun(run.id, "overview")}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectRun(run.id, "overview");
          }
        }}
      >
        <div className="srp-run-top">
          {hasReplying && <span className="srp-pulse" title="有子会话正在此任务动工" />}
          {!hasReplying && (tone === "warn" || hasNeedsYou) && <span className="srp-dot-warn" />}
          <span className="srp-run-name" title={run.title}>{run.title}</span>
          <span className="srp-run-time">{relativeTime(run.updatedAt || run.createdAt)}</span>
          <ChevronRightIcon size={13} className="srp-run-arrow" />
        </div>

        {summaryText && <div className="srp-run-summary">{summaryText}</div>}

        <div className="srp-run-tags">
          <span className={`srp-chip ${typeInfo.cls}`}>{typeInfo.text}</span>
          {badge && <span className={`srp-chip ${badge.cls}`}>{badge.text}</span>}
          {run.workspaceState === "isolated" && <span className="srp-chip is-worktree">worktree</span>}
          {isLinked && <span className="srp-chip is-linked">当前会话</span>}
        </div>

        {workers.length > 0 && (() => {
          const ordered = [...workers].sort((a, b) => {
            const rank = (w: ChatSession) =>
              w.status === "needs_you" ? 0 : w.status === "replying" ? 1 : w.sessionId === currentSessionId ? 2 : 3;
            return rank(a) - rank(b) || compareWorkersStable(a, b);
          });
          const liveOrSelf = ordered.filter(
            (w) => w.status === "needs_you" || w.status === "replying" || w.sessionId === currentSessionId,
          );
          const cap = Math.max(3, liveOrSelf.length + 2);
          const expanded = !!expandedWorkers[run.id];
          const shown = expanded ? ordered : ordered.slice(0, cap);
          const hiddenCount = ordered.length - shown.length;
          return (
            <div className="srp-card-workers" onClick={(e) => e.stopPropagation()}>
              {shown.map((w) => {
                const st = sessionStateMeta(w);
                const isSelf = w.sessionId === currentSessionId;
                return (
                  <button
                    key={w.sessionId}
                    type="button"
                    className={`srp-worker-pill ${st.cls} ${isSelf ? "is-self" : ""}`}
                    title={`${w.title} · ${st.text}${w.assignment ? `\n任务：${w.assignment}` : ""}`}
                    onClick={() => onSelectSession?.(w.sessionId)}
                  >
                    <RoleIcon icon={w.roleIcon} name={w.roleName} size={14} />
                    <span className="srp-worker-name">{w.title}</span>
                    <span className={`srp-worker-state ${st.cls}`}>
                      <i />
                      {sessionDisplayState(w).kind === "idle" ? (isSelf ? "当前" : st.text) : st.text}
                    </span>
                  </button>
                );
              })}
              {hiddenCount > 0 && (
                <button
                  type="button"
                  className="srp-worker-more"
                  onClick={() => setExpandedWorkers((prev) => ({ ...prev, [run.id]: true }))}
                >
                  +{hiddenCount} 更多
                </button>
              )}
              {expanded && ordered.length > cap && (
                <button
                  type="button"
                  className="srp-worker-more"
                  onClick={() => setExpandedWorkers((prev) => ({ ...prev, [run.id]: false }))}
                >
                  收起
                </button>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  const renderSectionHead = (label: string, count: number, dotCls: string) => (
    <div className="srp-section-head">
      <span className={`srp-section-dot ${dotCls}`} />
      <span className="srp-section-label">{label}</span>
      <span className="srp-section-count">{count}</span>
      <span className="srp-section-line" />
    </div>
  );

  return (
    <div className="srp-board" data-testid="session-run-board">
      {/* 顶部任务调度头卡 + 可交互筛选统计 */}
      <div className="srp-board-hero">
        <div className="srp-board-hero-top">
          <div className="srp-board-title">
            <strong title={topic.title}>{topic.title}</strong>
            {replyingCount > 0 ? (
              <span className="srp-live-badge is-live">
                <i />
                {replyingCount} 个动工中
              </span>
            ) : waitingCount > 0 ? (
              <span className="srp-live-badge is-warn">
                <i />
                {waitingCount} 个待确认
              </span>
            ) : (
              <span className="srp-board-sub">任务调度</span>
            )}
          </div>
          <div className="srp-board-actions">
            <button
              type="button"
              className="srp-icon-btn"
              title="刷新任务看板"
              aria-label="刷新任务看板"
              onClick={onRefresh}
            >
              <RefreshIcon size={13} />
            </button>
            <button type="button" className="srp-ghost-btn" onClick={() => onOpenRunPage("")}>
              <ExternalLinkIcon size={12} />任务页
            </button>
          </div>
        </div>

        <div className="srp-metrics" role="group" aria-label="按队列筛选任务">
          <button
            type="button"
            className={`srp-metric ${filter === "active" ? "is-selected" : ""}`}
            aria-pressed={filter === "active"}
            onClick={() => toggleFilter("active")}
          >
            <span className="srp-metric-head">
              <span className={activeRuns.length > 0 ? "srp-pulse" : "srp-dot-muted"} />
              活跃
            </span>
            <span className="srp-metric-val">{activeRuns.length}</span>
          </button>
          <button
            type="button"
            className={`srp-metric ${filter === "attention" ? "is-selected" : ""} ${attentionRuns.length > 0 ? "has-warn" : ""}`}
            aria-pressed={filter === "attention"}
            onClick={() => toggleFilter("attention")}
          >
            <span className="srp-metric-head">
              <span className={attentionRuns.length > 0 ? "srp-dot-warn" : "srp-dot-muted"} />
              未落地
            </span>
            <span className="srp-metric-val">{attentionRuns.length}</span>
          </button>
          <button
            type="button"
            className={`srp-metric ${filter === "archived" ? "is-selected" : ""}`}
            aria-pressed={filter === "archived"}
            onClick={() => toggleFilter("archived")}
          >
            <span className="srp-metric-head">
              <span className="srp-dot-muted" />
              已归档
            </span>
            <span className="srp-metric-val">{archivedRuns.length}</span>
          </button>
        </div>
      </div>

      {/* 待用户决策事项：直接置顶在右侧任务栏，点击直跳对应决策卡片 */}
      {(() => {
        const pendingDecisions = sessions.filter((s) => !s.archived && Boolean(s.pendingDecision));
        if (!pendingDecisions.length) return null;
        return (
          <section className="srp-decision-box" aria-label="待你决策">
            <div className="srp-decision-head">
              <span className="srp-dot-warn" aria-hidden="true" />
              <span>待你决策</span>
              <span className="srp-section-count">{pendingDecisions.length}</span>
            </div>
            <div className="srp-decision-list">
              {pendingDecisions.map((s) => {
                const dec = s.pendingDecision!;
                return (
                  <button
                    key={dec.decisionId}
                    type="button"
                    className="srp-decision-item"
                    title={`${dec.title}：${dec.question}`}
                    onClick={() => onSelectSession?.(s.sessionId, dec.messageId)}
                  >
                    <div className="srp-decision-item-top">
                      <strong>{dec.title}</strong>
                      <span>{relativeTime(dec.createdAt)}</span>
                    </div>
                    <p className="srp-decision-item-q">{dec.question}</p>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* 实时动工雷达：展示当前所有正在执行或等你确认的会话与所属 Run */}
      {filter === "overview" && liveWorkingSessions.length > 0 && (
        <section className="srp-radar" aria-label="实时动工会话">
          <div className="srp-radar-head">
            <ActivityIcon size={13} />
            <span>正在动工</span>
            <span className="srp-section-count">{liveWorkingSessions.length}</span>
          </div>
          <div className="srp-radar-list">
            {liveWorkingSessions.map((s) => {
              const st = sessionStateMeta(s);
              const targetRunId = sessionPrimaryRunId(s);
              const boundRun = targetRunId ? runById.get(targetRunId) : undefined;
              return (
                <div key={s.sessionId} className="srp-radar-row">
                  <button
                    type="button"
                    className="srp-radar-main"
                    onClick={() => onSelectSession?.(s.sessionId)}
                  >
                    <RoleIcon icon={s.roleIcon} name={s.roleName} size={18} />
                    <div className="srp-radar-info">
                      <span className="srp-radar-name">{s.title}</span>
                      <span className="srp-radar-meta">
                        {boundRun ? `在「${boundRun.title}」` : s.assignment || providers[s.provider]}
                      </span>
                    </div>
                    <span className={`srp-worker-state ${st.cls}`}>
                      <i />
                      {st.text}
                    </span>
                  </button>
                  {boundRun && (
                    <button
                      type="button"
                      className="srp-radar-run-btn"
                      title={`打开任务：${boundRun.title}`}
                      onClick={() => onSelectRun(boundRun.id, "overview")}
                    >
                      <ArrowRightIcon size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {filter !== "overview" && (
        <div className="srp-filter-bar">
          <span>
            {filter === "active"
              ? `仅看活跃任务（${activeRuns.length}）`
              : filter === "attention"
                ? `仅看待处理（${attentionRuns.length}）`
                : `已归档任务（${archivedRuns.length}）`}
          </span>
          <button type="button" className="srp-link-btn" onClick={() => setFilter("overview")}>
            返回全部
          </button>
        </div>
      )}

      {loading && runs.length === 0 ? (
        <div className="srp-empty-card">正在同步课题任务…</div>
      ) : filter === "archived" ? (
        <section className="srp-section">
          {archivedRuns.length === 0 ? (
            <div className="srp-empty-card">暂无已归档任务</div>
          ) : (
            archivedRuns.map((r) => renderCard(r, "archived"))
          )}
        </section>
      ) : filter === "attention" ? (
        <section className="srp-section">
          {attentionRuns.length === 0 ? (
            <div className="srp-empty-card">当前没有未落地补丁或挂起任务</div>
          ) : (
            attentionRuns.map((r) => renderCard(r, "warn"))
          )}
        </section>
      ) : filter === "active" ? (
        <section className="srp-section">
          {activeRuns.length === 0 ? (
            <div className="srp-empty-card">当前没有活跃的课题任务</div>
          ) : (
            activeRuns.map((r) => renderCard(r, "active"))
          )}
        </section>
      ) : (
        <>
          {attentionRuns.length > 0 && (
            <section className="srp-section">
              {renderSectionHead("待你处理", attentionRuns.length, "is-warn")}
              {attentionRuns.map((r) => renderCard(r, "warn"))}
            </section>
          )}

          <section className="srp-section">
            {renderSectionHead("活跃任务", activeRuns.length, "is-live")}
            {activeRuns.length === 0 ? (
              <div className="srp-empty-card">
                <SparklesIcon size={15} />
                <span>当前没有活跃的课题任务，随时可让课题 Bot 发起新任务</span>
              </div>
            ) : (
              activeRuns.map((r) => renderCard(r, "active"))
            )}
          </section>

          {archivedRuns.length > 0 && (
            <button
              type="button"
              className="srp-archive-bar"
              onClick={() => setFilter("archived")}
            >
              <HistoryIcon size={14} />
              <span className="srp-archive-bar-title">近期归档</span>
              <span className="srp-section-count">{archivedRuns.length}</span>
              <span className="srp-archive-bar-go">
                浏览 <ChevronRightIcon size={13} />
              </span>
            </button>
          )}
        </>
      )}
    </div>
  );
}

/* ── 子视图 1B：Run 智能驾驶舱（总览 / 报告 / Patch / 文件） ── */
function RunDrillDown({
  topic,
  runId,
  currentSessionId,
  sessions,
  docPath,
  initialTab,
  refreshToken,
  onBack,
  onSelectDoc,
  onSelectSession,
  onRefreshBoard,
  onOpenRunPage,
  onOpenFile,
  onNotify,
}: {
  topic: TopicRecord;
  runId: string;
  currentSessionId: string;
  sessions: ChatSession[];
  docPath: string;
  initialTab: CockpitTab;
  refreshToken: number;
  onBack: () => void;
  onSelectDoc: (path: string) => void;
  onSelectSession?: (sessionId: string) => void;
  onRefreshBoard: () => void;
  onOpenRunPage: (doc?: string) => void;
  onOpenFile: (path: string, anchor?: string) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const [tab, setTab] = useState<CockpitTab>(initialTab);
  const [detail, setDetail] = useState<any>(null);
  const [progressDoc, setProgressDoc] = useState<any>(null);
  const [files, setFiles] = useState<RunFileItem[]>([]);
  const [docObj, setDocObj] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [localSeq, setLocalSeq] = useState(0);
  const [expandedPatchId, setExpandedPatchId] = useState<string | null>(null);
  const [patchDiffs, setPatchDiffs] = useState<Record<string, string>>({});
  const [patchBusy, setPatchBusy] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, runId]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void window.dashbear
      .getRun(runId)
      .then(async (res) => {
        if (!alive) return;
        setDetail(res);
        const dir = res?.run?.directoryPath;
        const [list, progDoc] = await Promise.all([
          window.dashbear.listRunFiles({ runId, directoryPath: dir, recursive: true }).catch(() => []),
          window.dashbear.readRunDocument({ runId, relativePath: "progress.json", directoryPath: dir }).catch(() => null),
        ]);
        if (!alive) return;
        setFiles(Array.isArray(list) ? list.filter((f: any) => !f.directory && f.type !== "directory") : []);
        if (typeof progDoc?.content === "string") {
          try {
            setProgressDoc(JSON.parse(progDoc.content));
          } catch {
            setProgressDoc(null);
          }
        } else {
          setProgressDoc(null);
        }
      })
      .catch((e) => {
        if (alive) onNotify(String(e), true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [runId, refreshToken, localSeq, onNotify]);

  useEffect(() => {
    if (!detail?.run || tab !== "doc") return;
    let alive = true;
    void window.dashbear
      .readRunDocument({ runId, relativePath: docPath, directoryPath: detail.run.directoryPath })
      .then((doc) => {
        if (alive) setDocObj(doc);
      })
      .catch(() => {
        if (alive) setDocObj(null);
      });
    return () => {
      alive = false;
    };
  }, [runId, docPath, detail?.run?.directoryPath, refreshToken, localSeq, tab]);

  const run = detail?.run;
  const summary = detail?.summary;
  const runFolder = String(run?.relativeDirectory ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const markdownPath = [runFolder, docObj?.relativePath ?? docPath].filter(Boolean).join("/");
  const markdownText = docObj?.kind === "markdown" ? (docObj.content ?? "") : "";
  const prepared = useMemo(
    () => prepareMarkdown(markdownText, markdownPath, topic.workspaceRoot),
    [markdownText, markdownPath, topic.workspaceRoot],
  );
  const loadImage = useTopicImages(topic.id, refreshToken);
  const patches: any[] = Array.isArray(detail?.patches) ? detail.patches : [];
  const workers = useMemo(() => sessionsForRun(sessions, runId), [sessions, runId]);
  const typeInfo = runTypeLabel(run?.runType);

  const visibleFiles = useMemo(() => {
    const filtered = files.filter((f) => !["run.json", "contract.json", "progress.json"].includes(f.relativePath));
    const rank = (p: string) =>
      p === "README.md" ? 0 : p.startsWith("evidence/") ? 1 : p.startsWith("patches/") ? 3 : 2;
    return filtered.sort((a, b) => rank(a.relativePath) - rank(b.relativePath) || a.relativePath.localeCompare(b.relativePath));
  }, [files]);

  const evidenceFiles = useMemo(
    () => visibleFiles.filter((f) => f.relativePath.startsWith("evidence/")),
    [visibleFiles],
  );

  const handleClick: React.MouseEventHandler = (e) => {
    const href = clickedMarkdownHref(e);
    if (!href) return;
    if (/^(?:https?|dashbear):/i.test(href)) {
      requestLink({ topicId: topic.id, href, workspaceRoot: topic.workspaceRoot, docPath: markdownPath });
      return;
    }
    const [rawPath, anchor] = href.split("#");
    if (!rawPath) return;
    const base = markdownPath.includes("/") ? markdownPath.slice(0, markdownPath.lastIndexOf("/")) : "";
    const parts = (base ? `${base}/${rawPath}` : rawPath).replaceAll("\\", "/").split("/");
    const resolved: string[] = [];
    for (const p of parts) {
      if (!p || p === ".") continue;
      if (p === "..") resolved.pop();
      else resolved.push(p);
    }
    const rel = resolved.join("/");
    if (runFolder && rel.startsWith(runFolder + "/")) {
      onSelectDoc(rel.slice(runFolder.length + 1));
    } else if (rel) {
      onOpenFile(rel, anchor);
    }
  };

  async function togglePatchDiff(patch: any) {
    if (expandedPatchId === patch.id) {
      setExpandedPatchId(null);
      return;
    }
    setExpandedPatchId(patch.id);
    if (patchDiffs[patch.id] !== undefined || !run) return;
    const normRunDir = String(run.directoryPath || "").replaceAll("\\", "/").replace(/\/+$/, "");
    const normPatchPath = String(patch.patchPath || "").replaceAll("\\", "/");
    let rel = normPatchPath;
    if (normRunDir && normPatchPath.toLowerCase().startsWith(`${normRunDir.toLowerCase()}/`)) {
      rel = normPatchPath.slice(normRunDir.length + 1);
    } else {
      const idx = normPatchPath.lastIndexOf("/patches/");
      rel = idx !== -1 ? normPatchPath.slice(idx + 1) : `patches/${normPatchPath.split("/").pop() ?? ""}`;
    }
    try {
      const doc = await window.dashbear.readRunDocument({ runId, relativePath: rel, directoryPath: run.directoryPath });
      setPatchDiffs((prev) => ({ ...prev, [patch.id]: typeof doc?.content === "string" ? doc.content : "" }));
    } catch {
      setPatchDiffs((prev) => ({ ...prev, [patch.id]: "" }));
    }
  }

  async function runPatchOp(patchId: string, op: "validate" | "apply" | "reverse") {
    if (patchBusy) return;
    setPatchBusy(`${patchId}:${op}`);
    try {
      if (op === "validate") {
        const res = await window.dashbear.validatePatch({ runId, patchId });
        const ok = res?.validation?.valid !== false;
        onNotify(ok ? "Patch 校验通过" : "Patch 校验发现冲突或漂移", !ok);
      } else if (op === "apply") {
        await window.dashbear.applyPatch({ runId, patchId });
        onNotify("已应用 Patch 到正式工作区");
      } else {
        await window.dashbear.reversePatch({ runId, patchId, reason: "从任务驾驶舱撤销回退 Patch" });
        onNotify("已回退该 Patch");
      }
      setLocalSeq((n) => n + 1);
      onRefreshBoard();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setPatchBusy(null);
    }
  }

  async function doArchive(category: "adopted" | "lessons" | "daily") {
    if (!run || archiveBusy) return;
    setArchiveBusy(true);
    try {
      const note = progressDoc?.summary || summary?.progress?.summary || run.goal || run.title;
      await window.dashbear.archiveRun({
        runId,
        expectedVersion: run.version,
        category,
        summary: String(note).slice(0, 300),
      });
      onNotify(`已按「${category === "adopted" ? "采纳" : category === "lessons" ? "经验" : "日常"}」归档任务`);
      setArchiving(false);
      onRefreshBoard();
      onBack();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setArchiveBusy(false);
    }
  }

  const unlandedCount = patches.filter((p) => p.status !== "applied" && p.status !== "reversed").length;
  const overlappingCount = Array.isArray(summary?.signals?.overlappingPaths) ? summary.signals.overlappingPaths.length : 0;
  const attentionReasons: string[] = Array.isArray(summary?.attentionReasons) ? summary.attentionReasons : [];
  const checklist: Array<{ id: string; label: string; status: string; detail?: string }> = Array.isArray(summary?.checklist)
    ? summary.checklist
    : [];
  const completedItems: string[] = Array.isArray(progressDoc?.completed) ? progressDoc.completed : [];
  const inProgressItems: string[] = Array.isArray(progressDoc?.inProgress) ? progressDoc.inProgress : [];
  const nextStepItems: string[] = Array.isArray(progressDoc?.nextSteps) ? progressDoc.nextSteps : [];
  const claims: any[] = Array.isArray(progressDoc?.claims) ? progressDoc.claims : [];
  const hasSteps = completedItems.length + inProgressItems.length + nextStepItems.length > 0;
  const latestSummary = progressDoc?.summary || summary?.progress?.summary || "";

  return (
    <div className="srp-detail" data-testid="session-run-detail">
      {/* 顶栏：返回 + 标题 + 任务页直达 */}
      <div className="srp-detail-bar">
        <button type="button" className="srp-ghost-btn" onClick={onBack}>
          <ArrowLeftIcon size={13} />看板
        </button>
        <span className="srp-detail-title" title={run?.title}>{run?.title || "正在读取任务…"}</span>
        {run && <span className={`srp-chip ${typeInfo.cls}`}>{typeInfo.text}</span>}
        <button type="button" className="srp-icon-btn" title="在完整任务页打开" aria-label="在完整任务页打开" onClick={() => onOpenRunPage()}>
          <ExternalLinkIcon size={13} />
        </button>
      </div>

      {/* 4 页签分段驾驶舱导航 */}
      <div className="srp-cockpit-nav" role="tablist" aria-label="任务驾驶舱视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overview"}
          className={`srp-cockpit-tab ${tab === "overview" ? "is-active" : ""}`}
          onClick={() => setTab("overview")}
        >
          <OverviewIcon size={13} />
          <span>总览</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "doc"}
          className={`srp-cockpit-tab ${tab === "doc" ? "is-active" : ""}`}
          onClick={() => setTab("doc")}
        >
          <FileTextIcon size={13} />
          <span>报告</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "patches"}
          className={`srp-cockpit-tab ${tab === "patches" ? "is-active" : ""}`}
          onClick={() => setTab("patches")}
        >
          <GitBranchIcon size={13} />
          <span>Patch</span>
          {patches.length > 0 && (
            <span className={`srp-cockpit-badge ${unlandedCount > 0 ? "is-warn" : ""}`}>{patches.length}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "files"}
          className={`srp-cockpit-tab ${tab === "files" ? "is-active" : ""}`}
          onClick={() => setTab("files")}
        >
          <FolderIcon size={13} />
          <span>文件</span>
          {visibleFiles.length > 0 && <span className="srp-cockpit-badge">{visibleFiles.length}</span>}
        </button>
      </div>

      {/* ── Tab 1: 智能总览驾驶舱 ── */}
      {tab === "overview" && (
        <div className="srp-cockpit-scroll">
          {loading && !detail ? (
            <div className="srp-empty-card">正在加载任务驾驶舱…</div>
          ) : (
            <>
              {/* ① 智能态势提示条 */}
              {(unlandedCount > 0 || attentionReasons.length > 0 || overlappingCount > 0) ? (
                <div className="srp-advisory is-warn">
                  <div className="srp-advisory-body">
                    <strong>
                      {unlandedCount > 0
                        ? `有 ${unlandedCount} 个补丁等待校验或应用`
                        : attentionReasons[0] || `与其他未归档任务共有 ${overlappingCount} 个改动路径`}
                    </strong>
                    {overlappingCount > 0 && unlandedCount > 0 && (
                      <span>同时与其他活跃任务共有 {overlappingCount} 个路径重叠，建议先校验再落地。</span>
                    )}
                  </div>
                  {unlandedCount > 0 && (
                    <button type="button" className="srp-advisory-cta" onClick={() => setTab("patches")}>
                      去处理
                    </button>
                  )}
                </div>
              ) : summary?.nextAction ? (
                <div className="srp-advisory is-ok">
                  <SparklesIcon size={14} />
                  <div className="srp-advisory-body">
                    <span>{summary.nextAction}</span>
                  </div>
                  <button type="button" className="srp-link-btn" onClick={() => setTab("doc")}>
                    看报告 →
                  </button>
                </div>
              ) : null}

              {/* ② 正在此任务动工的会话（子会话可见化 + 一键直达） */}
              <div className="srp-panel">
                <div className="srp-panel-head">
                  <UsersIcon size={13} />
                  <span>动工会话</span>
                  <span className="srp-section-count">{workers.length}</span>
                </div>
                {workers.length === 0 && claims.length === 0 ? (
                  <div className="srp-panel-muted">当前暂无绑定到此任务的桌面会话</div>
                ) : (
                  <div className="srp-worker-cards">
                    {workers.map((w) => {
                      const st = sessionStateMeta(w);
                      const isSelf = w.sessionId === currentSessionId;
                      return (
                        <button
                          key={w.sessionId}
                          type="button"
                          className={`srp-worker-card ${st.cls} ${isSelf ? "is-self" : ""}`}
                          onClick={() => onSelectSession?.(w.sessionId)}
                        >
                          <div className="srp-worker-card-top">
                            <RoleIcon icon={w.roleIcon} name={w.roleName} size={20} />
                            <div className="srp-worker-card-info">
                              <span className="srp-worker-card-name">{w.title}</span>
                              <span className="srp-worker-card-sub">
                                {providers[w.provider]}{w.model ? ` · ${w.model}` : ""}
                              </span>
                            </div>
                            <span className={`srp-worker-state ${st.cls}`}>
                              <i />
                              {w.status === "idle" ? (isSelf ? "当前会话" : "待命") : st.text}
                            </span>
                          </div>
                          {w.assignment && <div className="srp-worker-card-task">{w.assignment}</div>}
                        </button>
                      );
                    })}
                    {claims.map((c: any, idx: number) => (
                      <div key={idx} className="srp-claim-row">
                        <span className="srp-pulse" />
                        <span>{c.owner || c.agent || "外部 Agent"}</span>
                        <span className="srp-claim-scope">{c.scope || c.summary || "协作中"}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* ③ 目标与最新进展 */}
              {(run?.goal || latestSummary) && (
                <div className="srp-panel">
                  <div className="srp-panel-head">
                    <ListChecksIcon size={13} />
                    <span>目标与进展</span>
                    {summary?.progress?.updatedAt && (
                      <span className="srp-panel-time">{relativeTime(summary.progress.updatedAt)}</span>
                    )}
                  </div>
                  {run?.goal && (
                    <div className="srp-brief-block">
                      <span className="srp-brief-label">目标</span>
                      <p className="srp-brief-text">{run.goal}</p>
                    </div>
                  )}
                  {latestSummary && (
                    <div className="srp-brief-block">
                      <span className="srp-brief-label">最新进展</span>
                      <p className="srp-brief-text is-strong">{latestSummary}</p>
                    </div>
                  )}
                </div>
              )}

              {/* ④ 结构化进度节点（若有） */}
              {hasSteps && (
                <div className="srp-panel">
                  <div className="srp-panel-head">
                    <ActivityIcon size={13} />
                    <span>执行清单</span>
                  </div>
                  <div className="srp-steps-list">
                    {inProgressItems.map((item, i) => (
                      <div key={`ip-${i}`} className="srp-step-item is-active">
                        <span className="srp-pulse" />
                        <span>{typeof item === "string" ? item : JSON.stringify(item)}</span>
                      </div>
                    ))}
                    {nextStepItems.map((item, i) => (
                      <div key={`ns-${i}`} className="srp-step-item is-next">
                        <span className="srp-step-ring" />
                        <span>{typeof item === "string" ? item : JSON.stringify(item)}</span>
                      </div>
                    ))}
                    {completedItems.map((item, i) => (
                      <div key={`dn-${i}`} className="srp-step-item is-done">
                        <span className="srp-step-check">✓</span>
                        <span>{typeof item === "string" ? item : JSON.stringify(item)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ⑤ 内核健康检查矩阵 */}
              {checklist.length > 0 && (
                <div className="srp-panel">
                  <div className="srp-panel-head">
                    <SparklesIcon size={13} />
                    <span>状态体检</span>
                  </div>
                  <div className="srp-check-grid">
                    {checklist.map((item) => (
                      <div
                        key={item.id}
                        className={`srp-check-pill is-${item.status}`}
                        title={item.detail || item.label}
                      >
                        <span className="srp-check-mark">
                          {item.status === "pass" ? "✓" : item.status === "warning" ? "!" : "×"}
                        </span>
                        <span className="srp-check-name">{item.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ⑥ 关键产物快捷入口 */}
              <div className="srp-panel">
                <div className="srp-panel-head">
                  <FolderIcon size={13} />
                  <span>产物与证据</span>
                </div>
                <div className="srp-quick-deck">
                  <button
                    type="button"
                    className="srp-deck-item"
                    onClick={() => {
                      onSelectDoc("README.md");
                      setTab("doc");
                    }}
                  >
                    <FileTextIcon size={14} />
                    <span className="srp-deck-name">README.md</span>
                    <span className="srp-deck-meta">任务报告</span>
                  </button>
                  {evidenceFiles.slice(0, 4).map((f) => (
                    <button
                      key={f.relativePath}
                      type="button"
                      className="srp-deck-item"
                      onClick={() => {
                        onSelectDoc(f.relativePath);
                        setTab("doc");
                      }}
                    >
                      <FileIcon size={14} />
                      <span className="srp-deck-name">{f.relativePath.replace(/^evidence\//, "")}</span>
                      <span className="srp-deck-meta">证据</span>
                    </button>
                  ))}
                  {patches.length > 0 && (
                    <button type="button" className="srp-deck-item" onClick={() => setTab("patches")}>
                      <GitBranchIcon size={14} />
                      <span className="srp-deck-name">{patches.length} 个 Patch</span>
                      <span className="srp-deck-meta">{unlandedCount > 0 ? `${unlandedCount} 待核` : "已同步"}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* ⑦ 底部快捷闭环操作 */}
              {run && run.status !== "archived" && (
                <div className="srp-cockpit-foot">
                  {archiving ? (
                    <div className="srp-archive-picker">
                      <span>归档为：</span>
                      <button type="button" className="srp-mini-btn is-primary" disabled={archiveBusy} onClick={() => void doArchive("adopted")}>
                        采纳
                      </button>
                      <button type="button" className="srp-mini-btn" disabled={archiveBusy} onClick={() => void doArchive("lessons")}>
                        经验
                      </button>
                      <button type="button" className="srp-mini-btn" disabled={archiveBusy} onClick={() => void doArchive("daily")}>
                        日常
                      </button>
                      <button type="button" className="srp-link-btn" disabled={archiveBusy} onClick={() => setArchiving(false)}>
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <button type="button" className="srp-ghost-btn" onClick={() => setTab("doc")}>
                        <FileTextIcon size={12} />阅读完整报告
                      </button>
                      <button type="button" className="srp-ghost-btn" onClick={() => setArchiving(true)}>
                        归档此任务
                      </button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* ── Tab 2: 报告与文档阅读（已修复 UTF-8 BOM 首行标题） ── */}
      {tab === "doc" && (
        <>
          <div className="srp-detail-subbar">
            {visibleFiles.length > 1 ? (
              <select
                className="srp-select"
                aria-label="切换任务文档"
                value={docPath}
                onChange={(e) => onSelectDoc(e.target.value)}
              >
                <option value="README.md">README.md</option>
                {visibleFiles
                  .filter((f) => f.relativePath !== "README.md")
                  .map((f) => (
                    <option key={f.relativePath} value={f.relativePath}>
                      {f.relativePath}
                    </option>
                  ))}
              </select>
            ) : (
              <span className="srp-doc-pill">{docPath}</span>
            )}
            {runFolder && (
              <button
                type="button"
                className="srp-ghost-btn"
                title="在右侧文件栏打开编辑"
                onClick={() => onOpenFile(`${runFolder}/${docPath}`)}
              >
                编辑
              </button>
            )}
          </div>
          <div className="srp-detail-scroll">
            {docObj?.kind === "pdf" ? (
              <PdfReader
                path={markdownPath}
                active
                className="db-run-pdf"
                title={docPath}
                src={"dashbear-run-pdf://document/?" + new URLSearchParams({ run: runId, path: docObj.relativePath })}
              />
            ) : docObj?.kind === "markdown" && markdownText ? (
              <MarkdownReader
                workspaceRoot={topic.workspaceRoot}
                path={markdownPath}
                prepared={prepared}
                loadImage={loadImage}
                visible
                onClick={handleClick}
              />
            ) : docObj?.kind === "code" ? (
              <TextReader text={docObj.content ?? ""} />
            ) : docObj?.kind === "image" ? (
              <ImageReader src={docObj.dataUrl || topicImageUrl(topic.id, markdownPath)} alt={docPath} />
            ) : (
              <div className="srp-empty-card">
                {docObj === null ? "该文档暂无内容或暂不可预览" : "正在加载文档…"}
              </div>
            )}
          </div>
        </>
      )}

      {/* ── Tab 3: Patch 校验 / Diff / 应用中心 ── */}
      {tab === "patches" && (
        <div className="srp-cockpit-scroll">
          {patches.length === 0 ? (
            <div className="srp-empty-card">当前任务暂无 Patch 记录</div>
          ) : (
            <div className="srp-patch-list">
              {patches.map((p: any) => {
                const expanded = expandedPatchId === p.id;
                const diffText = patchDiffs[p.id];
                const isApplied = p.status === "applied";
                const isReversed = p.status === "reversed";
                const statusText =
                  isApplied ? "已应用" : p.status === "validated" ? "已校验" : isReversed ? "已回退" : "待应用";
                const statusCls = isApplied ? "is-ok" : isReversed ? "" : "is-warn";
                return (
                  <div key={p.id} className="srp-patch-card">
                    <div className="srp-run-top">
                      <span className="srp-run-name" title={p.title}>{p.title || p.slug || p.id}</span>
                      <span className={`srp-chip ${statusCls}`}>{statusText}</span>
                    </div>
                    <div className="srp-run-tags">
                      <span className="srp-chip">
                        {Array.isArray(p.affectedPaths) ? `${p.affectedPaths.length} 个文件` : p.source}
                      </span>
                      <span className="srp-chip">{p.source === "candidate" ? "独立 Worktree" : "工作区补丁"}</span>
                      {p.updatedAt && <span className="srp-run-time">{relativeTime(p.updatedAt)}</span>}
                    </div>
                    <div className="srp-patch-ops">
                      <button type="button" className="srp-mini-btn" onClick={() => void togglePatchDiff(p)}>
                        {expanded ? "收起 Diff" : "查看 Diff"}
                      </button>
                      {!isApplied && !isReversed && (
                        <>
                          <button
                            type="button"
                            className="srp-mini-btn"
                            disabled={!!patchBusy}
                            onClick={() => void runPatchOp(p.id, "validate")}
                          >
                            {patchBusy === `${p.id}:validate` ? "校验中…" : "校验"}
                          </button>
                          <button
                            type="button"
                            className="srp-mini-btn is-primary"
                            disabled={!!patchBusy}
                            onClick={() => void runPatchOp(p.id, "apply")}
                          >
                            {patchBusy === `${p.id}:apply` ? "应用中…" : "应用落地"}
                          </button>
                        </>
                      )}
                      {isApplied && (
                        <button
                          type="button"
                          className="srp-mini-btn"
                          disabled={!!patchBusy}
                          onClick={() => void runPatchOp(p.id, "reverse")}
                        >
                          {patchBusy === `${p.id}:reverse` ? "回退中…" : "回退"}
                        </button>
                      )}
                    </div>
                    {expanded && (
                      <div className="srp-diff-box">
                        {diffText === undefined ? (
                          <span className="srp-panel-muted">正在读取 Diff…</span>
                        ) : !diffText ? (
                          <span className="srp-panel-muted">无可显示的 Diff 内容</span>
                        ) : (
                          <pre className="srp-diff-pre">
                            {diffText.split("\n").slice(0, 260).map((line, i) => {
                              const cls = line.startsWith("+") && !line.startsWith("+++")
                                ? "is-add"
                                : line.startsWith("-") && !line.startsWith("---")
                                  ? "is-del"
                                  : line.startsWith("@@")
                                    ? "is-hunk"
                                    : "";
                              return (
                                <span key={i} className={`srp-diff-line ${cls}`}>
                                  {line}
                                  {"\n"}
                                </span>
                              );
                            })}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ── Tab 4: 任务文件浏览 ── */}
      {tab === "files" && (
        <div className="srp-cockpit-scroll">
          {visibleFiles.length === 0 ? (
            <div className="srp-empty-card">该任务目录下暂无文件</div>
          ) : (
            <div className="srp-file-list">
              {visibleFiles.map((f) => (
                <div key={f.relativePath} className="srp-file-row">
                  <button
                    type="button"
                    className="srp-file-main"
                    onClick={() => {
                      onSelectDoc(f.relativePath);
                      setTab("doc");
                    }}
                  >
                    {/\.(md|markdown)$/i.test(f.relativePath) ? <FileTextIcon size={14} /> : <FileIcon size={14} />}
                    <span className="srp-file-path" title={f.relativePath}>{f.relativePath}</span>
                  </button>
                  {runFolder && (
                    <button
                      type="button"
                      className="srp-mini-btn"
                      onClick={() => onOpenFile(`${runFolder}/${f.relativePath}`)}
                    >
                      编辑
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ── 子视图 3：嵌入课题终端 Tab ── */
function EmbeddedTerminalTab({
  topic,
  shellId,
  onShellId,
  onNotify,
}: {
  topic: TopicRecord;
  shellId: string | null;
  onShellId: (id: string | null) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(!!shellId);

  useEffect(() => {
    if (shellId) {
      setChecked(true);
      return;
    }
    let alive = true;
    void window.dashbear
      .desk("list", { topic: topic.id })
      .then((list: any[]) => {
        if (!alive) return;
        const found = Array.isArray(list) ? list.find((s) => s.kind === "shell" && !s.archived) : null;
        if (found?.id) onShellId(found.id);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setChecked(true);
      });
    return () => {
      alive = false;
    };
  }, [topic.id, onShellId]);

  async function startShell() {
    if (busy) return;
    setBusy(true);
    try {
      const token = crypto.randomUUID();
      const data = await window.dashbear.desk("create", { topic: topic.id, kind: "shell", token });
      if (data?.need) {
        onNotify("使用内嵌终端需要先在「AI 工具与调度」安装 Herdr。", true);
        return;
      }
      const id = data?.session?.id || data?.id;
      if (id) onShellId(id);
      else {
        const list = await window.dashbear.desk("list", { topic: topic.id }).catch(() => []);
        const found = Array.isArray(list) ? list.find((s: any) => s.kind === "shell" && !s.archived) : null;
        if (found?.id) onShellId(found.id);
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  }

  if (!shellId) {
    return (
      <div className="srp-terminal-empty" data-testid="session-terminal-empty">
        <TerminalIcon size={28} />
        <strong>课题终端</strong>
        <span>在当前课题目录中直接运行命令，不打断左侧对话。</span>
        <button type="button" className="db-btn db-btn-primary" disabled={busy || !checked} onClick={() => void startShell()}>
          {busy ? "正在启动终端…" : "打开课题终端"}
        </button>
      </div>
    );
  }

  return (
    <div className="srp-terminal-wrap" data-testid="session-terminal-pane">
      <SessionConsole
        key={`${topic.id}:${shellId}`}
        topic={topic.id}
        id={shellId}
        kind="shell"
        showChat={() => {}}
        configure={() => onNotify("请前往左侧「AI 工具与调度」配置终端环境。")}
      />
    </div>
  );
}

/* ── 子视图 4：插件产物轻预览 + 档案 README + 工作区文件 Tab ── */
function ArtifactPreviewTab({
  topic,
  item,
  refreshToken,
  onOpenPluginPage,
  onOpenFile,
  onNotify,
}: {
  topic: TopicRecord;
  item: ArtifactTabItem;
  refreshToken: number;
  onOpenPluginPage: () => void;
  onOpenFile: (relativePath: string) => void;
  onNotify: (message: string, error?: boolean) => void;
}) {
  const { preview } = item;
  const [subTab, setSubTab] = useState<"preview" | "readme" | "files">("preview");
  const [imagePath, setImagePath] = useState(preview.kind === "image" ? preview.path : "");
  const [mdText, setMdText] = useState(preview.kind === "markdown" ? (preview.markdown ?? "") : "");
  const [workspace, setWorkspace] = useState<import("../../types.js").ArtifactWorkspaceDetail | null>(null);
  const [readmeText, setReadmeText] = useState<string | null>(null);
  const [wsFiles, setWsFiles] = useState<{ relativePath: string; isDirectory?: boolean }[]>([]);

  useEffect(() => {
    setSubTab("preview");
    setWorkspace(null);
    setReadmeText(null);
    setWsFiles([]);
  }, [item.id]);

  useEffect(() => {
    if (preview.kind === "image") setImagePath(preview.path);
  }, [preview]);

  useEffect(() => {
    if (typeof window.dashbear.resolveArtifactWorkspace !== "function") return;
    if (!item.key && !item.path) return;
    let alive = true;
    void window.dashbear
      .resolveArtifactWorkspace({
        topicId: topic.id,
        pluginId: item.pluginId,
        kind: item.objectKind,
        key: item.key || "",
        ...(item.path ? { path: item.path } : {}),
      })
      .then((res) => {
        if (alive && res) setWorkspace(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [topic.id, item.pluginId, item.objectKind, item.key, item.path, refreshToken]);

  useEffect(() => {
    if (subTab !== "readme" || !workspace?.readmePath) return;
    let alive = true;
    setReadmeText(null);
    void window.dashbear
      .readTopicFile({ topicId: topic.id, relativePath: workspace.readmePath, full: true })
      .then((res) => {
        if (alive) setReadmeText(res?.content ?? "");
      })
      .catch(() => {
        if (alive) setReadmeText("");
      });
    return () => {
      alive = false;
    };
  }, [subTab, topic.id, workspace?.readmePath, refreshToken]);

  useEffect(() => {
    if (subTab !== "files" || !workspace?.relativeDir) return;
    let alive = true;
    const base = workspace.relativeDir.replace(/\/+$/, "");
    void (async () => {
      try {
        const top = await window.dashbear.listTopicFiles({ topicId: topic.id, relativePath: base });
        const collected: { relativePath: string }[] = [];
        const dirs: string[] = [];
        for (const entry of Array.isArray(top) ? top : []) {
          if (!entry?.name || entry.link) continue;
          const rel = `${base}/${entry.name}`;
          if (entry.directory) dirs.push(rel);
          else collected.push({ relativePath: rel });
        }
        await Promise.all(
          dirs.slice(0, 12).map(async (dirRel) => {
            try {
              const sub = await window.dashbear.listTopicFiles({ topicId: topic.id, relativePath: dirRel });
              for (const child of Array.isArray(sub) ? sub : []) {
                if (!child?.name || child.directory || child.link) continue;
                collected.push({ relativePath: `${dirRel}/${child.name}` });
              }
            } catch {}
          }),
        );
        collected.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
        if (alive) setWsFiles(collected);
      } catch {
        if (alive) setWsFiles([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [subTab, topic.id, workspace?.relativeDir, refreshToken]);

  useEffect(() => {
    if (preview.kind !== "markdown") return;
    if (preview.markdown !== undefined) {
      setMdText(preview.markdown);
      return;
    }
    if (!preview.path) return;
    let alive = true;
    void window.dashbear
      .readTopicFile({ topicId: topic.id, relativePath: preview.path, full: true })
      .then((res) => {
        if (alive) setMdText(res.content ?? "");
      })
      .catch((e) => {
        if (alive) onNotify(String(e), true);
      });
    return () => {
      alive = false;
    };
  }, [topic.id, preview, refreshToken, onNotify]);

  return (
    <div className="srp-artifact-body" data-testid="session-artifact-preview">
      <div className="srp-detail-bar">
        <span className="srp-chip is-change">{item.pluginName}</span>
        <span className="srp-detail-title" title={preview.title}>{preview.title}</span>
        <button type="button" className="srp-ghost-btn" onClick={onOpenPluginPage}>
          <ExternalLinkIcon size={12} />在{item.pluginName}打开
        </button>
      </div>
      {workspace && (
        <div className="srp-variant-bar" role="tablist" aria-label="产物工作区视图">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "preview"}
            className={`srp-ghost-btn ${subTab === "preview" ? "is-active" : ""}`}
            onClick={() => setSubTab("preview")}
          >
            预览
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "readme"}
            className={`srp-ghost-btn ${subTab === "readme" ? "is-active" : ""}`}
            onClick={() => setSubTab("readme")}
          >
            档案 README
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "files"}
            className={`srp-ghost-btn ${subTab === "files" ? "is-active" : ""}`}
            onClick={() => setSubTab("files")}
          >
            工作区文件
          </button>
        </div>
      )}
      {subTab === "readme" && workspace ? (
        <div className="srp-detail-scroll">
          <div className="srp-detail-bar" style={{ paddingInline: 0, borderBottom: 0 }}>
            <span className="srp-panel-muted" title={workspace.readmePath}>{workspace.readmePath}</span>
            <button type="button" className="srp-mini-btn" onClick={() => onOpenFile(workspace.readmePath)}>
              编辑 README
            </button>
          </div>
          {readmeText === null ? (
            <div className="srp-empty-card">正在读取产物档案…</div>
          ) : !readmeText.trim() ? (
            <div className="srp-empty-card">该产物尚未生成 README.md 演进档案，点击右上角「编辑 README」或由 AI 下次更新产物时自动补齐。</div>
          ) : (
            <TopicMarkdown
              workspaceRoot={topic.workspaceRoot}
              path={workspace.readmePath}
              topicId={topic.id}
              text={readmeText}
              visible
              follow={(e) => {
                const href = clickedMarkdownHref(e);
                if (href) requestLink({ topicId: topic.id, href, workspaceRoot: topic.workspaceRoot, docPath: workspace.readmePath });
              }}
            />
          )}
        </div>
      ) : subTab === "files" && workspace ? (
        <div className="srp-cockpit-scroll">
          <div className="srp-panel-muted" style={{ marginBottom: 8 }}>{workspace.relativeDir}/</div>
          {wsFiles.length === 0 ? (
            <div className="srp-empty-card">暂无目录文件</div>
          ) : (
            <div className="srp-file-list">
              {wsFiles.map((f) => {
                const shortName = f.relativePath.startsWith(workspace.relativeDir + "/")
                  ? f.relativePath.slice(workspace.relativeDir.length + 1)
                  : f.relativePath;
                return (
                  <div key={f.relativePath} className="srp-file-row">
                    <button
                      type="button"
                      className="srp-file-main"
                      onClick={() => onOpenFile(f.relativePath)}
                    >
                      {/\.(md|markdown)$/i.test(shortName) ? <FileTextIcon size={14} /> : <FileIcon size={14} />}
                      <span className="srp-file-path" title={f.relativePath}>{shortName}</span>
                    </button>
                    <button type="button" className="srp-mini-btn" onClick={() => onOpenFile(f.relativePath)}>
                      打开
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <>
          {preview.kind === "image" && preview.variants && preview.variants.length > 1 && (
            <div className="srp-variant-bar">
              {preview.variants.map((v) => (
                <button
                  key={v.name}
                  type="button"
                  className={`srp-ghost-btn ${v.path === imagePath ? "is-active" : ""}`}
                  onClick={() => v.path && setImagePath(v.path)}
                >
                  {v.name}{v.primary ? " · 主图" : ""}
                </button>
              ))}
            </div>
          )}
          {preview.kind === "pdf" ? (
            <PdfReader
              path={preview.path}
              initialPage={preview.page ?? 1}
              active
              title={preview.title}
              className="db-run-pdf"
              src={"dashbear-run-pdf://document/?" + new URLSearchParams({ topic: topic.id, path: preview.path, v: String(refreshToken) })}
            />
          ) : preview.kind === "image" ? (
            <div className="srp-artifact-img-wrap">
              {preview.subtitle && <div className="srp-empty-card" style={{ width: "100%" }}>{preview.subtitle}</div>}
              <ImageReader src={topicImageUrl(topic.id, imagePath || preview.path)} alt={preview.title} />
            </div>
          ) : (
            <div className="srp-detail-scroll">
              {preview.subtitle && <div className="srp-empty-card" style={{ marginBottom: 12 }}>{preview.subtitle}</div>}
              <TopicMarkdown
                workspaceRoot={topic.workspaceRoot}
                path={preview.path || `${item.pluginId}/preview.md`}
                topicId={topic.id}
                text={mdText || "正在读取内容…"}
                visible
                follow={(e) => {
                  const href = clickedMarkdownHref(e);
                  if (href) requestLink({ topicId: topic.id, href, workspaceRoot: topic.workspaceRoot, docPath: preview.path || "" });
                }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
