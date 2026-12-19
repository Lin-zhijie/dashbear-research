import React, { useEffect, useState } from "react";
import type { PluginGuidanceEntryFull, PluginGuidanceSnapshot } from "@dashbear/plugin-sdk";
import { renderMarkdown, TextEditor } from "@dashbear/document-kit";
import type { PluginGuidanceSavePayload } from "../../types.js";
import { BuiltinDiffView } from "./BuiltinDiffView.js";
import { TagInput } from "./TagInput.js";
import {
  extractPluginEntryExtended,
  extractPluginSnapshotExtended,
  formatBytes,
} from "./model.js";

type PluginPaneMode = "read" | "edit" | "split" | "diff";

export interface PluginNewDraft {
  categoryId: string;
  title: string;
  summary: string;
  content: string;
  triggers: string[];
  taskTypes: string[];
}

interface PluginEntryWorkspaceProps {
  snapshot: PluginGuidanceSnapshot;
  selectedItem: string; // "__bootstrap__" | entry.id | "__new__"
  newDraft?: PluginNewDraft | null;
  onCancelNewDraft?: () => void;
  onSavePluginEntry: (pluginId: string, payload: PluginGuidanceSavePayload) => Promise<void>;
  onResetPluginEntry: (pluginId: string, payload: { entryId?: string; isBootstrapPhilosophy?: boolean }) => Promise<void>;
  onToast: (message: string, isError?: boolean) => void;
}

export const PluginEntryWorkspace: React.FC<PluginEntryWorkspaceProps> = ({
  snapshot,
  selectedItem,
  newDraft,
  onCancelNewDraft,
  onSavePluginEntry,
  onResetPluginEntry,
  onToast,
}) => {
  const isBootstrap = selectedItem === "__bootstrap__";
  const isNew = selectedItem === "__new__" && Boolean(newDraft);
  const entry: PluginGuidanceEntryFull | null = !isBootstrap && !isNew
    ? snapshot.entries.find(e => e.id === selectedItem) ?? null
    : null;

  const entryExt = entry ? extractPluginEntryExtended(entry) : null;
  const snapExt = extractPluginSnapshotExtended(snapshot);

  const [paneMode, setPaneMode] = useState<PluginPaneMode>(isNew ? "edit" : "read");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [content, setContent] = useState("");
  const [triggers, setTriggers] = useState<string[]>([]);
  const [taskTypes, setTaskTypes] = useState<string[]>([]);
  const [categoryId, setCategoryId] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [unsupportedNote, setUnsupportedNote] = useState("");

  const contentDeferred = React.useDeferredValue(content);

  useEffect(() => {
    setUnsupportedNote("");
    if (isNew && newDraft) {
      setTitle(newDraft.title);
      setSummary(newDraft.summary);
      setContent(newDraft.content);
      setTriggers([...newDraft.triggers]);
      setTaskTypes([...newDraft.taskTypes]);
      setCategoryId(newDraft.categoryId);
      setDirty(true);
      setPaneMode("edit");
      return;
    }
    if (isBootstrap) {
      setTitle(`${snapshot.pluginTitle} · 独立 Bootstrap 哲学`);
      setSummary(`通过 ${snapshot.bootstrapTool} 加载的插件领域总纲`);
      setContent(snapshot.philosophy || "");
      setTriggers([]);
      setTaskTypes([]);
      setCategoryId("");
      setDirty(false);
      setPaneMode("read");
      return;
    }
    if (entry) {
      setTitle(entry.title);
      setSummary(entry.summary || "");
      setContent(entry.content || "");
      setTriggers([...(entry.triggers ?? [])]);
      setTaskTypes([...(entry.taskTypes ?? [])]);
      setCategoryId(entry.categoryId || "");
      setDirty(false);
      setPaneMode("read");
    }
  }, [snapshot.pluginId, selectedItem, entry?.id, entry?.content, snapshot.philosophy, isNew, newDraft]);

  const handleSave = async () => {
    if (saving) return;
    if (!isBootstrap && !title.trim()) {
      onToast("请填写插件指导条目标题", true);
      return;
    }
    setSaving(true);
    setUnsupportedNote("");
    try {
      await onSavePluginEntry(snapshot.pluginId, {
        ...(isBootstrap
          ? { isBootstrapPhilosophy: true, title: `${snapshot.pluginTitle} Bootstrap` }
          : isNew
            ? {
                categoryId: categoryId || snapshot.categories[0]?.id,
                title: title.trim(),
                summary: summary.trim() || `${title.trim()}（插件自定义指导）`,
                triggers,
                taskTypes,
                status: "active",
              }
            : {
                entryId: entry?.id,
                categoryId: entry?.categoryId,
                title: title.trim(),
                summary: summary.trim(),
                triggers,
                taskTypes,
                status: entryExt?.status ?? "active",
              }),
        content,
      });
      setDirty(false);
      if (isNew) {
        onCancelNewDraft?.();
      }
      setPaneMode("read");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/unknown|unsupported|不支持|未实现|not found/i.test(msg)) {
        setUnsupportedNote(`当前插件「${snapshot.pluginTitle}」暂未实现在线覆写接口（guidance.saveEntry），已保持只读浏览。`);
      } else {
        onToast(msg || "保存插件指导失败", true);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (resetting) return;
    setResetting(true);
    setUnsupportedNote("");
    try {
      await onResetPluginEntry(snapshot.pluginId, {
        ...(isBootstrap ? { isBootstrapPhilosophy: true } : { entryId: entry?.id }),
      });
      setDirty(false);
      setPaneMode("read");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/unknown|unsupported|不支持|未实现|not found/i.test(msg)) {
        setUnsupportedNote(`当前插件「${snapshot.pluginTitle}」暂未实现恢复默认接口（guidance.resetEntry）。`);
      } else {
        onToast(msg || "恢复插件默认指导失败", true);
      }
    } finally {
      setResetting(false);
    }
  };

  if (!isBootstrap && !isNew && !entry) {
    return (
      <div className="db-empty">
        <strong>请选择左侧插件指导条目</strong>
        <span>你可以阅读或直接覆写该插件的领域指导与 Playbook。</span>
      </div>
    );
  }

  const isOverridden = isBootstrap ? snapExt.overriddenPhilosophy : Boolean(entryExt?.overridden);
  const builtinContent = isBootstrap ? snapExt.builtinPhilosophy : entryExt?.builtinContent;
  const canDiff = Boolean(isOverridden && builtinContent);
  const isEditing = paneMode === "edit" || paneMode === "split";

  const bootstrapFullView = isBootstrap
    ? (() => {
        const instr = Array.isArray(snapshot.instructions)
          ? snapshot.instructions.map(line => `- ${line}`).join("\n")
          : "";
        return `${content}${instr ? `\n\n---\n\n## 插件运行边界说明\n\n${instr}` : ""}`;
      })()
    : content;

  return (
    <div className="db-g-workspace-inner" data-testid="plugin-guidance-pane">
      <header className="db-g-entry-header">
        <div className="db-g-header-title-row">
          <div className="db-g-title-group">
            {isEditing && !isBootstrap ? (
              <input
                type="text"
                className="db-g-title-inline-input"
                placeholder="输入插件指导标题…"
                value={title}
                onChange={e => { setTitle(e.target.value); setDirty(true); }}
              />
            ) : (
              <h2>{title}</h2>
            )}
            <span className="db-g-badge is-plugin">{snapshot.pluginTitle}</span>
            {isNew ? (
              <span className="db-g-badge is-custom">插件自建</span>
            ) : isOverridden ? (
              <span className="db-g-badge is-overridden">已本地覆写</span>
            ) : entryExt && !entryExt.builtin ? (
              <span className="db-g-badge is-custom">自建</span>
            ) : (
              <span className="db-g-badge is-builtin">插件内置</span>
            )}
            {snapshot.bootstrapTool && (
              <span className="db-g-badge is-mono">{snapshot.bootstrapTool}</span>
            )}
            <span className="db-g-badge is-muted">{formatBytes(content)}</span>
          </div>

          <div className="db-g-header-actions">
            <div className="db-seg" role="tablist">
              <button
                type="button"
                className={paneMode === "read" ? "is-active" : ""}
                disabled={isNew}
                onClick={() => setPaneMode("read")}
              >
                阅读
              </button>
              <button
                type="button"
                className={paneMode === "edit" ? "is-active" : ""}
                onClick={() => setPaneMode("edit")}
              >
                编辑
              </button>
              <button
                type="button"
                className={paneMode === "split" ? "is-active" : ""}
                onClick={() => setPaneMode("split")}
              >
                分屏
              </button>
            </div>

            {(isEditing || dirty) && (
              <button
                type="button"
                className="db-btn db-btn-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? "保存中…" : dirty ? "保存覆写 *" : "保存"}
              </button>
            )}

            {isNew && onCancelNewDraft && (
              <button type="button" className="db-btn" onClick={onCancelNewDraft}>
                取消
              </button>
            )}

            {canDiff && (
              <button
                type="button"
                className={`db-btn ${paneMode === "diff" ? "is-active" : ""}`}
                onClick={() => setPaneMode(paneMode === "diff" ? "read" : "diff")}
              >
                对比出厂版
              </button>
            )}

            {isOverridden && (
              <button
                type="button"
                className="db-btn db-btn-danger"
                disabled={resetting}
                onClick={() => void handleReset()}
              >
                {resetting ? "恢复中…" : "恢复默认"}
              </button>
            )}
          </div>
        </div>

        {/* Discovery mechanism banner for plugin entry */}
        <div className={`db-g-discovery-bar ${isBootstrap ? "is-always" : "is-l4-pull"}`}>
          <div className="db-g-discovery-main">
            <span className={`db-g-discovery-dot ${isBootstrap ? "is-always" : "is-l4-pull"}`} />
            <div className="db-g-discovery-copy">
              <strong>
                {isBootstrap
                  ? `发现机制：插件领域首读（通过 ${snapshot.bootstrapTool} 直达）`
                  : `发现机制：插件独立四层目录（通过 ${snapshot.bootstrapTool} 按场景读取）`}
              </strong>
              <span>
                {isBootstrap
                  ? `当任务命中「${snapshot.pluginTitle}」领域场景时，AGENTS.md 会要求 AI 首先读取本插件 Bootstrap；本地覆写对嵌入与独立模式同时生效。`
                  : `AI 调用 ${snapshot.bootstrapTool} 后可看到本条目的摘要与触发词并按需读取全文；支持在桌面端直接覆写或恢复出厂版。`}
              </span>
            </div>
          </div>
        </div>

        {unsupportedNote && (
          <div className="db-f-notice" style={{ margin: "6px 0 0" }}>
            <span>{unsupportedNote}</span>
          </div>
        )}

        {isEditing && !isBootstrap && (
          <div className="db-g-meta-bar" style={{ marginTop: 6 }}>
            <div className="db-g-meta-quick-row">
              {snapshot.categories.length > 0 && (
                <label className="db-g-meta-inline-label">
                  <span>插件分类</span>
                  <select
                    className="db-select db-g-mini-select"
                    value={categoryId}
                    onChange={e => { setCategoryId(e.target.value); setDirty(true); }}
                    disabled={!isNew}
                  >
                    {snapshot.categories.map(c => (
                      <option key={c.id} value={c.id}>{c.title}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="db-g-meta-inline-label" style={{ flex: 1 }}>
                <span>摘要</span>
                <input
                  className="db-input db-g-mini-input"
                  value={summary}
                  placeholder="告诉 AI 何时读取本插件指导…"
                  onChange={e => { setSummary(e.target.value); setDirty(true); }}
                />
              </label>
            </div>
            <div className="db-g-meta-grid" style={{ marginTop: 8 }}>
              <div className="db-g-meta-field">
                <label>触发词</label>
                <TagInput
                  values={triggers}
                  onChange={next => { setTriggers(next); setDirty(true); }}
                  placeholder="输入触发词按回车…"
                />
              </div>
              <div className="db-g-meta-field">
                <label>任务类型</label>
                <TagInput
                  values={taskTypes}
                  onChange={next => { setTaskTypes(next); setDirty(true); }}
                  placeholder="例如：literature_survey, paper_reading"
                />
              </div>
            </div>
          </div>
        )}

        {!isEditing && entry && (
          <div className="db-g-meta-view">
            {entry.summary && (
              <div className="db-g-summary-line">
                <span className="db-g-summary-label">AI 在插件目录中看到的说明</span>
                <span className="db-g-summary-text">{entry.summary}</span>
              </div>
            )}
            <div className="db-g-chips-row">
              <span className="db-g-chip is-mono">{entry.slug}</span>
              {(entry.triggers ?? []).map(t => (
                <span key={t} className="db-g-chip is-trigger">#{t}</span>
              ))}
              {(entry.taskTypes ?? []).map(t => (
                <span key={t} className="db-g-chip">任务:{t}</span>
              ))}
            </div>
          </div>
        )}
      </header>

      {paneMode === "diff" && canDiff && builtinContent ? (
        <BuiltinDiffView
          title={title}
          builtinContent={builtinContent}
          currentContent={content}
          resetting={resetting}
          onReset={() => void handleReset()}
          onClose={() => setPaneMode("read")}
        />
      ) : paneMode === "read" ? (
        <div className="db-g-reader-scroll">
          <div
            className="db-prose db-g-prose"
            data-testid="plugin-guidance-prose"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(bootstrapFullView) }}
          />
        </div>
      ) : paneMode === "edit" ? (
        <div className="db-g-editor-full">
          <TextEditor
            className="db-textarea db-g-markdown-textarea"
            aria-label="编辑插件指导正文"
            value={content}
            onChange={val => { setContent(val); setDirty(true); }}
            onSave={() => void handleSave()}
          />
        </div>
      ) : (
        <div className="db-g-split-editor">
          <div className="db-g-split-pane is-editor">
            <div className="db-g-pane-label">Markdown 编辑（Ctrl+S 保存）</div>
            <TextEditor
              className="db-textarea db-g-markdown-textarea"
              aria-label="分屏编辑插件指导正文"
              value={content}
              onChange={val => { setContent(val); setDirty(true); }}
              onSave={() => void handleSave()}
            />
          </div>
          <div className="db-g-split-pane is-preview">
            <div className="db-g-pane-label">实时预览</div>
            <div className="db-g-preview-scroll">
              <div
                className="db-prose db-g-prose"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(contentDeferred) }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
