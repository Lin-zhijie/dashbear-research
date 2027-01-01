import React, { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useGuestHost } from "../../windows/guestGuard.js";
import { TextReader } from "@dashbear/document-kit";
import { CopyIcon, RefreshIcon } from "../../icons.js";
import { usePaneTarget } from "../sessions/PaneLocation.js";
import { dispatchSessionPane } from "../sessions/session-pane-bus.js";
import { checkHtml, initial, mountPreview, previewKey, type ChatPreview } from "./preview.js";
import "./preview.css";

interface Props {
  topicId: string;
  html: string;
  source?: ChatPreview;
  manual?: boolean | undefined;
  onReturn?: () => void;
  file?: boolean | undefined;
}

// Conversation history can contain many previews. Keep only nearby guests live.
function useNearby(ref: React.RefObject<HTMLElement | null>, expanded: boolean) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || expanded) return;
    let timer: number;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry?.isIntersecting) setNear(true);
      else timer = window.setTimeout(() => setNear(false), 15000);
    }, { rootMargin: "480px" });
    observer.observe(node);
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [ref, expanded]);
  // The right pane mounts expanded previews only for its visible tabs.
  return expanded || near;
}

function Preview({ html, topicId, source, manual, onReturn, file }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [code, showCode] = useState(!!manual);
  const [state, update] = useState(initial);
  const [notice, notify] = useState("");
  const [revision, retry] = useState(0);
  const expanded = !!onReturn;
  const near = useNearby(root, expanded);
  const inline = !!source && !expanded;
  const moved = inline && state.expanded;
  const key = source && previewKey(source);
  const error = useMemo(() => checkHtml(html, !!source), [html, !!source]);
  const showText = code || !!error;
  const owner = useGuestHost(root);
  const enabled = owner === "main" && !showText && near;
  useLayoutEffect(() => {
    if (!enabled || !host.current) return;
    update(initial);
    return mountPreview({ host: host.current, expanded, update }, topicId, html, key);
  }, [enabled, topicId, html, key, expanded, revision]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => notify(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  function enlarge() {
    if (!source) return;
    let accepted = false;
    dispatchSessionPane({ kind: "interactive", topicId, source, accepted: () => { accepted = true; } });
    if (!accepted) notify("请在原会话中放大预览");
  }

  function quote() {
    const sessionId = source?.sessionId || root.current?.closest<HTMLElement>("[data-pane-session]")?.dataset.paneSession;
    let accepted = false;
    if (sessionId) dispatchSessionPane({ kind: "quote-preview", topicId, sessionId,
      text: state.selection, accepted: () => { accepted = true; } });
    notify(accepted ? "已加入草稿" : "请在原会话输入框可用时重试");
  }

  const title = source?.title?.slice(0, 80) || (manual ? "HTML" : "交互预览");
  const status = error || notice;
  return <div ref={root} className={"db-html " + (inline ? "is-inline" : file ? "is-file" : expanded ? "is-expanded" : "is-reader")}>
    {(!file || state.selection || status) && <div className="db-html-tools">
      {!file && <span className="db-html-title" title={title}>{title}</span>}
      {status && <span role="status" className="db-html-hint">{status}</span>}
      {enabled && state.selection && !moved && <button type="button" onClick={quote} title={state.selection}>引用选择</button>}
      {showText && <button type="button" aria-label="复制 HTML 源码" title="复制 HTML 源码"
        onClick={() => void navigator.clipboard.writeText(html).then(() => notify("已复制"), () => notify("复制失败"))}><CopyIcon size={14} /></button>}
      {!error && !file && !moved && <button type="button" onClick={() => showCode(!code)}>{code ? "预览" : "源码"}</button>}
      {inline && owner === "main" && !error && !moved && <button type="button" onClick={enlarge} title="放大到右栏" aria-label="放大到右栏">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M6 2H2v4M10 2h4v4M2 10v4h4m8-4v4h-4" />
        </svg>
      </button>}
      {expanded && <button type="button" onClick={onReturn}>回到原消息</button>}
    </div>}
    {showText ? <TextReader text={html} /> : owner === "detached" ?
      <div className="db-html-status" role="status">请将此页及其上级窗口收回主窗后再使用交互预览。</div> : <>
      {moved && <div className="db-html-status">正在右栏中预览</div>}
      <div className="db-html-slot" hidden={moved || state.status === "failed"} ref={host}
        style={inline ? { height: state.height } : undefined} />
      {near && !moved && state.status === "loading" && <span className="db-html-hint">正在载入预览…</span>}
      {near && !moved && state.status === "failed" && <div role="alert" className="db-html-status">
        预览未能启动
        <button type="button" onClick={() => retry(n => n + 1)}><RefreshIcon size={13}/>重试</button>
      </div>}
    </>}
  </div>;
}

export const InlinePreview = memo(function InlinePreview({ manual, ...source }: ChatPreview & { manual?: boolean }) {
  return <Preview source={source} topicId={source.topicId} html={source.html} manual={manual} />;
});

export function ExpandedPreview({ source, onReturn }: { source: ChatPreview; onReturn: () => void }) {
  usePaneTarget(source.topicId, "interactive", true, { key: source.messageId + " · 组件 " + (source.index + 1) });
  return <Preview source={source} topicId={source.topicId} html={source.html} onReturn={onReturn} />;
}

export function HtmlReader({ topicId, html, file }: Pick<Props, "topicId" | "html" | "file">) {
  return <Preview topicId={topicId} html={html} file={file} />;
}
