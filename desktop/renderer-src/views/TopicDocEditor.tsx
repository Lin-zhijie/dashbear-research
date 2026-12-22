import React, { useMemo, useState } from "react";
import { requestLink } from "../links.js";
import { revealAnchor } from "../document-link.js";
import { clickedMarkdownHref, DocumentModes, MarkdownEditor, renderMarkdown } from "@dashbear/document-kit";
import { useTopicImages } from "./TopicMarkdown.js";

function parseManagedBlockMeta(raw: string): {
  cleanMarkdown: string;
  topicId?: string;
  plugins: string[];
  bytes: number;
} {
  const cleanMarkdown = raw
    .replace(/^<!--\s*DASHBEAR:AGENTS:BEGIN[^>]*-->\s*/m, "")
    .replace(/\s*<!--\s*DASHBEAR:AGENTS:END\s*-->\s*$/m, "")
    .trim();
  const topicMatch = cleanMarkdown.match(/topicId="([^"]+)"/);
  const pluginMatches = Array.from(cleanMarkdown.matchAll(/^###\s+(.+)$/gm))
    .map(m => m[1]?.trim() ?? "")
    .filter(Boolean);
  const bytes = new TextEncoder().encode(raw).length;
  return {
    cleanMarkdown,
    ...(topicMatch?.[1] ? { topicId: topicMatch[1] } : {}),
    plugins: pluginMatches,
    bytes,
  };
}

interface Props {
  onToast: (message: string, isError?: boolean) => void;
  workspaceRoot: string;
  topicId: string;
  visible: boolean;
  refreshToken: number;
  /** testid 前缀：topic-readme / topic-agents。 */
  testIdPrefix: string;
  /** 保存按钮与标题里显示的文件名。 */
  label: string;
  targetPath?: string;
  exists: boolean;
  content: string;
  dirty: boolean;
  loading: boolean;
  saving: boolean;
  /** 内核自动维护、只读的区块（仅 AGENTS.md 有）。 */
  managedBlock?: string;
  managedNote?: string;
  emptyHint: string;
  onChange: (value: string) => void;
  onReload: () => void;
  onSave: () => void;
}

/** 课题级 Markdown 文档的查看、编辑与保存（双栏 / 编辑 / 预览）。 */
export const TopicDocEditor: React.FC<Props> = ({
  topicId, workspaceRoot, onToast,
  visible,
  refreshToken,
  testIdPrefix,
  label,
  targetPath,
  exists,
  content,
  dirty,
  loading,
  saving,
  managedBlock,
  managedNote,
  emptyHint,
  onChange,
  onReload,
  onSave,
}) => {
  // 默认先给预览：打开文档即读到排版后的正文，需要改动再切到编辑或双栏。
  const [mode, setMode] = useState<"split" | "edit" | "preview">("preview");
  const [managedOpen, setManagedOpen] = useState(false);
  const [managedView, setManagedView] = useState<"rendered" | "raw">("rendered");
  const loadImage = useTopicImages(topicId, refreshToken);
  function follow(event: React.MouseEvent<HTMLDivElement>) {
    const href = clickedMarkdownHref(event);
    if (!href) return;
    if (href.startsWith("#")) {
      try { revealAnchor(event.currentTarget, decodeURIComponent(href.slice(1)), onToast); }
      catch { onToast("链接编码无效", true); }
      return;
    }
    requestLink({ topicId, href, docPath: label, workspaceRoot });
  }
  const managedMeta = useMemo(
    () => (managedBlock ? parseManagedBlockMeta(managedBlock) : null),
    [managedBlock],
  );
  const managedHtml = useMemo(
    () => (managedMeta ? renderMarkdown(managedMeta.cleanMarkdown) : ""),
    [managedMeta],
  );

  return (
    <div data-testid={`${testIdPrefix}-pane`}>
      <div className="db-toolbar-group" style={{ flexWrap: "wrap", marginBottom: 10 }}>
        <DocumentModes mode={mode} change={setMode} prefix={testIdPrefix} />
        <button
          type="button"
          className="db-btn"
          data-testid={`${testIdPrefix}-reload-btn`}
          disabled={loading}
          onClick={onReload}
        >
          {loading ? "加载中..." : "重新加载"}
        </button>
        <button
          type="button"
          className="db-btn db-btn-primary"
          data-testid={`${testIdPrefix}-save-btn`}
          disabled={saving}
          onClick={onSave}
        >
          {saving ? "保存中..." : `保存 ${label}`}
        </button>
        <span style={{ fontSize: 12, color: "var(--db-ink-muted)" }}>
          {dirty ? "未保存" : exists ? "已同步" : "尚未创建"}
        </span>
      </div>

      {targetPath ? (
        <div
          style={{
            marginBottom: 10,
            fontSize: 12,
            fontFamily: "var(--db-font-mono)",
            color: "var(--db-ink-muted)",
            wordBreak: "break-all",
          }}
        >
          {targetPath}
        </div>
      ) : null}

      {managedBlock && managedMeta ? (
        <div className="db-managed-card" data-testid={`${testIdPrefix}-managed-card`}>
          <div className="db-managed-head">
            <button
              type="button"
              className="db-managed-toggle"
              aria-expanded={managedOpen}
              onClick={() => setManagedOpen(prev => !prev)}
            >
              <span className={`db-managed-caret ${managedOpen ? "is-open" : ""}`} aria-hidden="true">▸</span>
              <span className="db-managed-title">内核自动注入区块</span>
              <span className="db-managed-pill is-muted">只读 · L1 入口</span>
              {managedMeta.topicId ? (
                <span className="db-managed-pill is-mono" title={managedMeta.topicId}>
                  {managedMeta.topicId.slice(0, 14)}…
                </span>
              ) : null}
              {managedMeta.plugins.map(name => (
                <span key={name} className="db-managed-pill is-plugin">
                  插件 · {name}
                </span>
              ))}
              <span className="db-managed-size">
                {managedMeta.bytes >= 1024
                  ? `${(managedMeta.bytes / 1024).toFixed(1)} KB`
                  : `${managedMeta.bytes} B`}
              </span>
            </button>
            {managedOpen ? (
              <div className="db-seg db-managed-seg" role="tablist">
                <button
                  type="button"
                  className={managedView === "rendered" ? "is-active" : ""}
                  onClick={() => setManagedView("rendered")}
                >
                  渲染视图
                </button>
                <button
                  type="button"
                  className={managedView === "raw" ? "is-active" : ""}
                  onClick={() => setManagedView("raw")}
                >
                  原始源码
                </button>
              </div>
            ) : null}
          </div>
          {managedOpen ? (
            <div className="db-managed-body">
              {managedNote ? <div className="db-managed-note">{managedNote}</div> : null}
              {managedView === "rendered" ? (
                <div
                  className="db-prose db-managed-prose"
                  onClick={follow}
                  data-testid={`${testIdPrefix}-managed-preview`}
                  dangerouslySetInnerHTML={{ __html: managedHtml }}
                />
              ) : (
                <pre
                  className="db-code-block db-managed-raw"
                  data-testid={`${testIdPrefix}-managed-preview`}
                >
                  {managedBlock}
                </pre>
              )}
            </div>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: "flex", height: mode === "split" ? 480 : 400 }}>
        <MarkdownEditor workspaceRoot={workspaceRoot} onClick={follow} mode={mode} path={label} text={content} prefix={testIdPrefix} active={visible}
          placeholder={emptyHint} previewClass="db-section-card" loadImage={loadImage} onChange={onChange}
          onSave={() => { if (dirty && !saving && !loading) onSave(); }} />
      </div>
    </div>
  );
};
