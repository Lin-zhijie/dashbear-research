import { isImeKey } from "../ime.js";
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import { requestLink } from "../links.js";
import { copyObjectLink, revealAnchor } from "../document-link.js";
import { TaskRequests, queueKey, readOnVisit, remember } from "../task-requests.js";
import { usePageEvents } from "./PageWorkspace.js";
import {
  OutlineIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
} from "../icons.js";
import {
  ImageReader, MarkdownReader, PdfReader, prepareMarkdown, resolveDocumentPath, TextReader,
} from "@dashbear/document-kit";
import type { TasksSubRoute } from "../navigation-history.js";
import type { RunFileItem, RunTreeNode, TopicRecord } from "../types.js";

import { topicImageUrl, useTopicImages } from "./TopicMarkdown.js";

const TopicDocxViewer = lazy(() => import("./TopicDocxViewer.js"));

interface Props {
  visible: boolean;
  topic: TopicRecord;
  initialQueue?: string;
  onAskBot: (prompt: string) => void;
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
  { id: "suspended", label: "挂起", hint: "长期未推进的未落地任务会自动挂起，随时可继续推进或归档。" },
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
    <aside className="db-doc-rail db-report-rail" data-testid="run-right-rail" aria-label="文件导航"
      style={{ gridTemplateRows: `minmax(0, ${percent}fr) auto minmax(0, ${100 - percent}fr)` }}>
      {children[0]}
      <div className="db-report-splitter" data-testid="report-splitter" role="separator" tabIndex={0}
        aria-label="调整文件列表与目录高度" aria-orientation="horizontal"
        aria-valuemin={MIN_SPLIT} aria-valuemax={MAX_SPLIT} aria-valuenow={percent}
        aria-valuetext={`文件列表占 ${percent}%`} title="上下拖动或按 ↑ ↓ 调整高度，双击恢复等分"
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

interface FileNavProps {
  current: string;
  onOpen: (path: string) => void;
}

function FileLink({ path, title, depth, current, onOpen }: FileNavProps & {
  path: string; title: string; depth: number;
}) {
  return (
    <button type="button" className={`db-tree-row ${current === path ? "is-active" : ""}`}
      aria-current={current === path ? "page" : undefined} title={path} data-run-tree-file={path}
      style={{ paddingLeft: 10 + depth * 16 }} onClick={() => onOpen(path)}>
      {/\.(md|markdown)$/i.test(path) ? <FileTextIcon size={14} /> : <FileIcon size={14} />}
      <span className="db-tree-label">{title}</span>
    </button>
  );
}

interface FileFolderProps extends FileNavProps {
  runId: string;
  directoryPath: string;
  folder: string;
  query?: string;
  depth: number;
  token: string;
  visible: boolean;
  requests: TaskRequests;
  cache: Map<string, RunFileItem[]>;
}

function FileFolder(props: FileFolderProps) {
  const { runId, directoryPath, folder, depth, current, onOpen, visible, requests, cache, token } = props;
  const query = props.query ?? "";
  const recursive = !!query;
  const [expanded, setExpanded] = useState(!folder || folder === "docs" || current.startsWith(folder + "/"));
  const [limit, setLimit] = useState(100);
  const key = JSON.stringify(["files", runId, directoryPath, folder, recursive, token]);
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
    void requests.read(key, () => window.dashbear.listRunFiles({ runId, directoryPath, folder, recursive }))
      .then(list => {
        if (!live) return;
        remember(cache, key, list, 48);
        setItems(list);
      }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [visible, expanded, key, cache, requests]);

  const filtered = useMemo(() => query
    ? items?.filter(item => item.relativePath.toLowerCase().includes(query))
    : items, [items, query]);
  const active = filtered?.findIndex(item => item.relativePath === current || current.startsWith(item.relativePath + "/")) ?? -1;
  const count = Math.max(limit, active + 1);
  const indent = folder ? depth + 1 : depth;
  return <>
    {folder && <button className="db-tree-row" type="button" aria-expanded={expanded} data-run-folder={folder}
      style={{ paddingLeft: 5 + depth * 16 }} onClick={() => setExpanded(value => !value)}>
      {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
      <FolderIcon size={14} /><span className="db-tree-label">{folder.split("/").pop()}</span>
    </button>}
    {expanded && (error || !filtered?.length
      ? <div className="db-report-note">{error || (!filtered ? "正在读取…" : query ? "无匹配文件" : "空目录")}</div>
      : <>
          {filtered.slice(0, count).map(item => item.directory
            ? <FileFolder {...props} key={item.relativePath} folder={item.relativePath} depth={indent} />
            : <FileLink key={item.relativePath} path={item.relativePath} title={item.title}
                depth={indent} current={current} onOpen={onOpen} />)}
          {filtered.length > count && <button type="button" className="db-tree-row" onClick={() => setLimit(count + 100)}>加载更多</button>}
        </>)}
  </>;
}

interface CachedRunBundle {
  detail: any;
  listedPatchCount?: number;
  docs: Map<string, any>;
}

export const TasksView: React.FC<Props> = ({
  topic,
  visible,
  initialQueue,
  onAskBot,
  focusRunId,
  navRequest,
  onNavChange,
  refreshToken,
  onFocusConsumed,
  onToast,
}) => {
  const [drawer, setDrawer] = useState<"list" | "rail" | null>(null);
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
  const [queueRevision, setQueueRevision] = useState(0);
  const [savingKeepOpen, setSavingKeepOpen] = useState<string | null>(null);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const fileCache = useRef(new Map<string, RunFileItem[]>());
  const [treeQuery, setTreeQuery] = useState("");
  const [loaded, setLoaded] = useState<{ key: string; doc: any } | null>(null);
  const [selection, setSelection] = useState<{ runId: string; path: string } | null>(null);

  const [detailTab, setDetailTab] = useState<NonNullable<TasksSubRoute["detailTab"]>>("files");
  const [selectedPatchId, setSelectedPatchId] = useState<string | null>(null);
  const [patchContent, setPatchContent] = useState<string>("");
  const [patchLoading, setPatchLoading] = useState(false);
  const [patchActionBusy, setPatchActionBusy] = useState<string | null>(null);
  const patchTextCacheRef = useRef<Map<string, string>>(new Map());
  const page = usePageEvents();
  const link = visible ? page?.link : undefined;
  // A direct destination remains readable outside the current page of a filtered list.
  const exactRun = useRef<string | undefined>(undefined);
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
      const preferred = exactRun.current ?? (target === undefined ? currentRun.current : target);
      const found = preferred && list.some(r => r.id === preferred);
      if (exactRun.current && !found) {
        setSelectedRunId(exactRun.current);
        return;
      }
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
      setSelectedRunId(exactRun.current ?? null);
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
        while (!exactRun.current && after && target && !list.some(r => r.id === target) &&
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
  }, [topic.id, key, refreshToken, revision, queue === "unregistered" ? 0 : queueRevision, visible]);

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
      exactRun.current = focusRunId;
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
    requests.current.read(JSON.stringify(["doc", id, dir, relativePath, selectedVersion, refreshToken, revision]), () =>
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
    void requests.current.read(JSON.stringify(["detail", id, selectedVersion, listedPatchCount]), () => window.dashbear.getRun(id)).then(d => {
      if (!alive) return;
      if (d?.run?.id !== id || d.run.topicId !== topic.id) throw Error("找不到该课题下的任务");
      bundle.detail = d;
      remember(runCacheRef.current, id, bundle, 24);
      setDetail(d);
    }).catch(error => {
      if (alive) {
        if (link?.key === id) page?.onLocated?.(link.seq,undefined,"无法打开此任务");
        else onToast(error instanceof Error ? error.message : String(error), true);
      }
    }).finally(() => { if (alive) setTabLoading(false); });
    return () => { alive = false; };
  }, [selectedRunId, directory, selectedVersion, listedPatchCount, detailTab, visible, refreshToken, revision]);

  const readerDir = visible && detailTab !== "patches" && detail?.run?.id === selectedRunId
    ? detail?.run?.directoryPath : undefined;
  const docPath = selection?.runId === selectedRunId ? selection.path : "README.md";
  const docKey = JSON.stringify([selectedRunId, docPath]);
  const docObj = loaded?.key === docKey ? loaded.doc : null;
  const docLoading = loaded?.key !== docKey;
  const lastCheck = useRef("");

  useLayoutEffect(() => {
    if (!readerDir || !selectedRunId) return;
    const bundle = runCacheRef.current.get(selectedRunId);
    if (!bundle) return;
    let alive = true;
    const cached = bundle.docs.get(docPath);
    setLoaded(cached ? { key: docKey, doc: cached } : null);
    const version = JSON.stringify([refreshToken, revision]);
    const warm = lastCheck.current === version && !!cached && !link;
    lastCheck.current = version;
    const stop = readOnVisit(warm, () => {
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
    });
    return () => { alive = false; stop(); };
  }, [readerDir, docKey, selectedVersion, refreshToken, revision]);

  const openRunFile = (path: string) => {
    setDrawer(null);
    if (!selectedRunId) return;
    setSelection({ runId: selectedRunId, path });
    setDetailTab("files");
    onNavChange?.({ queue, runId: selectedRunId, docPath: path, detailTab: "files" }, "push");
  };

  // Apply browser-like back/forward navigation requests from the shell
  useLayoutEffect(() => {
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
    exactRun.current = target || undefined;
    if (target && sub.docPath) setSelection({ runId: target, path: sub.docPath });
    if (sub.runId !== undefined && sub.runId !== selectedRunId) {
      pendingRunIdRef.current = sub.runId;
      setSelectedRunId(sub.runId);
    }
  }, [navRequest]);

  const markdownText = docObj?.kind === "markdown" ? (docObj.content ?? "") : "";
  const runFolder = String(detail?.run?.relativeDirectory ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const markdownPath = [runFolder, docObj?.relativePath ?? docPath].filter(Boolean).join("/");
  const reportPage = page?.report;
  const setTool = page?.setToolLabel;
  const filesAvailable = !!readerDir;
  useLayoutEffect(()=>{
    setTool?.(filesAvailable ? "文件与大纲" : "");
  },[filesAvailable,setTool]);
  useEffect(()=>{
    if (!link || !readerDir || docLoading || link.key !== selectedRunId || link.path !== docPath) return;
    if (!docObj || docObj.kind === "missing") page?.onLocated?.(link.seq,undefined,"任务中找不到该文件");
    else {
      page?.onLocated?.(link.seq,selectedRunId);
      if (link.anchor) revealAnchor(readerRef.current,link.anchor,onToast);
    }
  },[link,readerDir,docLoading,selectedRunId,docPath,docObj,page?.onLocated]);
  const current = selectedListRun ?? (detail?.run?.id === selectedRunId ? detail.run : undefined);
  const contextPath = detail?.run?.id === selectedRunId && detailTab !== "patches" ? markdownPath : undefined;
  useLayoutEffect(() => {
    reportPage?.(current && /^run_/.test(current.id) ? {
      key: current.id, title: current.title, runId: current.id, path: contextPath,
      detail: detailTab === "patches" ? "任务补丁" : docPath,
    } : null);
  }, [reportPage,current?.id,current?.title,contextPath,docPath,detailTab]);
  const prepared = useMemo(() => prepareMarkdown(markdownText, markdownPath, topic.workspaceRoot),
    [markdownText, markdownPath, topic.workspaceRoot]);
  const { toc } = prepared;
  const loadImage = useTopicImages(topic.id, refreshToken + revision);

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

  const handleDocClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const href = clickedMarkdownHref(e);
    if (!href) return;
    if (href.startsWith("#")) {
      try { revealAnchor(readerRef.current,decodeURIComponent(href.slice(1)),onToast); }
      catch { onToast("链接编码无效",true); }
      return;
    }
    if (!/^[a-z]+:/i.test(href) && runFolder && !href.includes("#")) {
      const file = resolveDocumentPath(markdownPath, href, topic.workspaceRoot);
      if (file?.startsWith(runFolder + "/")) return openRunFile(file.slice(runFolder.length+1));
    }
    requestLink({topicId:topic.id,href,workspaceRoot:topic.workspaceRoot,docPath:markdownPath});
  };

  const invalidateAndReload = () => {
    queueCacheRef.current.clear();
    if (selectedRunId) runCacheRef.current.delete(selectedRunId);
    patchTextCacheRef.current.clear();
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

  const handleToggleKeepOpen = async () => {
    if (savingKeepOpen || !detail?.run) return;
    const { id: runId, version: expectedVersion, keepOpen } = detail.run;
    const seq = reqSeqRef.current;
    setSavingKeepOpen(runId);
    try {
      const { receipt } = await window.dashbear.updateRun({
        runId, expectedVersion, patch: { keepOpen: !keepOpen },
      });
      if (receipt?.runId !== runId || receipt.keepOpen !== !keepOpen || !Number.isInteger(receipt.version) || receipt.version <= expectedVersion) {
        throw new Error("内核未确认常驻设置，请检查内核版本并刷新任务。");
      }
      // 只更新目标任务，队列归属和排序交给内核重新计算。保留当前页，避免慢回执重置新选择。
      for (const [cacheKey, list] of queueCacheRef.current) {
        const index = list.findIndex(run => run.id === runId);
        if (index < 0 || list[index].version >= receipt.version) continue;
        const updated = list.slice();
        if (queue === "suspended") updated.splice(index, 1);
        else updated[index] = { ...list[index], keepOpen: receipt.keepOpen, version: receipt.version };
        queueCacheRef.current.set(cacheKey, updated);
      }
      if (queue === "suspended" && seq === reqSeqRef.current) {
        setCheckedIds(previous => {
          const next = new Set(previous);
          next.delete(runId);
          return next;
        });
      }
      runCacheRef.current.delete(runId);
      onToast(keepOpen ? "已取消常驻，从现在重新计时" : queue === "suspended" ? "已开启常驻并解除挂起" : "已开启常驻");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      requests.current.clear();
      setQueueRevision(value => value + 1);
      setSavingKeepOpen(null);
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
    <div className="db-page-fixed db-tasks" data-testid="view-tasks" data-drawer={drawer}
      onKeyDown={e => { if (e.key === "Escape" && !isImeKey(e)) setDrawer(null); }}>
      <div className="db-toolbar">
        <div className="db-toolbar-group">
          <button className="db-btn sm db-task-list-toggle" aria-expanded={drawer === "list"}
            onClick={() => setDrawer(drawer === "list" ? null : "list")}>任务列表</button>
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
                    exactRun.current = undefined;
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
            <option value="change">变更</option>
            <option value="explore">探索</option>
            <option value="daily">日常</option>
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

      {exactRun.current && !loading && !selectedListRun && detail?.run?.id===selectedRunId &&
        <div className="db-report-note" role="status">已定位到任务，当前筛选或列表分页未包含它。
          <button type="button" className="db-btn sm" onClick={()=>{
            setSearch("");setRunType("");setOnlyFavorites(false);
            setQueue(detail.run.status==="archived"?"archived":"active");
            pendingRunIdRef.current=detail.run.id;
            exactRun.current=undefined;
            setQueueRevision(n=>n+1);
          }}>在列表中定位</button>
        </div>}
      {activeQueueMeta?.hint && (
        <div style={{ padding: "7px 16px", fontSize: 12, color: "var(--db-ink-muted)", borderBottom: "1px solid var(--db-border-subtle)", background: "var(--db-bg-sidebar)" }}>
          {activeQueueMeta.hint}
        </div>
      )}

      <div className="db-split" ref={splitRef}>
        {drawer && <button className="db-task-scrim" aria-label="收起导航" onClick={() => setDrawer(null)} />}
        <div className="db-split-left" style={{ width: listWidth }}>
          <div className="db-list-scroll" data-testid="tasks-list">
            {loading && runs.length === 0 ? (
              <div className="db-empty"><span>正在读取任务列表...</span></div>
            ) : runs.length === 0 ? (
              <div className="db-empty">
                <strong>当前队列为空</strong>
                <span>没有符合筛选条件的课题任务。</span>
              </div>
            ) : (
              runs.map((run: any) => (
                <div
                  key={run.id}
                  className={`db-list-row ${selectedRunId === run.id ? "is-active" : ""}`}
                  data-run-row={run.id}
                  tabIndex={0}
                  onKeyDown={e => { if (e.target === e.currentTarget && e.key === "Enter" && !isImeKey(e)) e.currentTarget.click(); }}
                  onClick={() => {
                    exactRun.current = undefined;
                    pendingRunIdRef.current = undefined;
                    setSelection(null);
                    setDrawer(null);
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
                    <span className="db-pill">{run.archiveCategory ?? ({ change: "变更", explore: "探索", daily: "日常" } as Record<string,string>)[run.runType] ?? run.runType}</span>
                  </div>
                  <div className="db-list-row-meta">
                    {run.keepOpen && <span style={{ flexShrink: 0 }}>常驻</span>}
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
                  {!isArchivedRun && typeof detail.run.keepOpen === "boolean" && (
                    <button
                      type="button"
                      className="db-btn db-btn-ghost sm"
                      data-testid="detail-keep-open-toggle"
                      aria-pressed={detail.run.keepOpen}
                      disabled={savingKeepOpen !== null}
                      title={detail.run.keepOpen
                        ? "常驻期间仍可手动归档。取消后，自动挂起或归档将从现在重新计时。"
                        : "开启常驻会解除挂起，此后不再自动挂起或自动归档，仍可手动归档。"}
                      onClick={() => void handleToggleKeepOpen()}
                    >
                      {savingKeepOpen === detail.run.id ? "保存中…" : detail.run.keepOpen ? "✓ 已常驻" : "常驻"}
                    </button>
                  )}
                  <div className="db-seg">
                    <button type="button" className={detailTab === "files" ? "is-active" : ""}
                      data-task-detail-tab="files" onClick={() => openRunFile(docPath)}>
                      文件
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
                  <section className="db-run-reader" data-testid="run-file-reader">
                    <div className="db-reader-path">
                      <button className="db-btn sm db-task-rail-toggle" aria-expanded={drawer === "rail"}
                        onClick={() => setDrawer(drawer === "rail" ? null : "rail")}>目录与大纲</button>
                      <span title={detail.run.relativeDirectory + "/" + docPath}>{detail.run.relativeDirectory}/{docPath}</span>
                      {docObj?.kind === "pdf" && (
                        <button className="db-btn sm" type="button" onClick={openExternalFile}>外部打开 PDF</button>
                      )}
                      {docObj?.kind === "docx" && (
                        <button className="db-btn sm" type="button" onClick={openExternalFile}>外部打开 Word</button>
                      )}
                      <button type="button" className="db-btn db-btn-ghost sm"
                        onClick={()=>void copyObjectLink({type:"run",topicId:topic.id,runId:detail.run.id,path:docPath},onToast)}>复制链接</button>
                      {docPath !== "README.md" && (
                        <button className="db-btn db-btn-ghost sm" type="button" onClick={() => openRunFile("README.md")}>
                          返回 README.md
                        </button>
                      )}
                    </div>
                    {docLoading ? <div className="db-empty">正在读取文档…</div>
                    : docObj?.kind === "pdf" ? (
                      <PdfReader path={markdownPath} active={visible} key={docKey} className="db-run-pdf" title={docPath}
                        src={"dashbear-run-pdf://document/?" + new URLSearchParams({ run: detail.run.id, path: docObj.relativePath })} />
                    ) : docObj?.kind === "docx" ? (
                      <Suspense fallback={<div className="db-empty">正在载入 Word 文档…</div>}>
                        <TopicDocxViewer runId={detail.run.id} path={docObj.relativePath} title={docPath} token={revision} onOpenExternal={openExternalFile} />
                      </Suspense>
                    ) : (
                      <div data-document-path={markdownPath} className="db-reader-page">
                        <div key={docKey} ref={readerRef}
                          className="db-reader-main"
                          onScroll={e => remember(positions.current, docKey, e.currentTarget.scrollTop, 160)}>
                          {docObj?.kind === "markdown" && markdownText ? (
                            <MarkdownReader key={JSON.stringify([docKey, selectedVersion, refreshToken, revision])}
                              workspaceRoot={topic.workspaceRoot} path={markdownPath} prepared={prepared} loadImage={loadImage}
                              visible={visible && !!readerDir} onClick={handleDocClick} />
                          ) : docObj?.kind === "code" ? (
                            <TextReader text={docObj.content ?? ""} />
                          ) : docObj?.kind === "image" ? (
                            <ImageReader src={docObj.dataUrl || topicImageUrl(topic.id, markdownPath)} alt={docPath} style={{ maxWidth: "100%" }} />
                          ) : docObj?.kind === "directory-listing" ? (
                            docObj.entries.map((entry: RunTreeNode) => (
                              <button key={entry.relativePath} className="db-tree-row" type="button"
                                onClick={() => openRunFile(entry.relativePath)}>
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
                  <ReportRail key={topic.id} topicId={topic.id}>
                    <section>
                      <div className="db-doc-rail-header">
                        <FolderIcon size={15} />文件
                        <input className="db-tree-search" type="search" aria-label="筛选文件" value={treeQuery}
                          onChange={e => setTreeQuery(e.target.value)} placeholder="筛选文件…" />
                      </div>
                      <nav className="db-doc-rail-body" aria-label="任务目录" data-testid="run-files-tree" key={detail.run.id}>
                        <FileFolder key={treeQuery.trim() ? "search" : "root"} folder="" depth={0}
                          query={treeQuery.trim().toLowerCase()} current={docObj?.relativePath ?? docPath} onOpen={openRunFile}
                          runId={detail.run.id} directoryPath={detail.run.directoryPath}
                          token={JSON.stringify([refreshToken, selectedVersion, revision])} visible={visible && filesAvailable}
                          cache={fileCache.current} requests={requests.current} />
                      </nav>
                    </section>
                    <section>
                      <h3 className="db-doc-rail-header"><OutlineIcon size={15} />文档大纲</h3>
                      <nav className="db-doc-rail-body" aria-label="文档大纲" data-testid="run-doc-outline" key={docKey}>
                        {toc.length ? toc.map(h => (
                          <button key={h.id} type="button" className={`db-toc-link lvl-${h.level}`} title={h.text}
                            onClick={() => { setDrawer(null); readerRef.current?.querySelector("#" + h.id)?.scrollIntoView({ block: "start" }); }}>
                            {h.text}
                          </button>
                        )) : <div className="db-report-note">{docLoading ? "正在读取…" : docObj?.kind === "pdf"
                          ? "请在 PDF 阅读器中查看书签" : "当前文件暂无标题"}</div>}
                      </nav>
                    </section>
                  </ReportRail>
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
              {!loading && !runs.length ? <>
                <strong>当前没有匹配的课题任务</strong>
                <button className="db-btn" onClick={() => onAskBot("请帮我梳理研究目标并发起一项新任务。")}>在课题 Bot 中发起任务</button>
              </> : <strong>{loading ? "正在读取任务…" : "从任务列表选择一项查看详情"}</strong>}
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
