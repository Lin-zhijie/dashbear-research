import React, { useState } from "react";
import { useSplitScroll } from "../split-scroll.js";
import { TopicMarkdown } from "./TopicMarkdown.js";

interface Props {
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
  topicId,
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
  const preview = React.useRef<HTMLDivElement>(null);
  const setEditor = useSplitScroll(mode, preview);

  return (
    <div data-testid={`${testIdPrefix}-pane`}>
      <div className="db-toolbar-group" style={{ flexWrap: "wrap", marginBottom: 10 }}>
        <div className="db-seg">
          <button
            type="button"
            className={mode === "preview" ? "is-active" : ""}
            data-testid={`${testIdPrefix}-mode-preview`}
            onClick={() => setMode("preview")}
          >
            预览
          </button>
          <button
            type="button"
            className={mode === "edit" ? "is-active" : ""}
            data-testid={`${testIdPrefix}-mode-edit`}
            onClick={() => setMode("edit")}
          >
            编辑
          </button>
          <button
            type="button"
            className={mode === "split" ? "is-active" : ""}
            data-testid={`${testIdPrefix}-mode-split`}
            onClick={() => setMode("split")}
          >
            双栏
          </button>
        </div>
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

      <div
        style={{
          display: "grid",
          gridTemplateColumns: mode === "split" ? "repeat(2, minmax(0, 1fr))" : "1fr",
          height: mode === "split" ? 480 : undefined,
          gap: 14,
          minHeight: 360,
        }}
      >
        {mode !== "preview" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <textarea
              ref={setEditor}
              className="db-textarea"
              data-testid={`${testIdPrefix}-editor`}
              style={{ flex: 1, minHeight: 320, resize: mode === "split" ? "none" : undefined }}
              value={content}
              onChange={e => onChange(e.target.value)}
              placeholder={emptyHint}
            />
          </div>
        )}
        {mode !== "edit" && (
          <div ref={preview} data-testid={`${testIdPrefix}-preview`} className="db-section-card" style={{ marginBottom: 0, overflowY: "auto", maxHeight: 480 }}>
            {content.trim() ? (
              <TopicMarkdown key={topicId + ":" + label + ":" + refreshToken} topicId={topicId}
                path={label} text={content} visible={visible} />
            ) : (
              <div className="db-empty">
                <span>{emptyHint}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
