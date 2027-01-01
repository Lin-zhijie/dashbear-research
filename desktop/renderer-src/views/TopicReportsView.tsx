import { SideRailHandle } from "@dashbear/ui-tokens/side-rail";
import { isImeKey } from "../ime.js";
import { usePaneTarget } from "./sessions/PaneLocation.js";
import { HtmlReader } from "./interactive/InlinePreview.js";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DocumentModes, MarkdownEditor, PdfReader, prepareMarkdown, TextReader, type DocumentMode } from "@dashbear/document-kit";
import { clickedMarkdownHref } from "@dashbear/document-kit/markdown";
import {
  ArrowLeftIcon,
  BotIcon,
  ExternalLinkIcon,
  FolderIcon,
  RefreshIcon,
  ReportIcon,
  SearchIcon,
} from "../icons.js";
import { requestLink } from "../links.js";
import { canSelectReport, isReportEditing, trackReportEditing } from "../report-editing.js";
import { copyObjectLink, revealAnchor } from "../document-link.js";
import { useTopicImages } from "./TopicMarkdown.js";
import type {
  TopicRecord,
  TopicReportAsset,
  TopicReportItem,
  TopicReportKind,
  TopicReportReference,
  TopicReportsPayload,
} from "../types.js";
import "./topic-reports.css";

type FilterKind = "all" | "markdown" | "pdf" | "bundle";

interface Props {
  topic: TopicRecord;
  visible: boolean;
  refreshToken: number;
  navRequest?: { seq: number; reportKey?: string; index?: TopicReportsPayload | undefined } | null;
  onNavChange?: (reportKey: string | undefined, mode?: "push" | "replace") => void;
  onOpenFile: (path: string) => void;
  onOpenRun?: (runId: string) => void;
  onAskBot: (prompt: string) => void;
  onToast: (message: string, isError?: boolean) => void;
}

const KIND_LABELS: Record<TopicReportKind, string> = {
  markdown: "MD",
  pdf: "PDF",
  html: "HTML",
  slides: "PPTX",
  doc: "DOC",
  text: "TXT",
  bundle: "套件",
};

const REF_KIND_LABELS: Record<TopicReportReference["kind"], string> = {
  run: "任务证据",
  plugin: "插件对象",
  file: "关联文档",
  external: "外部来源",
};

function formatWords(count: number): string {
  if (count >= 10000) return `${(count / 10000).toFixed(1)}w`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


function stripHeadingMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\s+#+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function referencedRunDirectory(href: string) {
  const match = /(?:^|\/)(runs\/(?:explore|change|daily|archive\/[^/#?]+)\/[^/#?]+)\/?$/i.exec(href);
  if (!match) return;
  const relativeDirectory = decodeURIComponent(match[1]);
  if (!relativeDirectory.split("/").some(part => !part || part.startsWith(".") || part.includes("\\"))) return relativeDirectory;
}

function draftPromptForNewReport(topicTitle: string): string {
  return `请帮我基于课题「${topicTitle}」近期关键 Run 与结论，起草一份正式的阶段重大报告并放入 reports/（命名按 YYYY-MM-DD-主题.md）。写之前请先读取 AI 指导中心的重大报告规范（gent_usage_major_report）。`;
}

const EMPTY_PAYLOAD: TopicReportsPayload = {
  exists: false,
  directory: "reports",
  items: [],
  summary: {
    total: 0,
    markdownCount: 0,
    pdfCount: 0,
    bundleCount: 0,
    totalWords: 0,
    totalAssets: 0,
    totalEvidenceLinks: 0,
    latestDate: null,
    months: [],
  },
};

export const TopicReportsView: React.FC<Props> = ({
  topic,
  visible,
  refreshToken,
  navRequest,
  onNavChange,
  onOpenFile,
  onOpenRun,
  onAskBot,
  onToast,
}) => {
  const [data, setData] = useState<TopicReportsPayload>(EMPTY_PAYLOAD);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [localRefresh, setLocalRefresh] = useState(0);
  const [filter, setFilter] = useState<FilterKind>("all");
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // Reader & inline Markdown editor state
  const [docLoading, setDocLoading] = useState(false);
  const [docText, setDocText] = useState("");
  const [htmlSource, setHtmlSource] = useState("");
  const [docDraft, setDocDraft] = useState("");
  const [docHash, setDocHash] = useState("");
  const [docMode, setDocMode] = useState<DocumentMode>("preview");
  const [docSaving, setDocSaving] = useState(false);
  const [docError, setDocError] = useState("");
  const [docTruncated, setDocTruncated] = useState(false);
  const [readProgress, setReadProgress] = useState(0);
  const [activeHeadingId, setActiveHeadingId] = useState("");
  const stageRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const reportLoadImage = useTopicImages(topic.id, refreshToken + localRefresh);
  const docDirty = Boolean(docHash && docDraft !== docText);
  useLayoutEffect(() => {
    if (docDirty || docSaving) return trackReportEditing(topic.id);
  }, [topic.id, docDirty, docSaving]);

  const loadSeqRef = useRef(0);
  const docSeqRef = useRef(0);

  const usedIndex = useRef<number | undefined>(undefined);
  const loadReports = useCallback(async (index?: TopicReportsPayload) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError("");
    try {
      const payload = await (index ?? window.dashbear.listTopicReports(topic.id));
      if (seq !== loadSeqRef.current || isReportEditing(topic.id)) return;
      setData(payload || EMPTY_PAYLOAD);
      setLoaded(true);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setLoaded(true);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [topic.id]);

  useEffect(() => {
    if (!visible) return;
    // 链接解析刚核对过同一份目录。手动刷新和再次显示仍从磁盘读取。
    const initial = navRequest && usedIndex.current !== navRequest.seq ? navRequest.index : undefined;
    usedIndex.current = navRequest?.seq;
    void loadReports(initial);
  }, [visible, refreshToken, localRefresh, loadReports, navRequest?.seq]);

  // Reset reader when switching topic
  useEffect(() => {
    setSelectedKey(null);
    setLoaded(false);
    setData(EMPTY_PAYLOAD);
    setDocText("");
    setDocDraft("");
    setDocHash("");
    setDocMode("preview");
    setDocError("");
    setReadProgress(0);
    setActiveHeadingId("");
  }, [topic.id]);

  // Links, history and the reader's own Back button share the discard decision.
  const selectReport = (key: string | null, fromHistory = false) => {
    if (!canSelectReport(selectedKey, key, docDirty, docSaving)) {
      if (fromHistory) onNavChange?.(selectedKey ?? undefined, "replace");
      return;
    }
    if (key !== selectedKey) {
      setDocHash("");
      setDocDraft("");
      setSelectedKey(key);
    }
    if (!fromHistory) onNavChange?.(key ?? undefined, "push");
  };

  useEffect(() => {
    if (!navRequest) return;
    selectReport(navRequest.reportKey ?? null, true);
  }, [navRequest?.seq, navRequest?.reportKey]);

  const selectedItem = useMemo(
    () => (selectedKey ? data.items.find((item) => item.key === selectedKey) ?? null : null),
    [data.items, selectedKey],
  );

  const reader = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const railToggle = useRef<HTMLButtonElement>(null);
  const railId = React.useId();
  const [compact, setCompact] = useState(true);
  const [pinned, setPinned] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const railOpen = compact ? drawerOpen : pinned;
  const setRailOpen = compact ? setDrawerOpen : setPinned;
  useLayoutEffect(() => {
    const node = reader.current;
    if (!node) return;
    const measure = () => {
      if (node.clientWidth) setCompact(node.clientWidth <= 820);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [selectedItem?.key]);
  useLayoutEffect(() => { setDrawerOpen(false); }, [compact, selectedItem?.key, docMode]);
  useLayoutEffect(() => {
    if (railOpen && document.activeElement === railToggle.current) rail.current?.focus({ preventScroll: true });
  }, [railOpen]);
  const closeRail = () => {
    setRailOpen(false);
    railToggle.current?.focus({ preventScroll: true });
  };

  // If the previously selected report vanished after refresh, fall back smoothly
  useEffect(() => {
    if (loaded && selectedKey && !loading && !data.items.some((i) => i.key === selectedKey)) {
      setSelectedKey(null);
      onNavChange?.(undefined, "replace");
    }
  }, [loaded, data.items, loading, selectedKey, onNavChange]);

  // A stale text response must never be executed as the next report.
  useEffect(() => {
    if (!visible || !selectedItem || isReportEditing(topic.id)) return;
    setReadProgress(0);
    setActiveHeadingId(selectedItem.outline[0]?.id || "");
    setDocMode("preview");
    if (stageRef.current) stageRef.current.scrollTop = 0;

    if (!selectedItem.primaryPath || !["markdown", "text", "html"].includes(selectedItem.kind)) {
      docSeqRef.current++;
      setDocLoading(false);
      setDocText("");
      setDocDraft("");
      setDocHash("");
      setDocError("");
      setDocTruncated(false);
      return;
    }

    const seq = ++docSeqRef.current;
    setHtmlSource("");
    setDocLoading(true);
    setDocError("");
    setDocTruncated(false);
    void window.dashbear
      .readTopicFile({ topicId: topic.id, relativePath: selectedItem.primaryPath, full: true })
      .then((res) => {
        if (seq !== docSeqRef.current) return;
        if (selectedItem.kind === "html") {
          if (res.kind !== "code" || res.truncated || typeof res.content !== "string")
            throw Error("请使用不超过 8 MiB 的 UTF-8 单文件 HTML 报告。");
          setHtmlSource(JSON.stringify([topic.id, selectedItem.primaryPath]));
        }
        const content = res?.content ?? "";
        setDocText(content);
        setDocDraft(content);
        setDocHash(res?.hash ?? "");
        setDocTruncated(Boolean(res?.truncated));
      })
      .catch((err) => {
        if (seq !== docSeqRef.current) return;
        setDocText("");
        setDocDraft("");
        setDocHash("");
        setDocError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (seq === docSeqRef.current) setDocLoading(false);
      });
  }, [visible, selectedItem?.key, selectedItem?.primaryPath, selectedItem?.kind, topic.id, refreshToken, localRefresh]);

  const preparedMarkdown = useMemo(() => {
    if (!selectedItem || selectedItem.kind !== "markdown" || !selectedItem.primaryPath || !docDraft) {
      return null;
    }
    return prepareMarkdown(docDraft, selectedItem.primaryPath, topic.workspaceRoot);
  }, [selectedItem, docDraft, topic.workspaceRoot]);

  const readerOutline = useMemo(() => {
    if (preparedMarkdown) {
      const subHeadings = preparedMarkdown.toc.filter((h) => h.level >= 2);
      const source = subHeadings.length > 0 ? subHeadings : preparedMarkdown.toc;
      return source.map((h) => ({
        id: h.id,
        level: h.level,
        text: stripHeadingMarkdown(h.text) || h.text,
      }));
    }
    return selectedItem?.outline ?? [];
  }, [preparedMarkdown, selectedItem]);
  const [reportPage, setReportPage] = useState<{ key: string; page: number }>();
  usePaneTarget(topic.id, "reports", visible, selectedItem ? {
    title: selectedItem.title, path: selectedItem.primaryPath ?? undefined, key: selectedItem.key, dirty: docDirty,
    anchor: docLoading ? "定位中" : docError ? "不可用" : selectedItem.kind === "pdf"
      ? reportPage?.key === selectedItem.key ? "第 " + reportPage.page + " 页" : "PDF"
      : docMode === "edit" ? "编辑" : docDirty ? "预览" : readerOutline.find(x => x.id === activeHeadingId)?.text,
  } : { title: selectedKey ? "定位中" : "报告列表" });

  useEffect(() => {
    if (!readerOutline.length) {
      setActiveHeadingId("");
      return;
    }
    setActiveHeadingId((prev) =>
      readerOutline.some((item) => item.id === prev) ? prev : readerOutline[0]!.id,
    );
  }, [readerOutline]);

  // Scroll progress + heading scroll-spy inside reader stage
  const handleStageScroll = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    setReadProgress(max > 8 ? Math.min(100, Math.max(0, (el.scrollTop / max) * 100)) : 0);

    const paper = paperRef.current;
    if (!paper || !readerOutline.length) return;
    const outlineIds = new Set(readerOutline.map((item) => item.id));
    const headings = Array.from(paper.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id]")).filter((h) =>
      outlineIds.has(h.id),
    );
    if (!headings.length) return;
    const stageTop = el.getBoundingClientRect().top + 96;
    let currentId = headings[0]!.id;
    for (const h of headings) {
      if (h.getBoundingClientRect().top <= stageTop) {
        currentId = h.id;
      } else {
        break;
      }
    }
    setActiveHeadingId(currentId);
  }, [readerOutline]);

  const handleSaveReport = useCallback(async () => {
    if (!selectedItem?.primaryPath || !docHash || docSaving || !docDirty) return;
    setDocSaving(true);
    try {
      const saved = await window.dashbear.saveTopicFile({
        topicId: topic.id,
        relativePath: selectedItem.primaryPath,
        expectedHash: docHash,
        content: docDraft,
      });
      setDocText(docDraft);
      setDocHash(saved.hash);
      onToast("报告已保存");
      void loadReports();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setDocSaving(false);
    }
  }, [selectedItem, docHash, docSaving, docDirty, topic.id, docDraft, onToast, loadReports]);

  const revealPath = useCallback(
    (relPath: string) => {
      void window.dashbear
        .revealTopicFile({ topicId: topic.id, relativePath: relPath || "." })
        .catch((err) => onToast(err instanceof Error ? err.message : String(err), true));
    },
    [topic.id, onToast],
  );

  const openSystemPath = useCallback(
    (relPath: string) => {
      void window.dashbear
        .openTopicFile({ topicId: topic.id, relativePath: relPath, action: "default" })
        .catch((err) => onToast(err instanceof Error ? err.message : String(err), true));
    },
    [topic.id, onToast],
  );

  const handleOpenReportsDir = useCallback(async () => {
    try {
      const dir = await window.dashbear.ensureReportsDir(topic.id);
      revealPath(dir);
      setLocalRefresh((n) => n + 1);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [topic.id, revealPath, onToast]);

  const handleCreateReportsDir = useCallback(async () => {
    try {
      await window.dashbear.ensureReportsDir(topic.id);
      onToast("已创建 reports/ 目录，可将重大报告归档至此");
      setLocalRefresh((n) => n + 1);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    }
  }, [topic.id, onToast]);

  const handleMarkdownClick = useCallback(
    (e: React.MouseEvent) => {
      const href = clickedMarkdownHref(e);
      if (!href) return;
      if (href.startsWith("#")) {
        try {
          revealAnchor(paperRef.current, decodeURIComponent(href.slice(1)), onToast);
        } catch {
          onToast("链接编码无效", true);
        }
        return;
      }
      requestLink({
        topicId: topic.id,
        href,
        workspaceRoot: topic.workspaceRoot,
        docPath: selectedItem?.primaryPath || data.directory,
      });
    },
    [topic.id, topic.workspaceRoot, selectedItem, data.directory, onToast],
  );

  const handleReferenceClick = useCallback(
    async (ref: TopicReportReference) => {
      if (ref.kind === "run" && onOpenRun) {
        try {
          const directory = referencedRunDirectory(ref.href);
          if (directory) {
            const file = await window.dashbear.readTopicFile({topicId:topic.id,relativePath:directory + "/run.json"});
            const marker = JSON.parse(file.content || "{}");
            if (!marker.id || marker.topicId !== topic.id) throw Error("任务标记与课题不符");
            const {run} = await window.dashbear.getRun(marker.id);
            if (run?.id !== marker.id || run.topicId !== topic.id || run.relativeDirectory !== directory) {
              throw Error("任务目录与当前登记不符");
            }
            onOpenRun(run.id);
            return;
          }
        } catch (error) {
          onToast(error instanceof Error ? error.message : String(error),true);
          return;
        }
      }
      requestLink({
        topicId: topic.id,
        href: ref.href,
        workspaceRoot: topic.workspaceRoot,
        docPath: selectedItem?.primaryPath || data.directory,
      });
    },
    [topic.id, topic.workspaceRoot, selectedItem, data.directory, onOpenRun, onToast],
  );

  const handleAssetClick = useCallback(
    (asset: TopicReportAsset) => {
      if (asset.category === "markdown" || asset.category === "pdf" || asset.category === "image" || asset.category === "data" || asset.category === "html") {
        onOpenFile(asset.relativePath);
      } else {
        openSystemPath(asset.relativePath);
      }
    },
    [onOpenFile, openSystemPath],
  );

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.items.filter((item) => {
      if (filter === "markdown" && item.kind !== "markdown") return false;
      if (filter === "pdf" && item.kind !== "pdf") return false;
      if (filter === "bundle" && !item.isBundle) return false;
      if (!q) return true;
      const hay = [
        item.title,
        item.excerpt,
        item.fileName,
        item.date,
        ...item.outline.map((o) => o.text),
        ...item.references.map((r) => r.label),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [data.items, filter, query]);

  const maxMonthCount = useMemo(
    () => Math.max(1, ...data.summary.months.map((m) => m.count)),
    [data.summary.months],
  );

  const totalReadingMin = useMemo(
    () => data.items.reduce((acc, item) => acc + (item.readingMinutes || 0), 0),
    [data.items],
  );

  // ==================== Reader View ====================
  if (selectedItem) {
    const isPdf = selectedItem.kind === "pdf" && Boolean(selectedItem.primaryPath);
    const isReadableText =
      (selectedItem.kind === "markdown" || selectedItem.kind === "text") && Boolean(selectedItem.primaryPath);
    const canEditReport =
      selectedItem.kind === "markdown" && Boolean(selectedItem.primaryPath) && Boolean(docHash) && !docTruncated && !docError;
    const hasOutline = isReadableText && docMode === "preview" && readerOutline.length > 0;
    const hasRail = !isPdf && (hasOutline || selectedItem.references.length > 0 || selectedItem.assets.length > 0);

    const groupedRefs = (["run", "plugin", "file", "external"] as const)
      .map((kind) => ({
        kind,
        items: selectedItem.references.filter((r) => r.kind === kind),
      }))
      .filter((g) => g.items.length > 0);

    return (
      <div className="db-reports" data-testid="view-reports-reader">
        <div className="db-rpt-reader" ref={reader}>
          <header className="db-rpt-reader-bar">
            <div className="db-rpt-reader-left">
              <button
                type="button"
                className="db-btn db-btn-ghost"
                data-testid="reports-back"
                onClick={() => selectReport(null)}
              >
                <ArrowLeftIcon size={14} />
                全部报告
              </button>
              <div className="db-rpt-reader-crumb">
                <span className="db-rpt-kind" data-kind={selectedItem.kind}>
                  {KIND_LABELS[selectedItem.kind]}
                </span>
                <strong title={selectedItem.title}>{selectedItem.title}</strong>
                {selectedItem.date && <span className="db-rpt-reader-stats">{selectedItem.date}</span>}
                {selectedItem.wordCount > 0 && (
                  <span className="db-rpt-reader-stats">
                    · {formatWords(selectedItem.wordCount)} 字 · ≈{selectedItem.readingMinutes} 分钟
                  </span>
                )}
              </div>
            </div>
            <div className="db-rpt-reader-actions">
              {canEditReport && (
                <>
                  <DocumentModes mode={docMode} change={setDocMode} prefix="report" disabled={docLoading} />
                  {(docMode === "edit" || docDirty) && (
                    <button
                      type="button"
                      className="db-btn db-btn-primary"
                      data-testid="report-save-btn"
                      title="保存 (Ctrl+S)"
                      disabled={docSaving || !docDirty}
                      onClick={() => void handleSaveReport()}
                    >
                      {docSaving ? "保存中…" : "保存"}
                    </button>
                  )}
                </>
              )}
              <button type="button" className="db-btn db-btn-ghost"
                onClick={() => void copyObjectLink({ type: "report", topicId: topic.id, path: selectedItem.key }, onToast)}>
                复制报告链接
              </button>
              {selectedItem.primaryPath && !isReadableText && (
                <button
                  type="button"
                  className="db-btn db-btn-primary"
                  onClick={() => openSystemPath(selectedItem.primaryPath!)}
                >
                  <ExternalLinkIcon size={14} />
                  系统打开
                </button>
              )}
              <button
                type="button"
                className="db-btn db-btn-ghost"
                title="在资源管理器中显示"
                onClick={() => revealPath(selectedItem.primaryPath || selectedItem.containerPath)}
              >
                <FolderIcon size={14} />
              </button>
              {hasRail && (
                <button type="button" ref={railToggle} className="db-btn db-btn-ghost"
                  aria-expanded={railOpen} aria-controls={railId}
                  title={railOpen ? "收起报告导航" : "展开报告导航"}
                  onClick={() => setRailOpen(!railOpen)}>
                  {hasOutline ? "目录" : "相关资料"}
                </button>
              )}
            </div>
            {isReadableText && (
              <div className="db-rpt-progress-track" aria-hidden="true">
                <div className="db-rpt-progress-fill" style={{ width: `${readProgress}%` }} />
              </div>
            )}
          </header>

          <div className={`db-rpt-reader-body${compact ? " is-compact" : ""}`}>
            {selectedItem.kind === "html" && selectedItem.primaryPath ? (
              docError ? <div role="alert" className="db-empty">{docError}</div>
              : !visible || docLoading || htmlSource !== JSON.stringify([topic.id, selectedItem.primaryPath])
                ? <div className="db-empty">正在加载报告…</div>
                : <HtmlReader key={htmlSource} topicId={topic.id} html={docText} />
            ) : isPdf ? (
              <div className="db-rpt-pdf-wrap">
                <PdfReader
                  path={selectedItem.primaryPath!}
                  onPageChange={page => setReportPage(old => old?.page === page && old.key === selectedItem.key ? old : { key: selectedItem.key, page })}
                  active={visible}
                  title={selectedItem.title}
                  className="db-run-pdf"
                  src={
                    "dashbear-run-pdf://document/?" +
                    new URLSearchParams({
                      topic: topic.id,
                      path: selectedItem.primaryPath!,
                      v: String(refreshToken + localRefresh),
                    })
                  }
                />
              </div>
            ) : (
              <main className="db-rpt-stage" ref={stageRef} onScroll={handleStageScroll}>
                {isReadableText ? (
                  <article className="db-rpt-paper" ref={paperRef}>
                    <div className="db-rpt-paper-head">
                      <div className="db-rpt-paper-eyebrow">
                        <span className="db-rpt-kind" data-kind={selectedItem.kind}>
                          {KIND_LABELS[selectedItem.kind]}
                        </span>
                        {selectedItem.isBundle && <span className="db-rpt-bundle-tag">含交付套件</span>}
                        {selectedItem.date && <span className="db-rpt-date">{selectedItem.date}</span>}
                        <span className="db-rpt-path">{selectedItem.primaryPath}</span>
                      </div>
                      <h1>{selectedItem.title}</h1>
                      {selectedItem.excerpt && <p className="db-rpt-paper-lead">{selectedItem.excerpt}</p>}
                      <div className="db-rpt-paper-facts">
                        {selectedItem.wordCount > 0 && (
                          <span className="db-rpt-chip">{selectedItem.wordCount.toLocaleString()} 字</span>
                        )}
                        <span className="db-rpt-chip">预计阅读 {selectedItem.readingMinutes} 分钟</span>
                        {selectedItem.stats.images > 0 && (
                          <span className="db-rpt-chip">{selectedItem.stats.images} 张插图</span>
                        )}
                        {selectedItem.stats.tables > 0 && (
                          <span className="db-rpt-chip">{selectedItem.stats.tables} 个表格</span>
                        )}
                        {selectedItem.stats.runs > 0 && (
                          <span className="db-rpt-chip">{selectedItem.stats.runs} 项任务引用</span>
                        )}
                        {selectedItem.assets.length > 0 && (
                          <span className="db-rpt-chip">{selectedItem.assets.length} 个附属件</span>
                        )}
                      </div>
                    </div>

                    {docError ? (
                      <div className="db-rpt-error" role="alert">
                        无法读取报告正文：{docError}
                      </div>
                    ) : docLoading ? (
                      <div className="db-rpt-reader-stats">正在加载报告正文…</div>
                    ) : (
                      <>
                        {docTruncated && (
                          <div className="db-rpt-error" style={{ marginBottom: 16 }}>
                            文档体积较大，当前为节选预览，可在文件台打开查看全部内容。
                          </div>
                        )}
                        {selectedItem.kind === "markdown" ? (
                          <MarkdownEditor
                            path={selectedItem.primaryPath!}
                            workspaceRoot={topic.workspaceRoot}
                            mode={canEditReport ? docMode : "preview"}
                            text={docDraft}
                            prepared={docMode === "preview" ? preparedMarkdown ?? undefined : undefined}
                            loadImage={reportLoadImage}
                            active={visible}
                            prefix="report"
                            className="db-rpt-md-editor"
                            textareaClass="db-textarea db-rpt-editor-textarea"
                            onChange={setDocDraft}
                            onSave={() => void handleSaveReport()}
                            onClick={handleMarkdownClick}
                            placeholder="在这里编写报告正文…（Ctrl+S 保存）"
                          />
                        ) : (
                          <TextReader text={docText} />
                        )}
                      </>
                    )}
                  </article>
                ) : (
                  <div className="db-rpt-non-md">
                    <span className="db-rpt-kind" data-kind={selectedItem.kind}>
                      {KIND_LABELS[selectedItem.kind]}
                    </span>
                    <h2>{selectedItem.title}</h2>
                    <p>
                      这是一份 {KIND_LABELS[selectedItem.kind]} 格式的重大交付报告
                      {selectedItem.size > 0 ? `（${formatBytes(selectedItem.size)}）` : ""}。
                      点击下方按钮使用系统默认程序演示或查看完整排版。
                    </p>
                    <div className="db-rpt-card-actions">
                      {selectedItem.primaryPath && (
                        <button
                          type="button"
                          className="db-btn db-btn-primary"
                          onClick={() => openSystemPath(selectedItem.primaryPath!)}
                        >
                          <ExternalLinkIcon size={14} />
                          系统打开
                        </button>
                      )}
                      <button
                        type="button"
                        className="db-btn"
                        onClick={() => revealPath(selectedItem.primaryPath || selectedItem.containerPath)}
                      >
                        <FolderIcon size={14} />
                        在资源管理器显示
                      </button>
                    </div>
                  </div>
                )}
              </main>
            )}

            {hasRail && (
              <aside className="db-rpt-rail-right" aria-label="报告导航" id={railId}
                ref={rail} tabIndex={-1} hidden={!railOpen}
                onKeyDown={e => {
                  if (e.key !== "Escape" || isImeKey(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  closeRail();
                }}>
                <SideRailHandle />
                <div className="db-rpt-rail-scroll">
                  {hasOutline && <section>
                    <h3 className="db-rpt-rail-title">章节导读</h3>
                    <nav className="db-rpt-toc" aria-label="章节导读">
                      {readerOutline.map((item, idx) => {
                        const active = activeHeadingId === item.id;
                        return (
                          <button
                            key={`${item.id}-${idx}`}
                            type="button"
                            aria-current={active ? "location" : undefined}
                            className={`db-rpt-toc-item ${item.level >= 3 ? "is-h3" : ""} ${active ? "is-active" : ""}`}
                            onClick={() => {
                              if (revealAnchor(paperRef.current, item.id || item.text, onToast)) {
                                setActiveHeadingId(item.id);
                                if (compact) closeRail();
                              }
                            }}
                          >
                            {item.text}
                          </button>
                        );
                      })}
                    </nav>
                  </section>}
                  {selectedItem.assets.length > 0 && (
                    <section className="db-rpt-ref-group">
                      <h3 className="db-rpt-rail-title">交付套件 ({selectedItem.assets.length})</h3>
                      {selectedItem.assets.map((asset) => (
                        <button
                          key={asset.relativePath}
                          type="button"
                          className="db-rpt-ref-item"
                          onClick={() => handleAssetClick(asset)}
                          title={asset.relativePath}
                        >
                          <span className="db-rpt-ref-kind">{asset.category}</span>
                          <span className="db-rpt-ref-label">{asset.name}</span>
                          <span className="db-rpt-ref-size">{formatBytes(asset.size)}</span>
                        </button>
                      ))}
                    </section>
                  )}

                  {groupedRefs.map((group) => (
                    <section className="db-rpt-ref-group" key={group.kind}>
                      <h3 className="db-rpt-rail-title">
                        {REF_KIND_LABELS[group.kind]} ({group.items.length})
                      </h3>
                      {group.items.map((ref) => (
                        <button
                          key={`${ref.kind}:${ref.href}`}
                          type="button"
                          className="db-rpt-ref-item"
                          onClick={() => handleReferenceClick(ref)}
                          title={ref.href}
                        >
                          <span className="db-rpt-ref-label">{ref.label}</span>
                          <span className="db-rpt-ref-size">{ref.href}</span>
                        </button>
                      ))}
                    </section>
                  ))}
                </div>
              </aside>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ==================== Showcase View ====================
  return (
    <div className="db-reports" data-testid="view-reports">
      <div className="db-rpt-scroll">
        <div className="db-rpt-container">
          <header className="db-page-header">
            <div>
              <h1>重大报告</h1>
              <p className="db-page-subtitle">汇集课题里程碑、阶段汇报与关键决策。</p>
            </div>
            <div className="db-toolbar-group">
                <button
                  type="button"
                  className="db-btn db-btn-primary"
                  data-testid="reports-ask-bot"
                  onClick={() => onAskBot(draftPromptForNewReport(topic.title))}
                >
                  <BotIcon size={14} />
                  让课题 Bot 撰写
                </button>
                <button type="button" className="db-btn" onClick={() => void handleOpenReportsDir()}>
                  <FolderIcon size={14} />
                  打开目录
                </button>
                <button
                  type="button"
                  className="db-btn db-btn-ghost"
                  title="刷新报告列表"
                  onClick={() => setLocalRefresh((n) => n + 1)}
                >
                  <RefreshIcon size={14} />
                </button>
            </div>
          </header>
          {data.summary.total > 0 && (
            <div className="db-rpt-summary">
              <strong>{data.summary.total} 份报告</strong>
              {data.summary.totalWords > 0 && <span>{formatWords(data.summary.totalWords)} 字</span>}
              {totalReadingMin > 0 && <span>约 {totalReadingMin} 分钟读完</span>}
              {data.summary.totalEvidenceLinks > 0 && <span>{data.summary.totalEvidenceLinks} 条证据链接</span>}
              {data.summary.totalAssets > 0 && <span>{data.summary.totalAssets} 项附件</span>}
              {data.summary.latestDate && <span>最新 {data.summary.latestDate}</span>}
              {data.summary.total >= 3 && data.summary.months.length > 1 && (
                <div className="db-rpt-bars" role="img" aria-label={"每月报告数 " + data.summary.months.map(m => m.month + " " + m.count + " 份").join("，")}>
                  {data.summary.months.map(m => (
                    <span key={m.month} title={m.month + " · " + m.count + " 份"}
                      style={{ height: Math.max(2, 24 * m.count / maxMonthCount) }} />
                  ))}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="db-rpt-error" role="alert">
              读取 reports/ 失败：{error}
            </div>
          )}

          {data.items.length > 0 && (
            <div className="db-rpt-toolbar">
              <div className="db-seg" role="tablist" aria-label="报告筛选">
                {(
                  [
                    { id: "all", label: "全部", count: data.summary.total },
                    { id: "markdown", label: "Markdown", count: data.summary.markdownCount },
                    { id: "pdf", label: "PDF", count: data.summary.pdfCount },
                    { id: "bundle", label: "含交付物", count: data.summary.bundleCount },
                  ] as Array<{ id: FilterKind; label: string; count: number }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === tab.id}
                    className={`${filter === tab.id ? "is-active" : ""}`}
                    onClick={() => setFilter(tab.id)}
                  >
                    {tab.label}
                    <span className="db-rpt-pill-count">{tab.count}</span>
                  </button>
                ))}
              </div>
              <div className="db-rpt-search-wrap">
                <SearchIcon size={14} />
                <input
                  type="search"
                  className="db-rpt-search"
                  placeholder="搜索标题、摘要、章节或引用…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
            </div>
          )}

          {!loading && data.items.length === 0 ? (
            <section className="db-rpt-empty" data-testid="reports-empty">
              <div className="db-rpt-empty-icon">
                <ReportIcon size={24} />
              </div>
              <h2>这里还没有重大报告</h2>
              <p>
                阶段汇报、复盘与重大决策文档放入 <code>reports/</code> 后会在这里显示。实验过程可留在各自的任务中。
              </p>
              <div className="db-rpt-conventions">
                <div className="db-rpt-conv-card">轻量报告：reports/YYYY-MM-DD-主题.md</div>
                <div className="db-rpt-conv-card">重型套件：reports/YYYY-MM-DD-主题/README.md + assets/</div>
              </div>
              <div className="db-rpt-empty-actions">
                <button
                  type="button"
                  className="db-btn db-btn-primary"
                  onClick={() => onAskBot(draftPromptForNewReport(topic.title))}
                >
                  <BotIcon size={14} />
                  让课题 Bot 起草首份报告
                </button>
                {!data.exists && (
                  <button type="button" className="db-btn" onClick={() => void handleCreateReportsDir()}>
                    <FolderIcon size={14} />
                    创建 reports/ 目录
                  </button>
                )}
              </div>
            </section>
          ) : filteredItems.length === 0 && data.items.length > 0 ? (
            <section className="db-rpt-empty">
              <h2>没有匹配的报告</h2>
              <p>换个关键词，或切换回「全部」视图查看。</p>
            </section>
          ) : (
            <div className="db-rpt-timeline" data-testid="reports-timeline">
              {filteredItems.map((item, idx) => {
                const isLatest = filter === "all" && !query.trim() && idx === 0;
                return (
                  <article
                    key={item.key}
                    className={`db-rpt-entry ${isLatest ? "is-latest" : ""}`}
                    data-report-key={item.key}
                  >
                    <div className="db-rpt-node" aria-hidden="true" />
                    <div
                      className="db-rpt-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => selectReport(item.key)}
                      onKeyDown={(e) => {
                        if (isImeKey(e) || e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectReport(item.key);
                        }
                      }}
                    >
                      <div className="db-rpt-card-meta">
                        <span className="db-rpt-date">{item.date || "未标日期"}</span>
                        {isLatest && <span className="db-rpt-latest-badge">最新</span>}
                        <span className="db-rpt-kind" data-kind={item.kind}>
                          {KIND_LABELS[item.kind]}
                        </span>
                        {item.isBundle && (
                          <span className="db-rpt-bundle-tag">套件 · {item.assets.length} 件</span>
                        )}
                      </div>

                      <h3 className="db-rpt-card-title">{item.title}</h3>
                      {item.excerpt && <p className="db-rpt-card-excerpt">{item.excerpt}</p>}

                      <div className="db-rpt-chips">
                        {item.wordCount > 0 && (
                          <span className="db-rpt-chip">{formatWords(item.wordCount)} 字</span>
                        )}
                        {item.readingMinutes > 0 && (
                          <span className="db-rpt-chip">≈ {item.readingMinutes} 分钟</span>
                        )}
                        {item.stats.images + item.imageAssetCount > 0 && (
                          <span className="db-rpt-chip">
                            {item.stats.images + item.imageAssetCount} 图
                          </span>
                        )}
                        {item.stats.tables > 0 && (
                          <span className="db-rpt-chip">{item.stats.tables} 表</span>
                        )}
                        {item.stats.runs > 0 && (
                          <span className="db-rpt-chip">{item.stats.runs} 项任务引用</span>
                        )}
                        {item.stats.plugins > 0 && (
                          <span className="db-rpt-chip">{item.stats.plugins} 插件引用</span>
                        )}
                        {item.size > 0 && <span className="db-rpt-chip">{formatBytes(item.size)}</span>}
                      </div>

                      {item.outline.length > 0 && (
                        <div className="db-rpt-outline-preview">
                          {item.outline
                            .filter((o) => o.level === 2)
                            .slice(0, 4)
                            .map((o, i) => (
                              <span key={`${o.id}-${i}`} className="db-rpt-outline-chip">
                                § {o.text}
                              </span>
                            ))}
                        </div>
                      )}

                      {item.assets.length > 0 && (
                        <div
                          className="db-rpt-deliverables"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {item.assets.slice(0, 5).map((asset) => (
                            <button
                              key={asset.relativePath}
                              type="button"
                              className="db-rpt-asset-pill"
                              title={asset.relativePath}
                              onClick={() => handleAssetClick(asset)}
                            >
                              <span>{asset.name}</span>
                            </button>
                          ))}
                          {item.assets.length > 5 && (
                            <span className="db-rpt-chip">+{item.assets.length - 5}</span>
                          )}
                        </div>
                      )}

                      <div
                        className="db-rpt-card-foot"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="db-rpt-card-actions">
                          <button
                            type="button"
                            className="db-btn db-btn-primary"
                            onClick={() => selectReport(item.key)}
                          >
                            阅读报告
                          </button>
                          <button
                            type="button"
                            className="db-btn db-btn-ghost"
                            onClick={() => revealPath(item.primaryPath || item.containerPath)}
                          >
                            显示位置
                          </button>
                        </div>
                        <span className="db-rpt-path" title={item.primaryPath || item.containerPath}>
                          {item.primaryPath || item.containerPath}
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
