import { SideRailHandle } from "@dashbear/ui-tokens/side-rail";
import { isImeKey } from "../ime.js";
import { usePaneTarget, useReadingHeading } from "./sessions/PaneLocation.js";
import React, { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDownIcon, CloseIcon, ExternalLinkIcon, FileIcon, FolderIcon } from "../icons.js";
import { topicImageUrl, TopicMarkdown } from "./TopicMarkdown.js";
import { resolveDocumentPath, DocumentModes, ImageReader, PdfReader, TextReader } from "@dashbear/document-kit";
import type { TopicFilePreview, TopicRecord } from "../types.js";
import { basename, dirty, editorsFor, type EditorTab, type FileEditors, type SessionFiles, type Mode } from "./file-editors.js";
import { TopicFileTree } from "./TopicFileTree.js";
import "./topic-files.css";
import { HtmlReader } from "./interactive/InlinePreview.js";
import { htmlFile } from "./interactive/preview.js";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import { requestLink } from "../links.js";
import { copyObjectLink, revealAnchor } from "../document-link.js";
import { usePageEvents } from "./PageWorkspace.js";
import { readOnVisit } from "../task-requests.js";

const CodeEditor = lazy(() => import("./CodeEditor.js"));
const TopicDocxViewer = lazy(() => import("./TopicDocxViewer.js"));

class EditorChunkBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    const stale = /dynamically imported module|Loading chunk|ChunkLoadError/i.test(
      this.state.error.message || "",
    );
    return (
      <div className="db-editor-blank" role="alert">
        <strong>{stale ? "编辑器模块已更新，请重新加载窗口" : "编辑器加载失败"}</strong>
        <span>{stale ? "重新构建前端后，旧窗口无法继续拉取已替换的代码编辑器分片。" : this.state.error.message}</span>
        <button type="button" className="db-btn db-btn-primary" onClick={() => window.location.reload()}>
          重新加载
        </button>
      </div>
    );
  }
}

interface EmbeddedFilesOptions {
  editors: FileEditors;
  treeOpen: boolean;
  onToggleTree: () => void;
  anchor?: { seq: number; value: string };
  revealSeq?: number;
}

interface Props {
  side?: SessionFiles;
  sideTreeButton?: React.RefObject<HTMLButtonElement | null>;
  embedded?: EmbeddedFilesOptions;
  topic: TopicRecord;
  visible: boolean;
  refreshToken: number;
  path: string;
  onNavigate: (path: string, mode?: "push" | "replace") => void;
  onToast: (message: string, error?: boolean) => void;
}

export function TopicFilesView({ side, sideTreeButton, embedded, topic, visible, refreshToken, path, onNavigate, onToast }: Props) {
  const topicId = topic.id;
  const group = side ?? embedded?.editors ?? editorsFor(topicId);
  const root = useRef<HTMLDivElement>(null);
  useSyncExternalStore(group.subscribe, group.snapshot, group.snapshot);
  const [closeTarget, setCloseTarget] = useState<EditorTab>();
  const [showOpen, setShowOpen] = useState(true);
  const [revision, setRevision] = useState(0);
  const dragIndexRef = useRef<number | null>(null);
  const [dragOver, setDragOver] = useState<{ list: boolean; index: number } | null>(null);
  const tab = group.tabs.find(item => item.path === path);
  const page = usePageEvents();
  const reportPage = page?.report;
  const link = !side && !embedded && visible ? page?.link : undefined;
  useEffect(()=>{
    if (!link || path !== link.path || !tab || tab.loading) return;
    if (tab.error || tab.doc?.kind==="directory") {
      page?.onLocated?.(link.seq,undefined,tab.error || "目标是目录");
    } else if (tab.doc) {
      page?.onLocated?.(link.seq,path);
      if (link.anchor) revealAnchor(root.current,link.anchor,onToast);
    }
  }, [path,link,tab,tab?.loading,tab?.error,tab?.doc,page?.onLocated]);
  useEffect(() => {
    if (!embedded?.anchor || !visible || !tab || tab.loading || !tab.doc) return;
    revealAnchor(root.current, embedded.anchor.value, onToast);
  }, [embedded?.anchor?.seq, visible, tab?.path, tab?.loading, tab?.doc, onToast]);
  const edited = !!tab && dirty(tab);
  const heading = useReadingHeading(root, visible && embedded && !edited && !tab?.loading &&
    tab?.doc?.kind === "markdown" && tab.mode !== "edit" ? path : undefined, tab?.doc);
  const [pointer, setPointer] = useState<{ tab: EditorTab; label: string }>();
  const updatePointer = (label: string) => {
    if (tab) setPointer(old => old?.tab === tab && old.label === label ? old : { tab, label });
  };
  const locateCursor = () => {
    const state = tab?.editor;
    if (state && tab.mode === "edit") updatePointer("第 " + state.doc.lineAt(state.selection.main.head).number + " 行");
  };
  usePaneTarget(topicId, "files", visible && !!embedded, !path ? { title: "课题目录" } : {
    path, dirty: edited,
    anchor: !tab || tab.loading ? "定位中" : tab.error ? "不可用"
      : tab.doc?.kind === "pdf" ? (tab.pdfPage ? "第 " + tab.pdfPage + " 页" : "PDF")
      : htmlFile(path) && tab.doc?.kind === "code" && (tab.doc.truncated || tab.forced) ? "源码"
      : htmlFile(path) && tab.doc?.kind === "code" && tab.mode === "preview" ? "交互预览"
      : tab.mode === "edit" ? (pointer?.tab === tab ? pointer.label : "编辑") : heading || "预览",
  });
  const pendingFiles = group.tabs.filter(t => dirty(t) && t.path.startsWith("runs/")).map(t => t.path).join("\0");
  useEffect(() => {
    if (!pendingFiles) return;
    const protect = () => void window.dashbear.protectRunFiles(topicId, pendingFiles.split("\0")).catch(() => {});
    protect();
    const timer = setInterval(protect, 30_000);
    return () => clearInterval(timer);
  }, [topicId, pendingFiles]);
  useLayoutEffect(() => {
    if (!side && !embedded) reportPage?.(path ? {key:path,title:basename(path),path,revision:tab?.doc?.hash,dirty:edited} : null);
  }, [reportPage,side,embedded,path,edited,tab?.doc?.hash]);
  const tabs = useRef<HTMLDivElement>(null);
  const openList = useRef<HTMLDivElement>(null);
  const firstClick = useRef<HTMLButtonElement | null>(null);
  const navigate = useRef(onNavigate);
  navigate.current = onNavigate;
  const [pinnedTree, setPinnedTree] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [compact, setCompact] = useState(true);
  const localTreeButton = useRef<HTMLButtonElement>(null);
  const treeToggle = sideTreeButton ?? localTreeButton;
  const treePanel = useRef<HTMLElement>(null);
  const returnToButton = useRef(false);
  const treeId = React.useId();
  useLayoutEffect(() => {
    const node = root.current!;
    const measure = () => {
      if (node.clientWidth) setCompact(node.clientWidth < 660);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { setDrawerOpen(false); }, [compact, path, group]);
  const showTree = side ? side.tree : !path || (compact ? drawerOpen : embedded?.treeOpen ?? pinnedTree);
  const toggleTree = () => {
    if (side) {
      side.tree = !side.tree;
      side.changed();
    } else if (compact) setDrawerOpen(!showTree);
    else if (embedded) embedded.onToggleTree();
    else setPinnedTree(!showTree);
  };
  useLayoutEffect(() => {
    if (showTree && document.activeElement === treeToggle.current) treePanel.current?.focus({ preventScroll: true });
    if (!showTree && returnToButton.current) treeToggle.current?.focus({ preventScroll: true });
    returnToButton.current = false;
  }, [showTree, treeToggle]);
  const open = useCallback((target: string, pinned = false) => {
    if (compact) {
      if (side) side.tree = false;
      setDrawerOpen(false);
      returnToButton.current = !!treePanel.current?.contains(document.activeElement);
    }
    group.open(target, pinned);
    navigate.current(target);
  }, [group, side, compact, treeToggle]);

  useLayoutEffect(() => {
    if (!visible || !path) return;
    group.open(path);
    tabs.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [visible, path, group]);

  useLayoutEffect(() => {
    if (visible && showOpen) openList.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
  }, [visible, showOpen, tab]);

  // The first click can grow the list and move another tree row under the pointer.
  const keepDoubleClickTarget = (event: React.MouseEvent) => {
    const row = (event.target as Element).closest<HTMLButtonElement>("button[data-topic-file]");
    if (event.detail === 1) {
      firstClick.current = row && !row.hasAttribute("aria-expanded") ? row : null;
      return;
    }
    const first = firstClick.current;
    if (event.detail !== 2 || !first?.isConnected || row === first) return;
    event.stopPropagation();
    if (event.type === "click") {
      first.focus({ preventScroll: true });
      open(first.dataset.topicFile!, true);
    }
  };

  const lastCheck = useRef("");
  useEffect(() => {
    if (!visible || !tab) return;
    const version = JSON.stringify([topicId, refreshToken, revision]);
    const warm = lastCheck.current === version && !!tab.doc && !tab.error && !link;
    lastCheck.current = version;
    return readOnVisit(warm, () => void group.read(topicId, tab));
  }, [visible, topicId, tab, refreshToken, group, revision]);

  useEffect(() => {
    if (tab?.doc?.kind === "directory") {
      group.expanded.add(tab.path + "/");
      const next = group.close(tab);
      navigate.current(next ?? "", "replace");
      setRevision(n => n + 1);
    }
  }, [tab?.doc, group]);

  const close = (item: EditorTab, discard = false) => {
    if (item.saving) return;
    if (dirty(item) && !discard) { setCloseTarget(item); return; }
    const next = group.close(item);
    if (item.path === path && next !== undefined) onNavigate(next, "replace");
    setCloseTarget(undefined);
  };

  useEffect(() => {
    if (!visible || side) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest(".ld-editor")) return;
      if (embedded && event.target instanceof Element && !root.current?.contains(event.target)) return;
      if (!isImeKey(event) && closeTarget && event.key === "Escape") { setCloseTarget(undefined); return; }
      if (!tab || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key !== "s" && key !== "w") return;
      event.preventDefault();
      event.stopPropagation();
      if (closeTarget) return;
      if (key === "s") void group.save(topicId, tab);
      else close(tab);
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [visible, tab, closeTarget, topicId, side, embedded]);

  const reveal = (relativePath: string) => {
    void window.dashbear.revealTopicFile({ topicId, relativePath: relativePath || "." })
      .catch(error => onToast(String(error), true));
  };
  const follow = (e: React.MouseEvent) => {
    const href = clickedMarkdownHref(e);
    if (!href) return;
    if (href.startsWith("#")) {
      try { revealAnchor(root.current,decodeURIComponent(href.slice(1)),onToast); }
      catch { onToast("链接编码无效",true); }
      return;
    }
    if (!side || /^(?:https?|dashbear):/i.test(href)) {
      requestLink({topicId,href,workspaceRoot:topic.workspaceRoot,docPath:path});
      return;
    }
    const target = resolveDocumentPath(path, href, topic.workspaceRoot);
    if (!target) {
      onToast("文件不在当前课题内或路径无效", true);
      return;
    }
    open(target);
  };

  const tabButtons = (list: boolean) => group.tabs.map((item, index) => {
    const name = basename(item.path);
    const duplicate = group.tabs.some(other => other !== item && basename(other.path) === name);
    const isDragOver = dragOver?.list === list && dragOver.index === index;
    return <div key={item.path}
      className={`db-editor-tab ${item === tab ? "is-active" : ""} ${item.pinned ? "" : "is-preview"} ${isDragOver ? "is-drag-over" : ""}`}
      title={item.path} data-editor-path={item.path} data-dirty={dirty(item)}
      draggable
      onDragStart={e => {
        dragIndexRef.current = index;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", item.path);
      }}
      onDragOver={e => {
        if (dragIndexRef.current === null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        if (dragOver?.list !== list || dragOver.index !== index) setDragOver({ list, index });
      }}
      onDragLeave={() => {
        if (dragOver?.list === list && dragOver.index === index) setDragOver(null);
      }}
      onDrop={e => {
        e.preventDefault();
        const from = dragIndexRef.current;
        dragIndexRef.current = null;
        setDragOver(null);
        if (from !== null && from !== index) group.moveTab(from, index);
      }}
      onDragEnd={() => {
        dragIndexRef.current = null;
        setDragOver(null);
      }}>
      <button type="button" className="db-editor-label" onClick={() => open(item.path)}
        onDoubleClick={() => open(item.path, true)}>
        <FileIcon size={14} /><span>{name}</span>
        {(duplicate || list) && <small>{item.path.slice(0, -(name.length + 1))}</small>}
      </button>
      <button className="db-editor-close" type="button" aria-label={"关闭 " + name} disabled={item.saving}
        title={dirty(item) ? "未保存，关闭文件" : "关闭文件"} onClick={() => close(item)}>
        {dirty(item) ? <span>●</span> : <CloseIcon size={13} />}
      </button>
    </div>;
  });

  return <div ref={root} onKeyUpCapture={locateCursor} onPointerUpCapture={locateCursor} className={`db-files${compact && path ? " is-tree-overlay" : ""}`}
    data-testid={side ? "session-files" : embedded ? "embedded-files" : "view-files"}>
    <section className="db-files-workspace">
      {(group.tabs.length > 0 || !side) && (
        <div className="db-editor-tabs-bar">
          <div ref={tabs} className="db-editor-tabs" onWheel={e => {
            if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY;
          }}>{tabButtons(false)}</div>
          {!side && (
            <button
              type="button"
              className={`db-tree-fab ${showTree ? "is-active" : ""}`}
              ref={treeToggle} aria-controls={treeId} disabled={!path}
              data-testid={embedded ? "srp-tree-toggle" : "files-tree-toggle"}
              aria-label={showTree ? "收起文件目录" : "展开文件目录"}
              aria-expanded={showTree}
              title={showTree ? "收起文件目录" : "展开文件目录"}
              onClick={toggleTree}
            >
              <FolderIcon size={15} />
            </button>
          )}
        </div>
      )}
      {!tab ? <div className="db-editor-blank">
        <FileIcon size={42} /><strong>从右侧选择文件</strong>
        <span>单击临时打开，双击保留标签</span>
      </div> : <EditorPane onPosition={updatePointer} readOnly={!!side} workspaceRoot={topic.workspaceRoot} key={path} {...{ group, tab, topicId, visible, follow, reveal, onToast }} token={refreshToken + revision} />}
    </section>
    <aside id={treeId} ref={treePanel} hidden={!showTree} tabIndex={-1}
      aria-label="文件目录" className="db-files-list"
      onKeyDown={e => {
        if (e.key !== "Escape" || isImeKey(e) || !path) return;
        e.preventDefault();
        e.stopPropagation();
        returnToButton.current = true;
        toggleTree();
      }}
      onClickCapture={keepDoubleClickTarget} onDoubleClickCapture={keepDoubleClickTarget}>
      <div className="db-explorer-heading">
        <strong>资源管理器</strong>
        <button type="button" title="刷新文件" aria-label="刷新文件" onClick={() => setRevision(n => n + 1)}>↻</button>
        <button type="button" title="打开课题目录" aria-label="打开课题目录" onClick={() => reveal(".")}><FolderIcon /></button>
      </div>
      {!side && <button className="db-open-heading" type="button" aria-expanded={showOpen} onClick={() => setShowOpen(value => !value)}>
        {showOpen ? "⌄" : "›"}　打开的编辑器
      </button>}
      {!side && showOpen && <div ref={openList} className="db-open-editors">{tabButtons(true)}</div>}
      <TopicFileTree group={group} visible={visible && showTree} active={path} revealSeq={embedded?.revealSeq} topicId={topicId} token={refreshToken + revision}
        title={topic.title || basename(topic.workspaceRoot.replaceAll("\\", "/"))} open={open} />
      {(!side || path) && <SideRailHandle />}
    </aside>
    {closeTarget && <div className="db-modal-backdrop">
      <div className="db-modal" role="dialog" aria-modal="true" aria-label="保存更改">
        <h3>保存对「{basename(closeTarget.path)}」的更改？</h3>
        <p>不保存将丢失本次修改。</p>
        <div className="db-toolbar-group">
          <button type="button" className="db-btn db-btn-primary" disabled={closeTarget.saving} onClick={async () => {
            await group.save(topicId, closeTarget);
            if (!dirty(closeTarget)) close(closeTarget);
            else { open(closeTarget.path); setCloseTarget(undefined); }
          }}>保存</button>
          <button type="button" className="db-btn" disabled={closeTarget.saving} onClick={() => close(closeTarget, true)}>不保存</button>
          <button type="button" autoFocus className="db-btn" disabled={closeTarget.saving} onClick={() => setCloseTarget(undefined)}>取消</button>
        </div>
      </div>
    </div>}
  </div>;
}

function EditorPane({ onPosition, readOnly, workspaceRoot, tab, group, topicId, visible, token, follow, reveal, onToast }: {
  readOnly: boolean; workspaceRoot: string; tab: EditorTab; group: FileEditors; topicId: string; visible: boolean; token: number;
  onPosition: (label: string) => void;
  onToast: Props["onToast"]; follow: React.MouseEventHandler; reveal: (path: string) => void;
}) {
  const { doc, path, mode } = tab;
  const previewText = useDeferredValue(tab.text);
  const [failedImage, setFailedImage] = useState<TopicFilePreview>();
  const [opening, setOpening] = useState(false);
  const markdown = doc?.kind === "markdown";
  const html = doc?.kind === "code" && htmlFile(path) && !doc.truncated && !tab.forced;
  const editable = !readOnly && !!doc?.hash;
  const preview = useRef<HTMLDivElement>(null);
  const restoringPreviewRef = useRef(false);
  useLayoutEffect(() => {
    const reader = preview.current;
    if (!reader || !visible || !doc) return;
    const target = tab.previewTop ?? 0;
    if (target <= 0) {
      restoringPreviewRef.current = false;
      reader.scrollTop = 0;
      return;
    }
    restoringPreviewRef.current = true;
    reader.scrollTop = target;
    let settled = reader.scrollTop >= target - 1;
    let observer: ResizeObserver | null = null;
    let raf = 0;
    const finish = () => {
      restoringPreviewRef.current = false;
      observer?.disconnect();
      observer = null;
    };
    if (settled) {
      raf = window.requestAnimationFrame(() => {
        if (restoringPreviewRef.current) reader.scrollTop = target;
        restoringPreviewRef.current = false;
      });
    } else {
      const retry = () => {
        if (!restoringPreviewRef.current) return;
        reader.scrollTop = target;
        if (reader.scrollTop >= target - 1) finish();
      };
      observer = new ResizeObserver(retry);
      observer.observe(reader);
      if (reader.firstElementChild) observer.observe(reader.firstElementChild);
      raf = window.requestAnimationFrame(retry);
    }
    const stop = () => finish();
    reader.addEventListener("wheel", stop, { passive: true });
    reader.addEventListener("pointerdown", stop, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      finish();
      reader.removeEventListener("wheel", stop);
      reader.removeEventListener("pointerdown", stop);
    };
  }, [tab, mode, doc?.kind, doc?.hash, visible]);
  const handlePreviewScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (restoringPreviewRef.current || e.currentTarget.clientHeight === 0) return;
    tab.previewTop = e.currentTarget.scrollTop;
    group.persist(false);
  };
  const reload = () => {
    if (dirty(tab) && !window.confirm("重新加载将丢弃当前草稿，确定读取磁盘版本吗？")) return;
    void group.read(topicId, tab, { reload: true });
  };
  const openExternal = async () => {
    if (opening) return;
    setOpening(true);
    try {
      await window.dashbear.openTopicFile({ topicId, relativePath: path, action: "default" });
    } catch (error) {
      onToast(formatOpenFileError(error), true);
    } finally {
      setOpening(false);
    }
  };
  return <div data-document-path={path} className="db-files-pane" data-testid={readOnly ? "session-file-preview" : "topic-file-preview"}>
    <div className="db-reader-path">
      <span title={path}>{path.split("/").join("  ›  ")}</span>
      {markdown && editable && <DocumentModes mode={mode} change={value => { tab.mode = value; group.changed(); }} />}
      {html && <button type="button" className="db-btn sm" onClick={() => {
        tab.mode = mode === "preview" ? "edit" : "preview";
        group.changed();
      }}>{mode === "preview" ? "源码" : "交互预览"}</button>}
      <button type="button" className="db-btn db-btn-ghost sm" onClick={()=>void copyObjectLink({type:"file",topicId,path},onToast)}>复制链接</button>
      <button type="button" className="db-btn db-btn-ghost sm" onClick={() => reveal(path)}>在文件夹中显示</button>
      <button type="button" className="db-btn db-btn-ghost sm" data-file-open-external
        title="使用系统默认软件打开" disabled={opening} onClick={() => void openExternal()}>
        <ExternalLinkIcon size={13} />外部打开
      </button>
      <button type="button" className="db-btn sm" disabled={tab.saving || tab.loading} onClick={reload}>重新加载</button>
      {editable && (mode !== "preview" || dirty(tab)) && <button type="button" data-file-save className="db-btn db-btn-primary sm" title="保存 (Ctrl+S)"
        disabled={tab.loading || tab.saving || !dirty(tab)} onClick={() => void group.save(topicId, tab)}>
        {tab.saving ? "保存中…" : "保存"}
      </button>}
    </div>
    {tab.error && <div role="alert" className="db-file-error">{tab.error}</div>}
    {doc?.truncated && <div className="db-file-error">只读预览前 512 KB
      {doc.canExpand && <button type="button" className="db-btn sm" onClick={() => void group.read(topicId, tab, { full: true })}>{readOnly ? "完整加载" : "完整加载并编辑"}</button>}
    </div>}
    {!doc ? <div className="db-editor-blank">{!tab.error && "正在读取文件…"}</div>
      : doc.kind === "pdf" ? <PdfReader path={path} initialPage={tab.pdfPage ?? 1} initialScrollTop={tab.pdfScrollTop} initialZoom={tab.pdfZoom}
        onPageChange={page => { tab.pdfPage = page; onPosition("第 " + page + " 页"); group.persist(false); }}
        onScrollChange={scrollTop => { tab.pdfScrollTop = scrollTop; group.persist(false); }}
        onZoomChange={zoom => { tab.pdfZoom = zoom; group.persist(false); }}
        active={visible} title={basename(path)} className="db-run-pdf"
        src={"dashbear-run-pdf://document/?" + new URLSearchParams({ topic: topicId, path, v: String(token) })} />
      : doc.kind === "docx" ? <EditorChunkBoundary>
          <Suspense fallback={<div className="db-editor-blank">正在载入 Word 文档…</div>}>
            <TopicDocxViewer
              topicId={topicId}
              path={path}
              title={basename(path)}
              token={token}
              visible={visible}
              initialScrollTop={tab.docxScrollTop}
              initialZoom={tab.docxZoom}
              onScrollChange={scrollTop => { tab.docxScrollTop = scrollTop; group.persist(false); }}
              onZoomChange={zoom => { tab.docxZoom = zoom; group.persist(false); }}
              onOpenExternal={() => void openExternal()}
            />
          </Suspense>
        </EditorChunkBoundary>
      : doc.kind === "image" && failedImage !== doc ? <div className="db-reader-main" ref={preview} onScroll={handlePreviewScroll}>
          <ImageReader className="db-files-image" src={doc.dataUrl || topicImageUrl(topicId, path)} alt={basename(path)} onError={() => setFailedImage(doc)} />
        </div>
      : doc.kind === "binary" || doc.kind === "image" ? <ExternalFile topicId={topicId} path={path} reason={doc.reason}
          readText={() => void group.read(topicId, tab, { forceText: true })} />
      : html && mode === "preview" ? <HtmlReader topicId={topicId} html={tab.text} file />
      : <div className="db-edit-pair">
          {editable && (!markdown || mode === "edit") &&
            <EditorChunkBoundary>
              <Suspense fallback={<div className="db-editor-blank">正在加载编辑器…</div>}>
                <CodeEditor tab={tab} markdown={markdown} revision={doc.hash} visible={visible} onChange={text => group.edit(tab, text)} onScrollChange={() => group.persist(false)} />
              </Suspense>
            </EditorChunkBoundary>}
          {markdown && (mode === "preview" || !editable) &&
            <div className="db-reader-main" ref={preview} onScroll={handlePreviewScroll}>
              <TopicMarkdown workspaceRoot={workspaceRoot} key={token} path={path} topicId={topicId} text={previewText} visible={visible} follow={follow} />
            </div>}
          {!markdown && !editable && <div className="db-reader-main" ref={preview} onScroll={handlePreviewScroll}><TextReader text={tab.text} /></div>}
        </div>}
    <footer className="db-file-status">
      {doc && <>{dirty(tab) ? "未保存" : readOnly || tab.forced || doc.truncated ? "只读" : ""}
        <span>{doc.size?.toLocaleString()} 字节</span>
        {editable && <><span>UTF-8</span><span>{doc.eol}</span></>}
        <span>{basename(path).split(".").pop()?.toUpperCase()}</span></>}
    </footer>
  </div>;
}

function formatOpenFileError(error: unknown): string {
  return /No handler registered|is not a function/.test(String(error))
    ? "请从系统托盘退出管理台，再重新打开 DashBear 以启用此功能。"
    : String(error).replace(/^(?:Error:\s*|Error invoking remote method '[^']+':\s*)+/, "");
}

function ExternalFile({ topicId, path, reason, readText }: {
  topicId: string; path: string; reason?: string; readText: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const arrow = useRef<HTMLButtonElement>(null);
  async function open(action: "default" | "choose") {
    if (busy) return;
    setExpanded(false);
    setBusy(true);
    setError("");
    try {
      await window.dashbear.openTopicFile({ topicId, relativePath: path, action });
    } catch (e) {
      setError(formatOpenFileError(e));
    } finally { setBusy(false); }
  }
  return <div className="db-editor-blank db-file-warning" data-testid="external-file">
    <FileIcon size={42} />
    <strong title={path}>{basename(path)}</strong>
    <span>{reason || "无法在工作台预览此文件。你可以使用系统默认应用打开，或选择其他应用。"}</span>
    <div className="db-file-open" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setExpanded(false);
    }} onKeyDown={event => {
      if (!isImeKey(event) && event.key === "Escape") { setExpanded(false); arrow.current?.focus(); }
    }}>
      <button className="db-btn db-btn-primary" type="button" disabled={busy} title="使用系统默认应用打开"
        data-file-open="default" onClick={() => void open("default")}>{busy ? "正在打开…" : "打开"}</button>
      <button className="db-btn db-btn-primary" type="button" disabled={busy} ref={arrow} title="打开方式"
        aria-label="打开方式" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <ChevronDownIcon size={16} />
      </button>
      {expanded && <div className="db-file-open-options">
        <button type="button" onClick={() => void open("default")}>使用默认应用打开</button>
        <button type="button" data-file-open="choose" onClick={() => void open("choose")}>选择其他应用…</button>
      </div>}
    </div>
    <button type="button" className="db-btn db-btn-ghost sm" data-force-text onClick={readText}>以只读文本查看</button>
    {error && <span role="alert">{error}</span>}
  </div>;
}
