import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DocxEditor } from "@docx-editor.dev/react";
import "@docx-editor.dev/react/styles.css";
import type { Editor } from "@docx-editor.dev/core/contracts/editor";
import zhCN from "@docx-editor.dev/i18n/zh-CN";
import "./topic-docx.css";

const EMPTY_FONTS = [] as const;

type Props = ({ topicId: string; runId?: never } | { topicId?: never; runId: string }) & {
  path: string;
  title: string;
  token?: number | string;
  visible?: boolean;
  initialScrollTop?: number;
  initialZoom?: number;
  onScrollChange?: (scrollTop: number) => void;
  onZoomChange?: (zoom: number) => void;
  onOpenExternal?: () => void;
};

function readColorMode(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function findDocxScroller(host: HTMLElement | null): HTMLElement | null {
  if (!host) return null;
  const candidates = Array.from(host.querySelectorAll<HTMLElement>("*"));
  let best: HTMLElement | null = null;
  let bestRange = 0;
  for (const el of candidates) {
    const range = el.scrollHeight - el.clientHeight;
    if (range <= 16) continue;
    const oy = window.getComputedStyle(el).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    if (range > bestRange) {
      bestRange = range;
      best = el;
    }
  }
  return best;
}

export default function TopicDocxViewer({
  topicId,
  runId,
  path,
  title,
  token,
  visible = true,
  initialScrollTop,
  initialZoom,
  onScrollChange,
  onZoomChange,
  onOpenExternal,
}: Props) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [colorMode, setColorMode] = useState<"light" | "dark">(readColorMode);
  const [zoomPct, setZoomPct] = useState(() => (initialZoom ? Math.round(initialZoom * 100) : 100));
  const [readySeq, setReadySeq] = useState(0);
  const hostRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Editor | null>(null);
  const lastScrollTopRef = useRef(typeof initialScrollTop === "number" && initialScrollTop > 0 ? initialScrollTop : 0);
  const scrollCbRef = useRef(onScrollChange);
  scrollCbRef.current = onScrollChange;
  const zoomCbRef = useRef(onZoomChange);
  zoomCbRef.current = onZoomChange;

  useEffect(() => {
    const observer = new MutationObserver(() => setColorMode(readColorMode()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    setBytes(null);
    editorRef.current = null;
    const req = topicId ? { topicId, relativePath: path } : { runId: runId!, relativePath: path };
    void window.dashbear
      .readTopicDocx(req)
      .then((raw) => {
        if (!alive) return;
        const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
        setBytes(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        const msg = /No handler registered|is not a function/.test(String(err))
          ? "请从系统托盘退出管理台，再重新打开 DashBear 以启用 Word 预览。"
          : String(err).replace(/^(?:Error:\s*|Error invoking remote method '[^']+':\s*)+/, "");
        setError(msg || "无法读取此 Word 文档");
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [topicId, runId, path, token, reloadKey]);

  const applyZoom = useCallback((nextScale: number | "auto") => {
    const editor = editorRef.current;
    if (!editor) return;
    if (nextScale === "auto") {
      editor.setZoomMode("auto");
      window.setTimeout(() => {
        if (editorRef.current) {
          const z = editorRef.current.getZoom() || 1;
          setZoomPct(Math.round(z * 100));
          zoomCbRef.current?.(z);
        }
      }, 30);
      return;
    }
    const clamped = Math.min(2.5, Math.max(0.5, Math.round(nextScale * 100) / 100));
    editor.setZoom(clamped);
    setZoomPct(Math.round(clamped * 100));
    zoomCbRef.current?.(clamped);
  }, []);

  // 记录并恢复 Word 画布滚动位置（支持切标签与切模块恢复）
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !readySeq || !visible) return;
    let restoring = lastScrollTopRef.current > 0;
    let scroller: HTMLElement | null = null;
    let stopTimer = 0;

    const tryRestore = () => {
      if (!restoring) return;
      scroller = scroller && scroller.isConnected ? scroller : findDocxScroller(host);
      if (!scroller) return;
      scroller.scrollTop = lastScrollTopRef.current;
      if (scroller.scrollTop >= lastScrollTopRef.current - 2) {
        restoring = false;
      }
    };

    const onScrollCapture = (e: Event) => {
      if (restoring) return;
      const target = e.target;
      if (!(target instanceof HTMLElement) || target.clientHeight === 0) return;
      if (target.scrollHeight - target.clientHeight <= 16) return;
      lastScrollTopRef.current = target.scrollTop;
      scrollCbRef.current?.(target.scrollTop);
    };
    const cancelRestore = () => { restoring = false; };

    host.addEventListener("scroll", onScrollCapture, true);
    host.addEventListener("wheel", cancelRestore, { passive: true, capture: true });
    host.addEventListener("pointerdown", cancelRestore, { passive: true, capture: true });

    let observer: ResizeObserver | null = null;
    if (restoring) {
      tryRestore();
      observer = new ResizeObserver(tryRestore);
      observer.observe(host);
      stopTimer = window.setTimeout(() => {
        tryRestore();
        restoring = false;
        observer?.disconnect();
      }, 800);
    }

    return () => {
      restoring = false;
      if (stopTimer) window.clearTimeout(stopTimer);
      observer?.disconnect();
      host.removeEventListener("scroll", onScrollCapture, true);
      host.removeEventListener("wheel", cancelRestore, true);
      host.removeEventListener("pointerdown", cancelRestore, true);
    };
  }, [readySeq, visible]);

  useLayoutEffect(() => {
    if (!visible || lastScrollTopRef.current <= 0) return;
    const scroller = findDocxScroller(hostRef.current);
    if (scroller && Math.abs(scroller.scrollTop - lastScrollTopRef.current) > 2) {
      scroller.scrollTop = lastScrollTopRef.current;
    }
  }, [visible]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const editor = editorRef.current;
      if (!editor) return;
      const cur = editor.getZoom() || 1;
      const step = Math.abs(e.deltaY) >= 40 ? (e.deltaY < 0 ? 0.1 : -0.1) : -e.deltaY * 0.004;
      applyZoom(cur + step);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        applyZoom((editorRef.current?.getZoom() || 1) + 0.1);
      } else if (e.key === "-") {
        e.preventDefault();
        applyZoom((editorRef.current?.getZoom() || 1) - 0.1);
      } else if (e.key === "0") {
        e.preventDefault();
        applyZoom("auto");
      }
    };
    host.addEventListener("wheel", onWheel, { passive: false, capture: true });
    host.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      host.removeEventListener("wheel", onWheel, { capture: true });
      host.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [applyZoom, bytes]);

  if (loading) {
    return <div className="db-editor-blank">正在载入 Word 文档…</div>;
  }

  if (error || !bytes) {
    return (
      <div className="db-editor-blank" role="alert">
        <strong>Word 文档预览失败</strong>
        <span>{error || "无法解析此 .docx 文件"}</span>
        <div className="db-docx-fallback-actions">
          <button type="button" className="db-btn" onClick={() => setReloadKey((n) => n + 1)}>
            重试
          </button>
          {onOpenExternal && (
            <button type="button" className="db-btn db-btn-primary" onClick={onOpenExternal}>
              外部打开
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="db-docx-wrap" data-testid="topic-docx-viewer" data-document-path={path}>
      <div className="db-docx-host" ref={hostRef} tabIndex={-1}>
        <DocxEditor
          key={`${topicId ?? runId}:${path}:${token ?? 0}:${reloadKey}`}
          document={bytes}
          title={title}
          fonts={EMPTY_FONTS}
          localFonts="detect"
          locale="zh-CN"
          i18n={zhCN}
          mode="view"
          menu={false}
          rulers={false}
          navigation={true}
          fontNotice={false}
          colorMode={colorMode}
          onReady={(editor) => {
            editorRef.current = editor;
            if (typeof initialZoom === "number" && Number.isFinite(initialZoom) && initialZoom >= 0.5 && initialZoom <= 2.5) {
              editor.setZoom(initialZoom);
              setZoomPct(Math.round(initialZoom * 100));
            } else {
              setZoomPct(Math.round((editor.getZoom() || 1) * 100));
            }
            setReadySeq((n) => n + 1);
          }}
        />
      </div>
      <div className="db-docx-zoom" data-no-annotation="" aria-label="Word 页面缩放">
        <button
          type="button"
          title="缩小 (Ctrl + -)"
          onClick={() => applyZoom((editorRef.current?.getZoom() || 1) - 0.1)}
        >
          −
        </button>
        <button
          type="button"
          className="db-docx-zoom-pct"
          title="点击恢复自适应页宽 (Ctrl + 0)"
          onClick={() => applyZoom("auto")}
        >
          {zoomPct}%
        </button>
        <button
          type="button"
          title="放大 (Ctrl + +)"
          onClick={() => applyZoom((editorRef.current?.getZoom() || 1) + 0.1)}
        >
          +
        </button>
      </div>
    </div>
  );
}
