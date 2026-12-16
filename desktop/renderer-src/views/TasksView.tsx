import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TaskRequests, queueKey, remember } from "../task-requests.js";
import {
  BookOpenIcon,
  OutlineIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
} from "../icons.js";
import {
  collectMarkdownImageSources,
  renderMarkdownWithToc,
  type MarkdownImageState,
} from "../markdown.js";
import { classifyImageSource, resolveRunRelativeImagePath } from "../run-image-paths.js";
import type { TasksSubRoute } from "../navigation-history.js";
import type { ReportItem, RunTreeNode, TopicRecord } from "../types.js";

interface Props {
  visible: boolean;
  topic: TopicRecord;
  initialQueue?: string;
  focusRunId: string | null;
  navRequest?: { seq: number; sub?: TasksSubRoute } | null;
  onNavChange?: (sub: TasksSubRoute, mode: "push" | "replace") => void;
  refreshToken: number;
  onFocusConsumed: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

const QUEUES: Array<{ id: string; label: string; hint?: string }> = [
  { id: "active", label: "活跃" },
  { id: "unlanded", label: "未落地" },
  { id: "suspended", label: "挂起", hint: "长期未推进的活跃任务会被自动标记为挂起，随时可继续推进或归档。" },
  { id: "archived", label: "已归档" },
  { id: "unregistered", label: "未登记目录" },
];

const MIN_SPLIT = 20;
const MAX_SPLIT = 80;

function reportSplit(value: number) {
  return Math.max(MIN_SPLIT, Math.min(MAX_SPLIT, Math.round(value)));
}

function ReportRail({ topicId, children }: { topicId: string; children: [React.ReactNode, React.ReactNode] }) {
  const storageKey = "dashbear.reportSplit." + topicId;
  const [percent, setPercent] = useState(() => {
    const saved = Number(window.localStorage.getItem(storageKey));
    return saved >= MIN_SPLIT && saved <= MAX_SPLIT ? reportSplit(saved) : 50;
  });
  const drag = useRef<{ id: number; y: number; height: number; start: number; latest: number } | null>(null);

  function commit(value: number) {
    const next = reportSplit(value);
    setPercent(next);
    window.localStorage.setItem(storageKey, String(next));
  }

  return (
    <aside className="db-doc-rail db-report-rail" data-testid="run-right-rail" aria-label="报告导航"
      style={{ gridTemplateRows: `minmax(0, ${percent}fr) auto minmax(0, ${100 - percent}fr)` }}>
      {children[0]}
      <div className="db-report-splitter" data-testid="report-splitter" role="separator" tabIndex={0}
        aria-label="调整报告列表与目录高度" aria-orientation="horizontal"
        aria-valuemin={MIN_SPLIT} aria-valuemax={MAX_SPLIT} aria-valuenow={percent}
        aria-valuetext={`报告列表占 ${percent}%`} title="上下拖动或按 ↑ ↓ 调整高度，双击恢复等分"
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary || drag.current) return;
          const grip = e.currentTarget;
          const height = grip.parentElement!.clientHeight - grip.offsetHeight;
          if (height <= 0) return;
          grip.setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, y: e.clientY, height, start: percent, latest: percent };
        }}
        onPointerMove={e => {
          const current = drag.current;
          if (current?.id !== e.pointerId) return;
          current.latest = reportSplit(current.start + (e.clientY - current.y) * 100 / current.height);
          setPercent(current.latest);
        }}
        onLostPointerCapture={e => {
          if (drag.current?.id !== e.pointerId) return;
          commit(drag.current.latest);
          drag.current = null;
        }}
        onDoubleClick={() => commit(50)}
        onKeyDown={e => {
          if (e.key === "ArrowUp") commit(percent - 5);
          else if (e.key === "ArrowDown") commit(percent + 5);
          else if (e.key === "Home") commit(MIN_SPLIT);
          else if (e.key === "End") commit(MAX_SPLIT);
          else if (e.key === "Enter") commit(50);
          else return;
          e.preventDefault();
        }}
      />
      {children[1]}
    </aside>
  );
}

interface ReportNavProps {
  current: string;
  onOpen: (path: string) => void;
}

function ReportLink({ path, title, depth, current, onOpen }: ReportNavProps & {
  path: string; title: string; depth: number;
}) {
  return (
    <button type="button" className={`db-tree-row ${current === path ? "is-active" : ""}`}
      aria-current={current === path ? "page" : undefined} title={path} data-run-report={path}
      style={{ paddingLeft: 10 + depth * 16 }} onClick={() => onOpen(path)}>
      <FileTextIcon size={14} /><span className="db-tree-label">{title}</span>
    </button>
  );
}

interface ReportFolderProps extends ReportNavProps {
  runId: string;
  directoryPath: string;
  folder: string;
  depth: number;
  token: string;
  visible: boolean;
  requests: TaskRequests;
  cache: Map<string, ReportItem[]>;
}

function ReportFolder(props: ReportFolderProps) {
  const { runId, directoryPath, folder, depth, current, onOpen, visible, requests, cache, token } = props;
  const [expanded, setExpanded] = useState(depth === 0 || current.startsWith(folder + "/"));
  const [limit, setLimit] = useState(100);
  const key = JSON.stringify(["reports", runId, directoryPath, folder, token]);
  const [items, setItems] = useState(() => cache.get(key));
  const [error, setError] = useState("");
  useEffect(() => {
    if (current.startsWith(folder + "/")) setExpanded(true);
  }, [current, folder]);
  useEffect(() => {
    if (!visible || !expanded) return;
    let live = true;
    const cached = cache.get(key);
    setItems(cached);
    setError("");
    if (cached) return;
    void requests.read(key, () => window.dashbear.listRunReports({ runId, directoryPath, folder }))
      .then(list => {
        if (!live) return;
        remember(cache, key, list, 48);
        setItems(list);
      }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [visible, expanded, key, cache, requests]);

  const active = items?.findIndex(item => item.relativePath === current || current.startsWith(item.relativePath + "/")) ?? -1;
  const count = Math.max(limit, active + 1);
  return <>
    <button className="db-tree-row" type="button" aria-expanded={expanded} data-report-folder={folder}
      style={{ paddingLeft: 5 + depth * 16 }} onClick={() => setExpanded(value => !value)}>
      {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
      <FolderIcon size={14} /><span className="db-tree-label">{folder.split("/").pop()}</span>
    </button>
    {expanded && (error || !items?.length
      ? <div className="db-report-note">{error || (items ? "暂无报告" : "正在读取…")}</div>
      : <>
          {items.slice(0, count).map(item => item.directory
            ? <ReportFolder {...props} key={item.relativePath} folder={item.relativePath} depth={depth + 1} />
            : <ReportLink key={item.relativePath} path={item.relativePath} title={item.title}
                depth={depth + 1} current={current} onOpen={onOpen} />)}
          {items.length > count && <button type="button" className="db-tree-row" onClick={() => setLimit(count + 100)}>加载更多</button>}
        </>)}
  </>;
}

interface CachedRunBundle {
  detail: any;
  listedPatchCount?: number;
  tree?: RunTreeNode[];
  treeToken?: number;
  docs: Map<string, any>;
}

function filterTree(nodes: RunTreeNode[], query: string): RunTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const out: RunTreeNode[] = [];
  for (const node of nodes) {
    if (node.type === "file") {
      if (node.name.toLowerCase().includes(q) || node.relativePath.toLowerCase().includes(q)) {
        out.push(node);
      }
    } else {
      const kids = filterTree(node.children ?? [], q);
      if (kids.length > 0 || node.name.toLowerCase().includes(q)) {
        out.push({ ...node, children: kids });
      }
    }
  }
  return out;
}

export const TasksView: React.FC<Props> = ({
  topic,
  visible,
  initialQueue,
  focusRunId,
  navRequest,
  onNavChange,
  refreshToken,
  onFocusConsumed,
  onToast,
}) => {
  const [queue, setQueue] = useState(initialQueue || "active");
  const [search, setSearch] = useState("");
  const [runType, setRunType] = useState("");
  const [runs, setRuns] = useState<any[]>([]);
  const [queueCounts, setQueueCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [tabLoading, setTabLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const reportCache = useRef(new Map<string, ReportItem[]>());
  const [treeLoading, setTreeLoading] = useState(false);
  const [runTree, setRunTree] = useState<RunTreeNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(() => new Set(["docs", "artifacts", "evidence", "patches"]));
  const [treeQuery, setTreeQuery] = useState("");
  const [loaded, setLoaded] = useState<{ key: string; doc: any } | null>(null);
  const [selection, setSelection] = useState<{ runId: string; report?: string; files?: string } | null>(null);
  const [imageStates, setImageStates] = useState<Record<string, MarkdownImageState>>({});
  const imageCacheRef = useRef<Map<string, MarkdownImageState>>(new Map());

  const [detailTab, setDetailTab] = useState<NonNullable<TasksSubRoute["detailTab"]>>("report");
  const [selectedPatchId, setSelectedPatchId] = useState<string | null>(null);
  const [patchContent, setPatchContent] = useState<string>("");
  const [patchLoading, setPatchLoading] = useState(false);
  const [patchActionBusy, setPatchActionBusy] = useState<string | null>(null);
  const patchTextCacheRef = useRef<Map<string, string>>(new Map());
  const [reportRailOpen, setReportRailOpen] = useState(true);
  const positions = useRef(new Map<string, number>());
  const readerRef = useRef<HTMLDivElement>(null);
  const [resuming, setResuming] = useState(false);

  // Batch / Single archive
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchCategory, setBatchCategory] = useState("daily");
  const [batchSummary, setBatchSummary] = useState("");
  const [batchWorking, setBatchWorking] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveCategory, setArchiveCategory] = useState("adopted");
  const [archiveSummary, setArchiveSummary] = useState("");

  // 收藏（独立查看标记，不影响任何队列）与归档批量清理
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleteFiles, setBulkDeleteFiles] = useState(false);
  const [bulkDeleteLoading, setBulkDeleteLoading] = useState(false);
  const [bulkDeleteWorking, setBulkDeleteWorking] = useState(false);
  const [bulkDeleteTargets, setBulkDeleteTargets] = useState<Array<{ id: string; title: string; version: number }> | null>(null);

  // 缓存局限于当前驻留课题，写入后重新核对。
  const queueCacheRef = useRef<Map<string, any[]>>(new Map());
  const requests = useRef(new TaskRequests());
  const currentRun = useRef<string | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!search.trim()) { setQuery(""); return; }
    const timer = setTimeout(() => setQuery(search.trim()), 160);
    return () => clearTimeout(timer);
  }, [search]);
  const runCacheRef = useRef<Map<string, CachedRunBundle>>(new Map());
  const reqSeqRef = useRef(0);
  const lastNavSeqRef = useRef(0);
  const pendingRunIdRef = useRef<string | null | undefined>(undefined);

  // Resizable left list split
  const splitRef = useRef<HTMLDivElement>(null);
  const [listWidth, setListWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem("dashbear.tasksListWidth"));
    return Number.isFinite(saved) && saved >= 220 && saved <= 520 ? saved : 290;
  });
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const draggingSplit = useRef(false);

  useEffect(() => {
    if (initialQueue) setQueue(initialQueue);
  }, [initialQueue]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingSplit.current || !splitRef.current) return;
      const left = splitRef.current.getBoundingClientRect().left;
      const next = Math.min(520, Math.max(220, e.clientX - left));
      setListWidth(next);
      window.localStorage.setItem("dashbear.tasksListWidth", String(next));
    };
    const onUp = () => {
      if (!draggingSplit.current) return;
      draggingSplit.current = false;
      setIsDraggingSplit(false);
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

  const key = queueKey(queue, runType, query, onlyFavorites);

  const readPage = (after?: string) => requests.current.read(
    JSON.stringify(["list", key, after]),
    () => window.dashbear.listRuns({
      topicId: topic.id, queue, runType: runType || undefined, search: query || undefined,
      includeArchived: true, limit: 80, cursor: after, favorite: onlyFavorites || undefined,
    }),
  );

  // 只取当前队列。已展示的页立即复用，重读不覆盖用户刚刚选择的任务。
  useLayoutEffect(() => {
    if (!visible) return;
    const seq = ++reqSeqRef.current;
    const cached = queueCacheRef.current.get(key);
    setCursor(undefined);
    setLoadingMore(false);
    setLoading(!cached);
    const show = (list: any[], fresh: boolean) => {
      setRuns(list);
      const target = pendingRunIdRef.current;
      const preferred = target === undefined ? currentRun.current : target;
      const found = preferred && list.some(r => r.id === preferred);
      if (!fresh && target && !found) return;
      pendingRunIdRef.current = undefined;
      const next = found ? preferred : target === null ? null : list[0]?.id ?? null;
      setSelectedRunId(next);
      if (fresh && next && !found) {
        onNavChange?.({ queue, runId: next, docPath: "README.md", detailTab }, "replace");
      }
    };
    if (cached) show(cached, false);
    else {
      setRuns([]);
      setSelectedRunId(null);
    }

    const load = async () => {
      let list: any[];
      if (queue === "unregistered") {
        const rec = await requests.current.read("unregistered", () =>
          window.dashbear.reconcileRuns({ topicId: topic.id, dryRun: true }));
        if (seq !== reqSeqRef.current) return;
        list = (rec?.unregistered ?? []).map((u: any, i: number) => ({
          id: "unreg_" + i + "_" + (u.relativeDirectory ?? u.path ?? ""),
          title: u.relativeDirectory ?? u.path ?? "未登记目录",
          runType: u.runType ?? "unregistered", relativeDirectory: u.relativeDirectory ?? u.path ?? "",
          unregistered: true,
        }));
      } else {
        const res = await readPage();
        if (seq !== reqSeqRef.current) return;
        if (res?.queueCounts) setQueueCounts(res.queueCounts);
        list = (res?.items ?? []).map((it: any) => it.run ?? it);
        let after = res?.nextCursor;
        // 返回已翻页的队列时保留选中项。首屏永远不等待额外页。
        const target = pendingRunIdRef.current ?? currentRun.current;
        while (after && target && !list.some(r => r.id === target) &&
            (pendingRunIdRef.current || list.length < (cached?.length ?? 0))) {
          const more = await readPage(after);
          if (seq !== reqSeqRef.current) return;
          if (!more?.items?.length || more.nextCursor === after) break;
          list.push(...more.items.map((it: any) => it.run ?? it));
          after = more.nextCursor;
        }
        setCursor(after);
      }
      remember(queueCacheRef.current, key, list, 20);
      show(list, true);
    };
    void load().catch(error => {
      if (seq === reqSeqRef.current) onToast(error instanceof Error ? error.message : String(error), true);
    }).finally(() => {
      if (seq === reqSeqRef.current) setLoading(false);
    });
    return () => { ++reqSeqRef.current; };
  }, [topic.id, key, refreshToken, revision, visible]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    const seq = reqSeqRef.current;
    setLoadingMore(true);
    try {
      const res = await readPage(cursor);
      if (seq !== reqSeqRef.current) return;
      const byId = new Map(runs.map(r => [r.id, r]));
      for (const item of res.items) byId.set(item.run.id, item.run);
      const list = [...byId.values()];
      remember(queueCacheRef.current, key, list, 20);
      setRuns(list);
      setCursor(res.nextCursor);
    } catch (error) {
      if (seq === reqSeqRef.current) onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      if (seq === reqSeqRef.current) setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (focusRunId) {
      pendingRunIdRef.current = focusRunId;
      setSelectedRunId(focusRunId);
      onFocusConsumed();
    }
  }, [focusRunId]);

  const selectedListRun = useMemo(
    () => runs.find(r => r.id === selectedRunId) ?? null,
    [runs, selectedRunId],
  );

  const directory = selectedListRun?.directoryPath;
  const selectedVersion = selectedListRun?.version;
  const listedPatchCount = selectedListRun?.patchCount;
  const readDocument = (id: string, dir: string, relativePath: string) =>
    requests.current.read(JSON.stringify(["doc", id, dir, relativePath]), () =>
      window.dashbear.readRunDocument({ runId: id, relativePath, directoryPath: dir }));

  // 任务、文档、目录各自取消过期结果。切换正文不重新扫描目录。
  useLayoutEffect(() => {
    if (!visible) return;
    const id = selectedRunId;
    if (id !== currentRun.current) {
      currentRun.current = id;
      setArchiveOpen(false);
      setSelectedPatchId(null);
      setPatchContent("");
      setTreeQuery("");
    }
    if (!id || selectedListRun?.unregistered) {
      setDetail(null);
      return;
    }
    const cached = runCacheRef.current.get(id);
    const valid = cached && (!directory || cached.detail.run.directoryPath === directory)
      && (!selectedVersion || cached.detail.run.version === selectedVersion);
    const bundle: CachedRunBundle = valid ? cached : { detail: null, docs: new Map() };
    if (selectedListRun) {
      // 新增补丁不一定改变 Run 版本，导航计数变化时仅淘汰旧补丁列表。
      const patches = bundle.listedPatchCount === listedPatchCount ? bundle.detail?.patches : undefined;
      bundle.detail = { ...bundle.detail, run: selectedListRun, patches };
      bundle.listedPatchCount = listedPatchCount;
    }
    setDetail(bundle.detail);
    if (bundle.detail) remember(runCacheRef.current, id, bundle, 24);
    if (bundle.detail && detailTab !== "patches") return;

    let alive = true;
    setTabLoading(true);
    void requests.current.read(JSON.stringify(["detail", id, listedPatchCount]), () => window.dashbear.getRun(id)).then(d => {
      if (!alive) return;
      bundle.detail = d;
      remember(runCacheRef.current, id, bundle, 24);
      setDetail(d);
    }).catch(error => {
      if (alive) onToast(error instanceof Error ? error.message : String(error), true);
    }).finally(() => { if (alive) setTabLoading(false); });
    return () => { alive = false; };
  }, [selectedRunId, directory, selectedVersion, listedPatchCount, detailTab, visible, refreshToken, revision]);

  const readerDir = visible && detailTab !== "patches" && detail?.run?.id === selectedRunId
    ? detail?.run?.directoryPath : undefined;
  const paths = selection?.runId === selectedRunId ? selection : null;
  const docPath = (detailTab === "files" ? paths?.files : paths?.report) ?? "README.md";
  const docKey = JSON.stringify([selectedRunId, docPath]);
  const docObj = loaded?.key === docKey ? loaded.doc : null;
  const docLoading = loaded?.key !== docKey;

  useLayoutEffect(() => {
    if (!readerDir || !selectedRunId) return;
    const bundle = runCacheRef.current.get(selectedRunId);
    if (!bundle) return;
    let alive = true;
    const cached = bundle.docs.get(docPath);
    setLoaded(cached ? { key: docKey, doc: cached } : null);
    setImageStates({});
    void readDocument(selectedRunId, readerDir, docPath).then(doc => {
      if (!alive) return;
      remember(bundle.docs, docPath, doc, 16);
      setLoaded({ key: docKey, doc });
    }).catch(error => {
      if (!alive) return;
      bundle.docs.delete(docPath);
      setLoaded({ key: docKey, doc: null });
      onToast(String(error), true);
    });
    return () => { alive = false; };
  }, [readerDir, docKey, selectedVersion, refreshToken, revision]);

  useLayoutEffect(() => {
    if (!readerDir || !selectedRunId) return;
    const bundle = runCacheRef.current.get(selectedRunId);
    if (!bundle) return;
    let alive = true;
    if (detailTab === "files") {
      setRunTree(bundle.tree ?? []);
      setTreeLoading(!bundle.tree);
      if (bundle.treeToken === refreshToken) return;
      void requests.current.read("tree:" + readerDir, () =>
        window.dashbear.listRunTree({ runId: selectedRunId, directoryPath: readerDir })
      ).then(tree => {
        if (!alive) return;
        bundle.treeToken = refreshToken;
        bundle.tree = tree;
        setRunTree(tree);
      }).catch(error => {
        if (alive) onToast(String(error), true);
      }).finally(() => { if (alive) setTreeLoading(false); });
    }
    return () => { alive = false; };
  }, [readerDir, selectedRunId, detailTab, selectedVersion, revision, refreshToken]);

  const openRunFile = (path: string, tab: "report" | "files" = detailTab === "files" ? "files" : "report") => {
    if (!selectedRunId) return;
    setSelection({ ...paths, runId: selectedRunId, [tab]: path });
    setDetailTab(tab);
    onNavChange?.({ queue, runId: selectedRunId, docPath: path, detailTab: tab }, "push");
  };

  // Apply browser-like back/forward navigation requests from the shell
  useEffect(() => {
    if (!navRequest || navRequest.seq === lastNavSeqRef.current) return;
    lastNavSeqRef.current = navRequest.seq;
    const sub = navRequest.sub;
    if (!sub) return;

    const nextQueue = sub.queue ?? queue;
    const queueChanged = nextQueue !== queue;
    if (queueChanged) {
      setQueue(nextQueue);
      setCheckedIds(new Set());
    }

    const tab = sub.detailTab ?? detailTab;
    setDetailTab(tab);
    const target = sub.runId === undefined ? selectedRunId : sub.runId;
    if (target && tab !== "patches" && sub.docPath) {
      setSelection(prev => ({
        ...(prev?.runId === target ? prev : {}), runId: target, [tab]: sub.docPath,
      }));
    }
    if (sub.runId !== undefined && sub.runId !== selectedRunId) {
      pendingRunIdRef.current = sub.runId;
      if (!queueChanged) setSelectedRunId(sub.runId);
    }
  }, [navRequest]);

  const markdownText = docObj?.kind === "markdown" ? (docObj.content ?? "") : "";
  const { html, toc } = useMemo(
    () => renderMarkdownWithToc(markdownText, {
      imageState: src => imageStates[src] ?? { status: "unavailable", reason: "无法解析的图片地址" },
    }),
    [markdownText, imageStates],
  );

  useLayoutEffect(() => {
    const reader = readerRef.current;
    if (!reader || !visible || detailTab === "patches" || docLoading) return;
    const top = positions.current.get(docKey) ?? 0;
    reader.scrollTop = top;
    // 图片尚未撑开正文时，等内容高度足够再恢复。用户主动滚动优先。
    const content = reader.firstElementChild;
    if (!content || reader.scrollTop >= top) return;
    const observer = new ResizeObserver(() => {
      reader.scrollTop = top;
      if (reader.scrollTop >= top) observer.disconnect();
    });
    const stop = () => observer.disconnect();
    observer.observe(content);
    reader.addEventListener("wheel", stop);
    reader.addEventListener("pointerdown", stop);
    return () => {
      stop();
      reader.removeEventListener("wheel", stop);
      reader.removeEventListener("pointerdown", stop);
    };
  }, [docKey, docLoading, detailTab, visible]);

  const openExternalFile = () => {
    if (selectedRunId) void window.dashbear.openRunPath({ runId: selectedRunId, relativePath: docPath, mode: "open" })
      .catch(error => onToast(String(error), true));
  };

  // 报告图片：按文档收集来源，经 readRunDocument 内联为 data URL（受 Run 目录边界与体积上限保护）
  useEffect(() => {
    if (!visible || detailTab === "patches" || detail?.run?.id !== selectedRunId) return;
    const sources = docObj?.kind === "markdown" ? collectMarkdownImageSources(markdownText) : [];
    if (!selectedRunId || sources.length === 0) {
      setImageStates({});
      return;
    }
    let alive = true;
    const dirHint = detail?.run?.directoryPath ?? selectedListRun?.directoryPath;
    const cacheKey = (src: string) => `${selectedRunId}::${docPath}::${src}`;
    const seeded: Record<string, MarkdownImageState> = {};
    const pending: Array<{ src: string; relativePath: string }> = [];

    for (const { src } of sources) {
      const cachedState = imageCacheRef.current.get(cacheKey(src));
      if (cachedState) {
        seeded[src] = cachedState;
        continue;
      }
      const classified = classifyImageSource(docObj.relativePath ?? docPath, src);
      if (classified.kind === "data") {
        seeded[src] = { status: "ready", url: classified.url };
      } else if (classified.kind === "external") {
        seeded[src] = { status: "unavailable", reason: "外部图片不内联显示", externalHref: classified.url };
      } else if (classified.kind === "unsupported") {
        seeded[src] = { status: "unavailable", reason: classified.reason };
      } else {
        seeded[src] = { status: "pending" };
        pending.push({ src, relativePath: classified.path });
      }
    }
    setImageStates(seeded);
    if (pending.length === 0) return;

    void (async () => {
      const resolved: Record<string, MarkdownImageState> = {};
      await Promise.all(pending.map(async ({ src, relativePath }) => {
        let state: MarkdownImageState;
        try {
          const doc = await window.dashbear.readRunDocument({
            runId: selectedRunId,
            relativePath,
            directoryPath: dirHint,
          });
          if (doc?.kind === "image" && doc.dataUrl) {
            state = { status: "ready", url: doc.dataUrl };
          } else if (doc?.kind === "missing") {
            state = { status: "unavailable", reason: "文件不存在", relativePath };
          } else if (doc?.kind === "binary") {
            state = { status: "unavailable", reason: doc.reason ?? "不是可内联预览的图片", relativePath };
          } else {
            state = { status: "unavailable", reason: "不是图片文件", relativePath };
          }
        } catch (error) {
          state = {
            status: "unavailable",
            reason: error instanceof Error ? error.message : String(error),
            relativePath,
          };
        }
        if (alive) remember(imageCacheRef.current, cacheKey(src), state, 32);
        resolved[src] = state;
      }));
      if (alive) setImageStates(prev => ({ ...prev, ...resolved }));
    })();

    return () => { alive = false; };
  }, [visible, detailTab, selectedRunId, docPath, markdownText, docObj?.kind, detail?.run?.id, detail?.run?.directoryPath, selectedListRun?.directoryPath]);
  const visibleTree = useMemo(() => filterTree(runTree, treeQuery), [runTree, treeQuery]);

  const handleDocClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (e.target as HTMLElement).closest("a");
    if (!anchor) return;
    const ext = anchor.getAttribute("data-external-href");
    if (ext) {
      e.preventDefault();
      await window.dashbear.openExternalUrl(ext).catch(() => undefined);
      return;
    }
    const rel = anchor.getAttribute("data-rel-href");
    if (rel && selectedRunId) {
      e.preventDefault();
      const target = anchor.closest(".db-md-image-unavailable") ? rel
        : resolveRunRelativeImagePath(docObj?.relativePath ?? docPath, rel);
      if (!target) return onToast("链接超出当前任务目录或路径无效", true);
      openRunFile(target, detailTab === "report" && /^(README\.md|docs\/.+\.(md|markdown|pdf))$/i.test(target) ? "report" : "files");
    }
  };

  const invalidateAndReload = () => {
    queueCacheRef.current.clear();
    if (selectedRunId) runCacheRef.current.delete(selectedRunId);
    patchTextCacheRef.current.clear();
    imageCacheRef.current.clear();
    requests.current.clear();
    setRevision(value => value + 1);
  };

  const handleArchiveSingle = async () => {
    if (!detail?.run) return;
    try {
      await window.dashbear.archiveRun({
        runId: detail.run.id,
        expectedVersion: detail.run.version,
        category: archiveCategory,
        summary: archiveSummary.trim() || detail.run.title,
      });
      setArchiveOpen(false);
      setArchiveSummary("");
      onToast("任务已归档");
      invalidateAndReload();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const handleResumeArchived = async () => {
    if (!detail?.run || resuming) return;
    setResuming(true);
    try {
      await window.dashbear.resumeRun({
        runId: detail.run.id,
        expectedVersion: detail.run.version,
        reason: "从已归档队列恢复为活跃任务",
      });
      onToast("已恢复为活跃任务");
      requests.current.clear();
      queueCacheRef.current.clear();
      runCacheRef.current.delete(detail.run.id);
      setQueue("active");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setResuming(false);
    }
  };

  const handleBatchArchive = async () => {
    if (checkedIds.size === 0 || batchWorking) return;
    setBatchWorking(true);
    let okCount = 0;
    try {
      for (const id of checkedIds) {
        const item = runs.find(r => r.id === id);
        await window.dashbear.archiveRun({
          runId: id,
          expectedVersion: item?.version,
          category: batchCategory,
          summary: batchSummary.trim() || item?.title || "批量归档",
        });
        okCount += 1;
      }
      setCheckedIds(new Set());
      setBatchOpen(false);
      setBatchSummary("");
      onToast(`已归档 ${okCount} 个任务`);
      invalidateAndReload();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBatchWorking(false);
    }
  };

  const handleReleaseWorkspace = async () => {
    if (!detail?.run) return;
    try {
      await window.dashbear.releaseRunWorkspace({
        runId: detail.run.id,
        expectedVersion: detail.run.version,
        reason: "管理台手动释放候选工作区",
      });
      onToast("已释放候选工作区");
      invalidateAndReload();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const handleDeleteRun = async () => {
    if (!detail?.run) return;
    try {
      await window.dashbear.deleteRun({
        runId: detail.run.id,
        expectedVersion: detail.run.version,
        reason: "管理台取消任务登记",
      });
      onToast("已移除任务登记（目录与文件未删除）");
      invalidateAndReload();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const handleToggleFavorite = async (targetRunId: string, next: boolean) => {
    try {
      const res = await window.dashbear.setRunFavorite({ runId: targetRunId, favorite: next });
      const favorite = res?.favorite === true;
      setRuns(prev => prev.map(r => (r.id === targetRunId ? { ...r, favorite } : r)));
      for (const [key, list] of queueCacheRef.current.entries()) {
        queueCacheRef.current.set(key, (list as any[]).map(r => (r.id === targetRunId ? { ...r, favorite } : r)));
      }
      const cached = runCacheRef.current.get(targetRunId);
      if (cached?.detail?.run) {
        runCacheRef.current.set(targetRunId, {
          ...cached,
          detail: { ...cached.detail, run: { ...cached.detail.run, favorite } },
        });
      }
      if (selectedRunId === targetRunId) {
        setDetail((prev: any) => (prev?.run?.id === targetRunId ? { ...prev, run: { ...prev.run, favorite } } : prev));
      }
      invalidateAndReload();
      onToast(favorite ? "已收藏" : "已取消收藏");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  // 批量清理范围：当前课题全部「已归档且未收藏」的任务；是否同步删除磁盘文件由弹窗勾选决定。
  const loadArchivedUnfavorited = async () => {
    const collected: any[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page += 1) {
      const res = await window.dashbear.listRuns({
        topicId: topic.id,
        status: "archived",
        favorite: false,
        includeArchived: true,
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      });
      const items = Array.isArray(res?.items) ? res.items : [];
      for (const item of items) collected.push(item?.run ? { ...item.run } : item);
      cursor = typeof res?.nextCursor === "string" && res.nextCursor ? res.nextCursor : undefined;
      if (cursor === undefined) break;
    }
    return collected;
  };

  const openBulkDelete = async () => {
    setBulkDeleteFiles(false);
    setBulkDeleteTargets(null);
    setBulkDeleteOpen(true);
    setBulkDeleteLoading(true);
    try {
      const targets = await loadArchivedUnfavorited();
      setBulkDeleteTargets(targets.map((r: any) => ({ id: r.id, title: r.title, version: r.version })));
    } catch (error) {
      setBulkDeleteOpen(false);
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBulkDeleteLoading(false);
    }
  };

  const handleBulkDelete = async () => {
    if (!bulkDeleteTargets || bulkDeleteTargets.length === 0 || bulkDeleteWorking) return;
    setBulkDeleteWorking(true);
    let okCount = 0;
    const failures: string[] = [];
    for (const target of bulkDeleteTargets) {
      try {
        const latest = await window.dashbear.getRun(target.id).catch(() => null);
        await window.dashbear.deleteRun({
          topicId: topic.id,
          runId: target.id,
          expectedVersion: latest?.run?.version ?? target.version,
          reason: "管理台批量清理已归档且未收藏的任务",
          deleteFiles: bulkDeleteFiles,
        });
        okCount += 1;
      } catch (error) {
        failures.push(`${target.title}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    setBulkDeleteWorking(false);
    setBulkDeleteOpen(false);
    setBulkDeleteTargets(null);
    setCheckedIds(new Set());
    queueCacheRef.current.clear();
    runCacheRef.current.clear();
    setSelectedRunId(null);
    setDetail(null);
    requests.current.clear();
    setRevision(value => value + 1);
    const scope = bulkDeleteFiles ? "（含磁盘文件）" : "（仅登记，磁盘文件保留）";
    if (failures.length === 0) {
      onToast(`已删除 ${okCount} 个归档任务${scope}`);
    } else {
      onToast(`已删除 ${okCount} 个，${failures.length} 个失败：${failures[0]}`, true);
    }
  };

  const handleReconcile = async () => {
    try {
      const res = await window.dashbear.reconcileRuns({ topicId: topic.id, dryRun: true });
      const counts = res?.counts ?? {};
      const issues = Number(counts.indexIssues ?? 0) + Number(counts.readmeIssues ?? 0)
        + Number(counts.unregisteredDirectories ?? 0) + Number(counts.worktrees ?? 0)
        + Number(counts.missingDirectories ?? 0);
      onToast(issues === 0 ? "对账完成：未发现问题" : `对账发现 ${issues} 项待处理`);
      invalidateAndReload();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const renderTreeNodes = (nodes: RunTreeNode[], depth = 0): React.ReactNode =>
    nodes.map(node => {
      if (node.type === "directory") {
        const isOpen = expandedDirs.has(node.relativePath) || treeQuery.trim().length > 0;
        return (
          <div key={node.relativePath}>
            <button
              type="button"
              className="db-tree-row"
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => {
                setExpandedDirs(prev => {
                  const next = new Set(prev);
                  if (next.has(node.relativePath)) next.delete(node.relativePath);
                  else next.add(node.relativePath);
                  return next;
                });
              }}
            >
              <span className="db-nav-icon" style={{ width: 13 }}>
                {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
              </span>
              <span className="db-nav-icon"><FolderIcon size={14} /></span>
              <span className="db-tree-label">{node.name}</span>
            </button>
            {isOpen && node.children && node.children.length > 0 && renderTreeNodes(node.children, depth + 1)}
          </div>
        );
      }

      const isActive = docPath === node.relativePath;
      const isMd = node.extension === ".md" || node.extension === ".markdown";
      return (
        <button
          key={node.relativePath}
          type="button"
          className={`db-tree-row ${isActive ? "is-active" : ""}`}
          style={{ paddingLeft: 22 + depth * 14 }}
          data-run-tree-file={node.relativePath}
          onClick={() => void openRunFile(node.relativePath)}
          title={node.relativePath}
        >
          <span className="db-nav-icon">{isMd ? <FileTextIcon size={14} /> : <FileIcon size={14} />}</span>
          <span className="db-tree-label">{node.name}</span>
        </button>
      );
    });

  const activeQueueMeta = QUEUES.find(q => q.id === queue);
  const isArchivedRun = detail?.run?.status === "archived" || queue === "archived";
  const patches: any[] = useMemo(() => (Array.isArray(detail?.patches) ? detail.patches : []), [detail]);
  const patchCount = Array.isArray(detail?.patches) ? patches.length : listedPatchCount;
  const selectedPatch = useMemo(
    () => patches.find(p => p.id === selectedPatchId) ?? patches[0] ?? null,
    [patches, selectedPatchId],
  );

  // Resolve relative path of a patch file inside detail.run.directoryPath and load its unified diff
  useEffect(() => {
    if (!visible || detailTab !== "patches" || !selectedPatch || !detail?.run || detail.run.id !== selectedRunId) {
      return;
    }
    const cacheKeyPatch = `${detail.run.id}::${selectedPatch.id}::${selectedPatch.updatedAt ?? ""}`;
    const cachedText = patchTextCacheRef.current.get(cacheKeyPatch);
    if (cachedText !== undefined) {
      setPatchContent(cachedText);
      setPatchLoading(false);
      return;
    }

    const normRunDir = String(detail.run.directoryPath || "").replaceAll("\\", "/").replace(/\/+$/, "");
    const normPatchPath = String(selectedPatch.patchPath || "").replaceAll("\\", "/");
    let rel = normPatchPath;
    if (normRunDir && normPatchPath.toLowerCase().startsWith(`${normRunDir.toLowerCase()}/`)) {
      rel = normPatchPath.slice(normRunDir.length + 1);
    } else if (/^[a-zA-Z]:\//.test(normPatchPath) || normPatchPath.startsWith("/")) {
      const idx = normPatchPath.lastIndexOf("/patches/");
      rel = idx !== -1 ? normPatchPath.slice(idx + 1) : `patches/${normPatchPath.split("/").pop() ?? ""}`;
    }

    let alive = true;
    setPatchLoading(true);
    void window.dashbear
      .readRunDocument({
        runId: detail.run.id,
        relativePath: rel,
        directoryPath: detail.run.directoryPath,
      })
      .then(doc => {
        if (!alive) return;
        const text = typeof doc?.content === "string" ? doc.content : "";
        remember(patchTextCacheRef.current, cacheKeyPatch, text, 16);
        setPatchContent(text);
      })
      .catch(() => {
        if (alive) setPatchContent("");
      })
      .finally(() => {
        if (alive) setPatchLoading(false);
      });
    return () => { alive = false; };
  }, [visible, selectedRunId, detailTab, selectedPatch?.id, selectedPatch?.updatedAt, detail?.run?.id, detail?.run?.directoryPath]);

  const handlePatchOp = async (op: "validate" | "apply" | "reverse") => {
    if (!detail?.run || !selectedPatch || patchActionBusy) return;
    setPatchActionBusy(op);
    try {
      if (op === "validate") {
        const res = await window.dashbear.validatePatch({ runId: detail.run.id, patchId: selectedPatch.id });
        const ok = res?.validation?.valid !== false;
        onToast(ok ? "Patch 校验通过" : "Patch 校验发现冲突或漂移", !ok);
      } else if (op === "apply") {
        await window.dashbear.applyPatch({ runId: detail.run.id, patchId: selectedPatch.id });
        onToast("已应用 Patch 到正式工作区");
      } else {
        await window.dashbear.reversePatch({ runId: detail.run.id, patchId: selectedPatch.id, reason: "管理台手动撤销回退 Patch" });
        onToast("已反向撤销该 Patch");
      }
      patchTextCacheRef.current.clear();
      invalidateAndReload();
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setPatchActionBusy(null);
    }
  };

  const patchStatusLabel = (status: string): { label: string; tone: string } => {
    switch (status) {
      case "applied": return { label: "已应用", tone: "green" };
      case "validated": return { label: "已校验", tone: "blue" };
      case "reversed": return { label: "已回退", tone: "amber" };
      case "created": return { label: "未应用", tone: "" };
      default: return { label: status || "未知", tone: "" };
    }
  };

  return (
    <div className="db-page-fixed" data-testid="view-tasks">
      <div className="db-toolbar">
        <div className="db-toolbar-group">
          <div className="db-seg" role="tablist">
            {QUEUES.map(q => {
              const cnt = queueCounts[q.id];
              return (
                <button
                  key={q.id}
                  type="button"
                  className={queue === q.id ? "is-active" : ""}
                  data-queue-tab={q.id}
                  onClick={() => {
                    pendingRunIdRef.current = undefined;
                    setSelection(null);
                    setQueue(q.id);
                    setCheckedIds(new Set());
                    onNavChange?.({ queue: q.id, runId: null, docPath: "README.md", detailTab }, "push");
                  }}
                >
                  {q.label}{typeof cnt === "number" && cnt > 0 ? ` ${cnt}` : ""}
                </button>
              );
            })}
          </div>
        </div>
        <div className="db-toolbar-group">
          <input
            className="db-input"
            style={{ width: 170 }}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="搜索任务..."
          />
          <select className="db-select" value={runType} onChange={e => setRunType(e.target.value)}>
            <option value="">全部类型</option>
            <option value="change">change</option>
            <option value="explore">explore</option>
            <option value="daily">daily</option>
          </select>
          {checkedIds.size > 0 && queue !== "archived" && (
            <button type="button" className="db-btn db-btn-primary" data-testid="batch-archive-btn" onClick={() => setBatchOpen(true)}>
              批量归档 ({checkedIds.size})
            </button>
          )}
          <button
            type="button"
            className={onlyFavorites ? "db-btn db-btn-primary" : "db-btn"}
            data-testid="favorites-filter-btn"
            onClick={() => setOnlyFavorites(v => !v)}
          >
            {onlyFavorites ? "只看收藏 ✓" : "只看收藏"}
          </button>
          {queue === "archived" && (
            <button
              type="button"
              className="db-btn db-btn-danger"
              data-testid="bulk-delete-archived-btn"
              onClick={() => void openBulkDelete()}
            >
              删除未收藏归档
            </button>
          )}
          <button type="button" className="db-btn" onClick={() => void handleReconcile()}>
            对账检查
          </button>
        </div>
      </div>

      {activeQueueMeta?.hint && (
        <div style={{ padding: "7px 16px", fontSize: 12, color: "var(--db-ink-muted)", borderBottom: "1px solid var(--db-border-subtle)", background: "var(--db-bg-sidebar)" }}>
          {activeQueueMeta.hint}
        </div>
      )}

      <div className="db-split" ref={splitRef}>
        <div className="db-split-left" style={{ width: listWidth }}>
          <div className="db-list-scroll" data-testid="tasks-list">
            {loading && runs.length === 0 ? (
              <div className="db-empty"><span>正在读取任务列表...</span></div>
            ) : runs.length === 0 ? (
              <div className="db-empty">
                <strong>当前队列为空</strong>
                <span>没有符合筛选条件的任务。</span>
              </div>
            ) : (
              runs.map((run: any) => (
                <div
                  key={run.id}
                  className={`db-list-row ${selectedRunId === run.id ? "is-active" : ""}`}
                  data-run-row={run.id}
                  onClick={() => {
                    pendingRunIdRef.current = undefined;
                    setSelection(null);
                    setSelectedRunId(run.id);
                    onNavChange?.({ queue, runId: run.id, docPath: "README.md", detailTab }, "push");
                  }}
                >
                  <div className="db-list-row-title">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      {queue !== "archived" && !run.unregistered && (
                        <input
                          type="checkbox"
                          checked={checkedIds.has(run.id)}
                          onClick={e => e.stopPropagation()}
                          onChange={e => {
                            const next = new Set(checkedIds);
                            if (e.target.checked) next.add(run.id);
                            else next.delete(run.id);
                            setCheckedIds(next);
                          }}
                        />
                      )}
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {run.title}
                      </span>
                      {!run.unregistered && (
                        <button
                          type="button"
                          className="db-btn db-btn-ghost sm"
                          style={{ padding: "0 4px", lineHeight: 1, flexShrink: 0 }}
                          data-testid={`favorite-toggle-${run.id}`}
                          title={run.favorite ? "取消收藏" : "收藏"}
                          onClick={e => {
                            e.stopPropagation();
                            void handleToggleFavorite(run.id, !run.favorite);
                          }}
                        >
                          {run.favorite ? "★" : "☆"}
                        </button>
                      )}
                    </span>
                    <span className="db-pill">{run.archiveCategory ?? run.runType}</span>
                  </div>
                  <div className="db-list-row-meta">
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {run.relativeDirectory}
                    </span>
                  </div>
                </div>
              ))
            )}
            {cursor && (
              <button type="button" className="db-btn" data-testid="tasks-load-more"
                disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? "正在加载…" : "加载更多任务"}
              </button>
            )}
          </div>
        </div>

        <div
          className={`db-split-resizer ${isDraggingSplit ? "is-dragging" : ""}`}
          onMouseDown={e => {
            e.preventDefault();
            draggingSplit.current = true;
            setIsDraggingSplit(true);
            document.body.style.cursor = "col-resize";
            document.body.style.userSelect = "none";
          }}
        />

        <div className="db-split-right" data-testid="task-detail-pane">
          {detail?.run && detail.run.id === selectedRunId ? (
            <>
              <div className="db-toolbar">
                <div className="db-toolbar-group" style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 360 }}>
                    {detail.run.title}
                  </strong>
                  <button
                    type="button"
                    className="db-btn db-btn-ghost sm"
                    data-testid="detail-favorite-toggle"
                    title={detail.run.favorite ? "取消收藏" : "收藏"}
                    onClick={() => void handleToggleFavorite(detail.run.id, !detail.run.favorite)}
                  >
                    {detail.run.favorite ? "★ 已收藏" : "☆ 收藏"}
                  </button>
                  <div className="db-seg">
                    <button
                      type="button"
                      className={detailTab === "report" ? "is-active" : ""}
                      data-task-detail-tab="report"
                      onClick={() => openRunFile(paths?.report ?? "README.md", "report")}
                    >
                      任务报告
                    </button>
                    <button type="button" className={detailTab === "files" ? "is-active" : ""}
                      data-task-detail-tab="files" onClick={() => openRunFile(paths?.files ?? "README.md", "files")}>
                      任务文件
                    </button>
                    <button
                      type="button"
                      className={detailTab === "patches" ? "is-active" : ""}
                      data-task-detail-tab="patches"
                      onClick={() => {
                        setDetailTab("patches");
                        onNavChange?.({ queue, runId: selectedRunId, docPath, detailTab: "patches" }, "push");
                      }}
                    >
                      Patch{patchCount != null ? ` ${patchCount}` : ""}
                    </button>
                  </div>
                </div>
                <div className="db-toolbar-group">
                  <button
                    type="button"
                    className="db-btn"
                    onClick={() => void window.dashbear.openRunPath({ runId: detail.run.id, relativePath: ".", mode: "reveal" })}
                  >
                    打开目录
                  </button>
                  {detail.run.workspacePath && (
                    <button type="button" className="db-btn" onClick={() => void handleReleaseWorkspace()}>
                      释放工作区
                    </button>
                  )}
                  {isArchivedRun ? (
                    <button type="button" className="db-btn db-btn-primary" disabled={resuming} onClick={() => void handleResumeArchived()}>
                      {resuming ? "恢复中..." : "恢复为活跃任务"}
                    </button>
                  ) : (
                    <button type="button" className="db-btn db-btn-primary" onClick={() => setArchiveOpen(true)}>
                      归档
                    </button>
                  )}
                  <button type="button" className="db-btn db-btn-danger" onClick={() => void handleDeleteRun()}>
                    取消登记
                  </button>
                </div>
              </div>

              {detailTab !== "patches" ? (
                <div className="db-reader-wrap">
                  {detailTab === "files" && (
                    <aside className="db-doc-rail" data-testid="run-files-tree">
                      <div className="db-doc-rail-header">
                        <input className="db-tree-search" value={treeQuery}
                          onChange={e => setTreeQuery(e.target.value)} placeholder="筛选文件…" />
                      </div>
                      <div className="db-doc-rail-body">
                        {treeLoading ? "正在读取文件…" : visibleTree.length ? renderTreeNodes(visibleTree) : "无匹配文件"}
                      </div>
                    </aside>
                  )}
                  <section className="db-run-reader" data-testid={detailTab === "report" ? "run-report-reader" : "run-file-reader"}>
                    <div className="db-reader-path">
                      <span title={detail.run.relativeDirectory + "/" + docPath}>{detail.run.relativeDirectory}/{docPath}</span>
                      {docObj?.kind === "pdf" && (
                        <button className="db-btn sm" type="button" onClick={openExternalFile}>外部打开 PDF</button>
                      )}
                      {detailTab === "report" && (
                        <button type="button" className="db-btn db-btn-ghost sm" aria-expanded={reportRailOpen}
                          data-testid="toggle-report-rail" onClick={() => setReportRailOpen(value => !value)}>
                          {reportRailOpen ? "收起侧栏" : "展开侧栏"}
                        </button>
                      )}
                      {docPath !== "README.md" && (detailTab === "files" || !reportRailOpen) && (
                        <button className="db-btn db-btn-ghost sm" type="button" onClick={() => openRunFile("README.md")}>
                          返回 README.md
                        </button>
                      )}
                    </div>
                    {docLoading ? <div className="db-empty">正在读取文档…</div>
                    : docObj?.kind === "pdf" ? (
                      <iframe key={docKey} className="db-run-pdf" title={docPath}
                        src={"dashbear-run-pdf://document/?" + new URLSearchParams({ run: detail.run.id, path: docObj.relativePath })} />
                    ) : (
                      <div className="db-reader-page">
                        <div key={docKey} ref={readerRef}
                          className="db-reader-main"
                          onScroll={e => remember(positions.current, docKey, e.currentTarget.scrollTop, 160)}>
                          {docObj?.kind === "markdown" && markdownText ? (
                            <div className="db-prose" onClick={handleDocClick} dangerouslySetInnerHTML={{ __html: html }} />
                          ) : docObj?.kind === "code" ? (
                            <pre className="db-code-block">{docObj.content}</pre>
                          ) : docObj?.kind === "image" && docObj.dataUrl ? (
                            <img src={docObj.dataUrl} alt={docPath} style={{ maxWidth: "100%" }} />
                          ) : docObj?.kind === "directory-listing" ? (
                            docObj.entries.map((entry: RunTreeNode) => (
                              <button key={entry.relativePath} className="db-tree-row" type="button"
                                onClick={() => openRunFile(entry.relativePath, "files")}>
                                {entry.name}{entry.type === "directory" ? "/" : ""}
                              </button>
                            ))
                          ) : docObj?.kind === "binary" ? (
                            <div className="db-empty">
                              <span>{docObj.reason || "此文件需要使用本机应用打开。"}</span>
                              <button type="button" className="db-btn" onClick={openExternalFile}>外部打开</button>
                            </div>
                          ) : (
                            <div className="db-empty">{docObj?.exists ? "文档为空" : "无法读取 " + docPath}</div>
                          )}
                        </div>
                      </div>
                    )}
                  </section>
                  {detailTab === "report" && reportRailOpen && (
                    <ReportRail key={topic.id} topicId={topic.id}>
                      <section>
                        <h3 className="db-doc-rail-header"><BookOpenIcon size={15} />切换报告</h3>
                        <nav className="db-doc-rail-body" aria-label="切换报告" data-testid="run-report-list" key={detail.run.id}>
                          <ReportLink path="README.md" title="README.md" depth={0} current={docPath} onOpen={openRunFile} />
                          <ReportFolder folder="docs" depth={0} current={docPath} onOpen={openRunFile}
                            runId={detail.run.id} directoryPath={detail.run.directoryPath}
                            token={JSON.stringify([refreshToken, selectedVersion, revision])} visible={visible}
                            cache={reportCache.current} requests={requests.current} />
                        </nav>
                      </section>
                      <section>
                        <h3 className="db-doc-rail-header"><OutlineIcon size={15} />本报告目录</h3>
                        <nav className="db-doc-rail-body" aria-label="本报告目录" data-testid="run-doc-outline" key={docKey}>
                          {toc.length ? toc.map(h => (
                            <button key={h.id} type="button" className={`db-toc-link lvl-${h.level}`} title={h.text}
                              onClick={() => readerRef.current?.querySelector("#" + h.id)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                              {h.text}
                            </button>
                          )) : <div className="db-report-note">{docLoading ? "正在读取…" : docObj?.kind === "pdf"
                            ? "请在 PDF 阅读器中查看书签" : "当前报告暂无标题"}</div>}
                        </nav>
                      </section>
                    </ReportRail>
                  )}
                </div>
              ) : (
                <div className="db-split" data-testid="run-patches-pane">
                  {tabLoading && patches.length === 0 ? <div className="db-empty">正在读取补丁…</div> : patches.length === 0 ? (
                    <div className="db-empty" style={{ flex: 1, marginTop: 64 }}>
                      <strong>当前任务暂无 Patch</strong>
                      <span>直接在正式工作区推进或探索类任务不会生成 Patch；走候选工作区提炼的 Patch 会展示在此。</span>
                    </div>
                  ) : (
                    <>
                      <div className="db-split-left" style={{ width: 260 }}>
                        <div className="db-list-scroll">
                          {patches.map((p: any) => {
                            const st = patchStatusLabel(p.status);
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className={`db-list-row ${selectedPatch?.id === p.id ? "is-active" : ""}`}
                                onClick={() => setSelectedPatchId(p.id)}
                              >
                                <div className="db-list-row-title">
                                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {p.title || p.slug || p.id}
                                  </span>
                                  <span className={`db-pill ${st.tone}`}>{st.label}</span>
                                </div>
                                <div className="db-list-row-meta">
                                  <span>{Array.isArray(p.affectedPaths) ? `${p.affectedPaths.length} 个文件` : ""}</span>
                                  <span>{p.source === "candidate" ? "候选工作区" : "工作区改动"}</span>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="db-split-right">
                        <div className="db-page-scroll">
                          {selectedPatch && (
                            <>
                              <div className="db-section-head" style={{ alignItems: "flex-start" }}>
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <h2 style={{ margin: 0, fontSize: 16 }}>{selectedPatch.title || selectedPatch.slug}</h2>
                                    <span className={`db-pill ${patchStatusLabel(selectedPatch.status).tone}`}>
                                      {patchStatusLabel(selectedPatch.status).label}
                                    </span>
                                  </div>
                                  <div style={{ fontSize: 12, fontFamily: "var(--db-font-mono)", color: "var(--db-ink-muted)", marginTop: 5 }}>
                                    {selectedPatch.id} · base {String(selectedPatch.baseCommit || "").slice(0, 7)} · sha256 {String(selectedPatch.sha256 || "").slice(0, 10)}
                                  </div>
                                </div>
                                <div className="db-toolbar-group">
                                  <button
                                    type="button"
                                    className="db-btn"
                                    disabled={!!patchActionBusy}
                                    onClick={() => void handlePatchOp("validate")}
                                  >
                                    {patchActionBusy === "validate" ? "校验中..." : "校验 Patch"}
                                  </button>
                                  {selectedPatch.status !== "applied" ? (
                                    <button
                                      type="button"
                                      className="db-btn db-btn-primary"
                                      disabled={!!patchActionBusy}
                                      onClick={() => void handlePatchOp("apply")}
                                    >
                                      {patchActionBusy === "apply" ? "应用中..." : "应用到工作区"}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="db-btn db-btn-danger"
                                      disabled={!!patchActionBusy}
                                      onClick={() => void handlePatchOp("reverse")}
                                    >
                                      {patchActionBusy === "reverse" ? "撤销中..." : "撤销回退"}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {Array.isArray(selectedPatch.affectedPaths) && selectedPatch.affectedPaths.length > 0 && (
                                <div className="db-section-card">
                                  <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>
                                    涉及文件（{selectedPatch.affectedPaths.length}）
                                  </div>
                                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                                    {selectedPatch.affectedPaths.map((fp: string) => (
                                      <span key={fp} className="db-pill" style={{ fontFamily: "var(--db-font-mono)" }}>
                                        {fp}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {patchLoading ? (
                                <div className="db-empty"><span>正在读取 Patch Diff...</span></div>
                              ) : patchContent ? (
                                <div className="db-code-block" style={{ maxHeight: 560 }}>
                                  {patchContent.split("\n").map((line, idx) => {
                                    const cls = line.startsWith("+") && !line.startsWith("+++")
                                      ? "db-diff-add"
                                      : line.startsWith("-") && !line.startsWith("---")
                                        ? "db-diff-del"
                                        : line.startsWith("@@") || line.startsWith("diff --git")
                                          ? "db-diff-hunk"
                                          : "";
                                    return <span key={idx} className={`db-diff-line ${cls}`}>{line}</span>;
                                  })}
                                </div>
                              ) : (
                                <div className="db-empty"><span>未能读取该 Patch 的 `.patch` 文本内容。</span></div>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="db-empty" style={{ marginTop: 64 }}>
              <strong>选择一个任务查看详情</strong>
              <span>左侧列表展示当前队列中的 Run，点击即可阅读任务报告与文件目录。</span>
            </div>
          )}
        </div>
      </div>

      {/* Single Archive Modal */}
      {archiveOpen && detail?.run && (
        <div className="db-modal-backdrop" onClick={() => setArchiveOpen(false)}>
          <div className="db-modal" style={{ width: 460 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>归档任务 · {detail.run.title}</h3>
            <div className="db-field">
              <label>归档类别</label>
              <select className="db-select" value={archiveCategory} onChange={e => setArchiveCategory(e.target.value)}>
                <option value="adopted">adopted（已采纳）</option>
                <option value="lessons">lessons（经验教训）</option>
                <option value="daily">daily（日常记录）</option>
              </select>
            </div>
            <div className="db-field">
              <label>归档摘要</label>
              <textarea className="db-textarea" rows={3} value={archiveSummary} onChange={e => setArchiveSummary(e.target.value)} placeholder="简述该任务的产出或结论..." />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="db-btn" onClick={() => setArchiveOpen(false)}>取消</button>
              <button type="button" className="db-btn db-btn-primary" onClick={() => void handleArchiveSingle()}>确认归档</button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Archive Modal */}
      {batchOpen && (
        <div className="db-modal-backdrop" onClick={() => setBatchOpen(false)}>
          <div className="db-modal" data-testid="batch-archive-modal" style={{ width: 460 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>批量归档 {checkedIds.size} 个任务</h3>
            <div className="db-field">
              <label>统一归档类别</label>
              <select className="db-select" value={batchCategory} onChange={e => setBatchCategory(e.target.value)}>
                <option value="daily">daily（日常记录）</option>
                <option value="adopted">adopted（已采纳）</option>
                <option value="lessons">lessons（经验教训）</option>
              </select>
            </div>
            <div className="db-field">
              <label>摘要（可选）</label>
              <input className="db-input" value={batchSummary} onChange={e => setBatchSummary(e.target.value)} />
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="db-btn" onClick={() => setBatchOpen(false)}>取消</button>
              <button type="button" className="db-btn db-btn-primary" disabled={batchWorking} onClick={() => void handleBatchArchive()}>
                {batchWorking ? "归档中..." : "确认批量归档"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 批量删除归档且未收藏任务：二次确认弹窗 */}
      {bulkDeleteOpen && (
        <div className="db-modal-backdrop" onClick={() => { if (!bulkDeleteWorking) setBulkDeleteOpen(false); }}>
          <div className="db-modal" data-testid="bulk-delete-modal" style={{ width: 480 }} onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>删除全部已归档且未收藏的任务</h3>
            {bulkDeleteLoading ? (
              <div className="db-empty"><span>正在统计当前课题的归档任务...</span></div>
            ) : (
              <>
                <p style={{ fontSize: 13, margin: "0 0 10px" }}>
                  当前课题共有 <strong>{bulkDeleteTargets?.length ?? 0}</strong> 个已归档且未收藏的任务将被删除；已收藏的任务不受影响。
                </p>
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    data-testid="bulk-delete-files-checkbox"
                    checked={bulkDeleteFiles}
                    onChange={e => setBulkDeleteFiles(e.target.checked)}
                  />
                  同时删除磁盘上的归档目录与文件
                </label>
                {bulkDeleteFiles ? (
                  <p
                    data-testid="bulk-delete-files-warning"
                    style={{ color: "var(--db-danger)", fontSize: 12.5, fontWeight: 600, marginTop: 8 }}
                  >
                    危险：归档目录、README、证据与 patch 文件会从磁盘上永久删除，无法通过内核恢复。
                  </p>
                ) : (
                  <p style={{ fontSize: 12, color: "var(--db-ink-muted)", marginTop: 8 }}>
                    不勾选时只删除内核登记，磁盘上的归档目录与文件保持不变。
                  </p>
                )}
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
                  <button type="button" className="db-btn" disabled={bulkDeleteWorking} onClick={() => setBulkDeleteOpen(false)}>取消</button>
                  <button
                    type="button"
                    className="db-btn db-btn-danger"
                    data-testid="bulk-delete-confirm"
                    disabled={bulkDeleteWorking || !bulkDeleteTargets || bulkDeleteTargets.length === 0}
                    onClick={() => void handleBulkDelete()}
                  >
                    {bulkDeleteWorking ? "删除中..." : `确认删除 ${bulkDeleteTargets?.length ?? 0} 个任务`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
