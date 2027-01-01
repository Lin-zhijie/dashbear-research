import { SideRailHandle } from "@dashbear/ui-tokens/side-rail";
import { isImeKey } from "../ime.js";
import { usePaneTarget, useReadingHeading } from "./sessions/PaneLocation.js";
import { HtmlReader } from "./interactive/InlinePreview.js";
import { htmlFile } from "./interactive/preview.js";
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import { requestLink } from "../links.js";
import { copyObjectLink, revealAnchor } from "../document-link.js";
import { TaskRequests, listKey, parseRunOrder, runTime, readOnVisit, remember } from "../task-requests.js";
import { followDirectory } from "./live-directory.js";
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
  onAskBot: (prompt: string) => void;
  focusRunId: string | null;
  directLink?: import("../resource-navigation.js").PageVisit["link"];
  onLocated?: (seq:number,key?:string,error?:string)=>void;
  navRequest?: { seq: number; sub?: TasksSubRoute } | null;
  onNavChange?: (sub: TasksSubRoute, mode: "push" | "replace") => void;
  refreshToken: number;
  onFocusConsumed: () => void;
  onToast: (message: string, isError?: boolean) => void;
}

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
  topicId: string;
  runFolder: string;
  cache: Map<string, RunFileItem[]>;
}

function FileFolder(props: FileFolderProps) {
  const { topicId, runFolder, runId, directoryPath, folder, depth, current, onOpen, visible, cache, token } = props;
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
    setItems(cache.get(key));
    setError("");
    const read = () => window.dashbear.listRunFiles({ runId, directoryPath, folder, recursive });
    const publish = (list: RunFileItem[]) => {
      remember(cache, key, list, 48);
      setItems(list);
      setError("");
    };
    const report = (reason: unknown) => setError(String(reason));
    // Searching is an explicit recursive snapshot. Never watch the entire Run.
    if (recursive || !runFolder) {
      let live = true;
      void read().then(list => { if (live) publish(list); }, error => { if (live) report(error); });
      return () => { live = false; };
    }
    const relativePath = folder ? runFolder + "/" + folder : runFolder;
    return followDirectory(window.dashbear, { topicId, relativePath }, read, publish, report).dispose;
  }, [visible, expanded, key, cache, topicId, runFolder, folder, directoryPath, runId, recursive]);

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
  onAskBot,
  focusRunId,
  navRequest,
  directLink,
  onLocated,
  onNavChange,
  refreshToken,
  onFocusConsumed,
  onToast,
}) => {
  const [rail, setRail] = useState<"contents" | "list">("contents");
  const [drawer, setDrawer] = useState<"open" | "closed" | null>(null);
  const [detailError,setDetailError] = useState("");
  const orderKey = "dashbear.taskOrder." + topic.id;
  const [order, setOrder] = useState(() => {
    try { return parseRunOrder(localStorage.getItem(orderKey)); } catch { return parseRunOrder(null); }
  });
  const chooseOrder = (value: string) => {
    setOrder(parseRunOrder(value));
    try { localStorage.setItem(orderKey, value); } catch { /* storage disabled */ }
  };
  const [stats, setStats] = useState<{total:number; recent:number; matches:number}>();
  const [changed, setChanged] = useState(false);
  const [listError, setListError] = useState("");
  const scrollList = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [runType, setRunType] = useState("");
  const [runs, setRuns] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [cursor, setCursor] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [tabLoading, setTabLoading] = useState(false);
  const [revision, setRevision] = useState(0);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  useEffect(() => {
    if (!visible || !selectedRunId) return;
    const renew = () => void window.dashbear.protectRunFiles(topic.id, [], [selectedRunId]).catch(() => {});
    renew();
    const timer = window.setInterval(renew, 30_000);
    return () => window.clearInterval(timer);
  }, [visible, topic.id, selectedRunId]);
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
  const link = visible ? directLink ?? page?.link : undefined;
  const located = onLocated ?? page?.onLocated;
  const positions = useRef(new Map<string, number>());
  const readerRef = useRef<HTMLDivElement>(null);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  // 缓存局限于当前驻留课题，写入后重新核对。
  const listCacheRef = useRef(new Map<string, {rows:any[]; cursor?:string; total:number}>());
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

  const key = listKey(order, runType, query, onlyFavorites);

  const readPage = (after?: string) => requests.current.read(
    JSON.stringify(["list", key, after]),
    () => window.dashbear.listRuns({
      topicId: topic.id, ...order, runType: runType || undefined, search: query || undefined,
      limit: 80, cursor: after, favorite: onlyFavorites || undefined,
    }),
  );

  // Keep the reader independent from the current page and list ordering.
  useLayoutEffect(() => {
    if (!visible) return;
    const seq = ++reqSeqRef.current;
    const cached = listCacheRef.current.get(key);
    setCursor(undefined);
    setLoadingMore(false);
    setLoading(!cached);
    setStats(undefined);
    setChanged(false);
    setListError("");
    setRuns(cached?.rows ?? []);

    const load = async () => {
      const res = await readPage();
      if (seq !== reqSeqRef.current) return;
      const list = (res.items ?? []).map((it: any) => it.run);
      setStats({...res.stats, matches: res.total});
      if (cached && (scrollList.current?.scrollTop || cached.rows.length > list.length)) {
        const moved = cached.total !== res.total || list.some((row:any,i:number) => row.id !== cached.rows[i]?.id);
        if (moved || cached.rows.length > list.length) {
          // 保留已翻页的位置和对应游标。刷新首屏不能截掉用户正在阅读的后续页。
          setChanged(moved);
          setCursor(cached.cursor);
          return;
        }
      }
      setCursor(res.nextCursor);
      remember(listCacheRef.current, key, {rows:list, cursor:res.nextCursor, total:res.total}, 20);
      setRuns(list);
    };
    void load().catch(error => {
      if (seq === reqSeqRef.current) setListError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (seq === reqSeqRef.current) setLoading(false);
    });
    return () => { ++reqSeqRef.current; };
  }, [topic.id, key, refreshToken, revision, visible]);
  useLayoutEffect(() => { if (scrollList.current) scrollList.current.scrollTop = 0; }, [key]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    const seq = reqSeqRef.current;
    setLoadingMore(true);
    try {
      const res = await readPage(cursor);
      if (seq !== reqSeqRef.current) return;
      const byId = new Map(runs.map(r => [r.id, r]));
      if (stats?.matches !== res.total || res.items.some((item:any) => byId.has(item.run.id))) setChanged(true);
      for (const item of res.items) byId.set(item.run.id, item.run);
      const list = [...byId.values()];
      remember(listCacheRef.current, key, {rows:list, cursor:res.nextCursor, total:res.total}, 20);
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
      setRail("contents");
      setDrawer(null);
      setDetailError("");
      setSelectedPatchId(null);
      setPatchContent("");
      setTreeQuery("");
    }
    if (!id) {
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
        setDetailError(error instanceof Error ? error.message : String(error));
        if (link?.key === id) located?.(link.seq,undefined,error instanceof Error ? error.message : String(error));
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
    if (drawer === "open") setDrawer(null);
    if (!selectedRunId) return;
    setSelection({ runId: selectedRunId, path });
    setDetailTab("files");
    onNavChange?.({ runId: selectedRunId, docPath: path, detailTab: "files" }, "push");
  };

  // Apply browser-like back/forward navigation requests from the shell
  useLayoutEffect(() => {
    if (!navRequest || navRequest.seq === lastNavSeqRef.current) return;
    lastNavSeqRef.current = navRequest.seq;
    const sub = navRequest.sub;
    if (!sub) { setSelectedRunId(null); return; }

    const tab = sub.detailTab ?? detailTab;
    setDetailTab(tab);
    const target = sub.runId === undefined ? selectedRunId : sub.runId;
    if (target && sub.docPath) setSelection({ runId: target, path: sub.docPath });
    if (sub.runId !== undefined && sub.runId !== selectedRunId) {
      setSelectedRunId(sub.runId);
    }
  }, [navRequest]);

  const markdownText = docObj?.kind === "markdown" ? (docObj.content ?? "") : "";
  const runFolder = String(detail?.run?.relativeDirectory ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  const markdownPath = [runFolder, docObj?.relativePath ?? docPath].filter(Boolean).join("/");
  const reportPage = page?.report;

  useEffect(()=>{
    if (!link || !readerDir || docLoading || link.key !== selectedRunId || link.path !== docPath) return;
    if (!docObj || docObj.kind === "missing") located?.(link.seq,undefined,"任务中找不到该文件");
    else {
      located?.(link.seq,selectedRunId);
      if (link.anchor) revealAnchor(readerRef.current,link.anchor,onToast);
    }
  },[link,readerDir,docLoading,selectedRunId,docPath,docObj,located]);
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
    listCacheRef.current.clear();
    if (selectedRunId) runCacheRef.current.delete(selectedRunId);
    patchTextCacheRef.current.clear();
    requests.current.clear();
    setRevision(value => value + 1);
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
      currentRun.current = null;
      onNavChange?.({runId:null}, "replace");
      setSelectedRunId(null);
      setDetail(null);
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
      // 收藏只影响筛选，不重置已读页、正文或滚动位置。
      if (onlyFavorites && !favorite) {
        setRuns(rows => rows.filter(row => row.id !== targetRunId));
        setStats(prev => prev && {...prev, matches: Math.max(0,prev.matches-1)});
      }
      listCacheRef.current.clear();
      if (stats) {
        const rows = runs.map(row => row.id === targetRunId ? {...row, favorite} : row)
          .filter(row => !onlyFavorites || row.favorite);
        remember(listCacheRef.current,key,{rows,cursor,total:stats.matches - (runs.length - rows.length)},20);
      }
      onToast(favorite ? "已收藏" : "已取消收藏");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };
  const handleReconcile = async () => {
    try {
      const res = await window.dashbear.reconcileRuns({ topicId: topic.id, dryRun: true });
      const counts = res?.counts ?? {};
      const labels = {unregisteredDirectories:"未登记目录", missingDirectories:"目录缺失",
        inaccessible:"无法访问", identityConflicts:"身份冲突", duplicateRunIds:"重复标识",
        metadataIssues:"元数据异常", nameIssues:"命名异常", indexIssues:"索引异常", readmeIssues:"报告异常",
        pendingCreations:"待核实创建"};
      const issues = Object.entries(labels).filter(([field]) => counts[field] > 0)
        .map(([field,label]) => label + " " + counts[field]);
      onToast(issues.length ? issues.join(" · ") + "。可用 dashbear run reconcile 查看详情。" : "检查完成，未发现问题");
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    }
  };

  const patches: any[] = useMemo(() => (Array.isArray(detail?.patches) ? detail.patches : []), [detail]);
  const patchCount = Array.isArray(detail?.patches) ? patches.length : listedPatchCount;
  const selectedPatch = useMemo(
    () => patches.find(p => p.id === selectedPatchId) ?? patches[0] ?? null,
    [patches, selectedPatchId],
  );

  const [readerPosition, setReaderPosition] = useState<{ key: string; anchor: string }>();
  const heading = useReadingHeading(readerRef,
    visible && detailTab === "files" && docObj?.kind === "markdown" ? docKey : undefined, docObj);
  const locateReader = (anchor: string) => setReaderPosition(old =>
    old?.key === docKey && old.anchor === anchor ? old : { key: docKey, anchor });
  usePaneTarget(topic.id, "tasks", visible, !selectedRunId ? { title: "任务列表" }
    : detail?.run?.id !== selectedRunId ? { title: "定位中" }
    : detailTab === "patches" ? { title: current?.title, key: selectedRunId,
      anchor: selectedPatch ? "补丁 " + selectedPatch.id : "补丁列表" }
    : docLoading || !docObj || docObj.kind === "missing"
      ? { title: current?.title, key: selectedRunId, anchor: docLoading ? "定位中" : "文件不可用" }
      : { title: current?.title, path: docObj.relativePath || docPath, key: selectedRunId,
          anchor: docObj.kind === "markdown" ? heading : readerPosition?.key === docKey ? readerPosition.anchor : undefined });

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

  const backToList = () => {
    setSelectedRunId(null);
    onNavChange?.({runId:null}, "push");
  };

  // The same mounted list moves between the top-level page and the right rail.
  const taskList = <div className="db-task-index" hidden={!!selectedRunId && rail !== "list"}>
      <div className="db-toolbar">
        <div className="db-toolbar-group">
          <span role="status" className="db-task-stats">{stats
            ? <>{query || onlyFavorites || runType ? `匹配 ${stats.matches} / 共 ${stats.total}` : `任务 ${stats.total}`}
                <span> · 近 7 天有活动 {stats.recent}</span></>
            : "任务"}</span>
          <div className="db-seg db-task-sort">{(["activity", "created"] as const).map(field =>
            <button key={field} type="button" aria-pressed={order.sortBy === field} className={order.sortBy === field ? "is-active" : ""}
              onClick={() => chooseOrder(field + ":" + (order.sortBy === field && order.direction === "desc" ? "asc" : "desc"))}>
              {field === "activity" ? "最近活动" : "创建时间"}{order.sortBy === field && (order.direction === "desc" ? " ↓" : " ↑")}
            </button>)}</div>
          <select className="db-select db-task-sort-menu" aria-label="任务排序" value={order.sortBy + ":" + order.direction}
            onChange={e => chooseOrder(e.target.value)}>
            <option value="activity:desc">最近活动 ↓</option><option value="activity:asc">最近活动 ↑</option>
            <option value="created:desc">创建时间 ↓</option><option value="created:asc">创建时间 ↑</option>
          </select>
          {changed && <button className="db-btn sm" onClick={invalidateAndReload}>列表有变化，刷新</button>}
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
          <button
            type="button"
            className={onlyFavorites ? "db-btn db-btn-primary" : "db-btn"}
            data-testid="favorites-filter-btn"
            onClick={() => setOnlyFavorites(v => !v)}
          >
            {onlyFavorites ? "只看收藏 ✓" : "只看收藏"}
          </button>
          <button type="button" className="db-btn" onClick={() => void handleReconcile()}>
            检查任务目录
          </button>
        </div>
      </div>
          <div className="db-list-scroll" ref={scrollList} data-testid="tasks-list">
            {listError && <div role="alert" className="db-report-note">{listError}
              <button type="button" className="db-btn sm" onClick={invalidateAndReload}>重试</button></div>}
            {listError && !runs.length ? null : loading && runs.length === 0 ? (
              <div className="db-empty"><span>正在读取任务列表...</span></div>
            ) : runs.length === 0 ? (
              <div className="db-empty">
                <strong>暂无任务</strong>
                <span>没有符合筛选条件的课题任务。</span>
                <button className="db-btn" onClick={() => onAskBot("请帮我梳理研究目标并发起一项新任务。")}>在课题 Bot 中发起任务</button>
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
                    setSelection(null);
                    setDrawer(null);
                    setSelectedRunId(run.id);
                    setDetailTab("files");
                    setRail("contents");
                    onNavChange?.({ runId: run.id, docPath: "README.md", detailTab:"files" }, "push");
                  }}
                >
                  <div className="db-list-row-title">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 7, minWidth: 0 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {run.title}
                      </span>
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
                    </span>
                    <time style={{flexShrink:0,fontSize:12,fontVariantNumeric:"tabular-nums",color:"var(--db-ink-muted)"}}
                      title={runTime(order.sortBy === "created" ? run.createdAt : run.lastActivityAt, true)}>
                      {runTime(order.sortBy === "created" ? run.createdAt : run.lastActivityAt)}
                    </time>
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
        </div>;

  return (
    <div className="db-page-fixed db-tasks" data-testid="view-tasks" data-drawer={drawer}
      onKeyDown={e => { if (e.key === "Escape" && !isImeKey(e)) setDrawer(null); }}>
      <div className="db-split">
        {selectedRunId && <>
          <button className="db-task-scrim" aria-label="收起导航" onClick={() => setDrawer(null)} />
        <div className="db-split-content" data-testid="task-detail-pane">
          <div className="db-toolbar db-task-breadcrumb">
            <button className="db-btn sm" onClick={backToList} data-testid="task-list-back">‹ 全部任务</button>
            <button className="db-btn sm db-task-rail-toggle" onClick={() => setDrawer("open")}>目录与大纲 · 任务列表</button>
          </div>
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
                        onNavChange?.({ runId: selectedRunId, docPath, detailTab: "patches" }, "push");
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
                  {detail.run.candidateStatus === "prepared" && (
                    <button type="button" className="db-btn" onClick={() => void handleReleaseWorkspace()}>
                      释放工作区
                    </button>
                  )}
                  <button type="button" className="db-btn db-btn-danger" onClick={() => void handleDeleteRun()}>
                    取消登记
                  </button>
                </div>
              </div>
              <div className="db-list-row-meta" style={{padding:"4px 16px",flexWrap:"wrap"}}>
                最近活动 {runTime(detail.run.lastActivityAt,true)} · 创建于 {runTime(detail.run.createdAt,true)}
              </div>
              {detailTab !== "patches" ? (
                <div className="db-reader-wrap">
                  <section className="db-run-reader" data-testid="run-file-reader">
                    <div className="db-reader-path">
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
                      <PdfReader onPageChange={page => locateReader("第 " + page + " 页")} path={markdownPath} active={visible} key={docKey} className="db-run-pdf" title={docPath}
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
                          ) : docObj?.kind === "code" && htmlFile(markdownPath) && !docObj.truncated &&
                              docObj.relativePath === docPath && detail.run.id === selectedRunId ? (
                            <HtmlReader key={markdownPath} topicId={topic.id} html={docObj.content ?? ""} />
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
                      <div className="db-split-content">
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

                      <div className="db-split-index db-rail-index">
                        <SideRailHandle />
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
                    </>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="db-empty" style={{ marginTop: 64 }}>
              <strong>{detailError || "正在读取任务…"}</strong>
            </div>
          )}
        </div>
        </>}
        <div className={selectedRunId ? "db-task-side" : "db-task-parent"}>
          {selectedRunId && <SideRailHandle />}
          {selectedRunId && <div className="db-task-tabs" role="tablist" aria-label="任务导航">
            <button role="tab" aria-selected={rail === "contents"} onClick={() => setRail("contents")}>目录与大纲</button>
            <button role="tab" aria-selected={rail === "list"} onClick={() => setRail("list")}>任务列表</button>
            <button aria-label="收起右栏" onClick={() => setDrawer("closed")}>×</button>
          </div>}
          {taskList}
          {selectedRunId && detail?.run?.id === selectedRunId &&
            <div className="db-task-contents" hidden={rail !== "contents"}>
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
                          token={JSON.stringify([refreshToken, selectedVersion, revision])} visible={visible && rail === "contents" && drawer !== "closed"}
                          cache={fileCache.current} topicId={topic.id} runFolder={runFolder} />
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
            </div>}
        </div>
      </div>
    </div>
  );
};
