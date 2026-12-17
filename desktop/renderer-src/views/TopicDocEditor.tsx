import React, { useState } from "react";
import { DocumentModes, MarkdownEditor, resolveDocumentPath } from "@dashbear/document-kit";
import { useTopicImages } from "./TopicMarkdown.js";

interface Props {
  onOpenFile: (path: string) => void;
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
  topicId, workspaceRoot, onOpenFile,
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
  const loadImage = useTopicImages(topicId, refreshToken);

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

      {managedBlock ? (
        <details className="db-section-card" open={false}>
          <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>
            内核自动维护区块（只读 · 第一层入口 + 已启用插件列表）
          </summary>
          {managedNote ? (
            <p style={{ fontSize: 12, color: "var(--db-ink-muted)", margin: "8px 0" }}>{managedNote}</p>
          ) : null}
          <pre
            className="db-code-block"
            data-testid={`${testIdPrefix}-managed-preview`}
            style={{ maxHeight: 260 }}
          >
            {managedBlock}
          </pre>
        </details>
      ) : null}

      <div style={{ display: "flex", height: mode === "split" ? 480 : 400 }}>
        <MarkdownEditor workspaceRoot={workspaceRoot} onClick={event => {
          const anchor = (event.target as HTMLElement).closest("a");
          if (!anchor) return;
          event.preventDefault();
          const external = anchor.dataset.externalHref;
          if (external) return void window.dashbear.openExternalUrl(external);
          const file = resolveDocumentPath(label, anchor.dataset.relHref ?? "", workspaceRoot);
          if (file) onOpenFile(file);
        }} mode={mode} path={label} text={content} prefix={testIdPrefix} active={visible}
          placeholder={emptyHint} previewClass="db-section-card" loadImage={loadImage} onChange={onChange}
          onSave={() => { if (dirty && !saving && !loading) onSave(); }} />
      </div>
    </div>
  );
};
