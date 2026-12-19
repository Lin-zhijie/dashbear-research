import React, { useEffect, useRef, useState } from "react";
import { renderMarkdown, TextEditor } from "@dashbear/document-kit";
import type {
  CustomL4Rule,
  GuidanceCategoryView,
  GuidanceEntryView,
  GuidanceSaveEntryInput,
} from "../../types.js";
import { BuiltinDiffView } from "./BuiltinDiffView.js";
import { DiscoveryBanner } from "./DiscoveryBanner.js";
import { TagInput } from "./TagInput.js";
import {
  ensureValidSlug,
  entryToDraft,
  formatBytes,
  getEntrySourceKind,
  getSourceLabel,
  resolvePlaybookWorkflowMeta,
  type EntryDraft,
} from "./model.js";

export type EditorPaneMode = "read" | "edit" | "split" | "diff";

interface EntryEditorWorkspaceProps {
  entry: GuidanceEntryView | null;
  entryBody: string;
  entryLoading: boolean;
  categories: GuidanceCategoryView[];
  l4Rules: CustomL4Rule[];
  /** Optional external draft (for creating new entries / Playbooks / .md import) */
  externalDraft?: EntryDraft | null;
  externalDraftSeq?: number;
  startInEditSeq?: number;
  duplicateLabel?: string;
  onClearExternalDraft?: () => void;
  onSaveEntry: (payload: GuidanceSaveEntryInput) => Promise<GuidanceEntryView | null>;
  onResetEntry: (entryId: string) => Promise<void>;
  onSelectSavedEntry?: (entry: GuidanceEntryView) => void;
  onPromoteToL3?: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onBindToL4?: (entry: Pick<GuidanceEntryView, "id" | "title" | "summary">) => void;
  onToast: (message: string, isError?: boolean) => void;
  emptyTitle?: string;
  emptyHint?: string;
}

export const EntryEditorWorkspace: React.FC<EntryEditorWorkspaceProps> = ({
  entry,
  entryBody,
  entryLoading,
  categories,
  l4Rules,
  externalDraft,
  externalDraftSeq = 0,
  startInEditSeq = 0,
  duplicateLabel = "复制为新条目",
  onClearExternalDraft,
  onSaveEntry,
  onResetEntry,
  onSelectSavedEntry,
  onPromoteToL3,
  onBindToL4,
  onToast,
  emptyTitle = "请选择左侧指导条目",
  emptyHint = "点击任意条目即可阅读、编辑、对比出厂版或配置触发词。",
}) => {
  const [paneMode, setPaneMode] = useState<EditorPaneMode>("read");
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const lastExternalDraftSeqRef = useRef(0);
  const lastStartEditSeqRef = useRef(0);
  const draftContentDeferred = React.useDeferredValue(draft?.content ?? "");

  // Receive external draft
  useEffect(() => {
    if (externalDraftSeq === 0 || externalDraftSeq === lastExternalDraftSeqRef.current) return;
    lastExternalDraftSeqRef.current = externalDraftSeq;
    if (!externalDraft) return;
    setDraft(externalDraft);
    setDirty(true);
    setPaneMode("edit");
    setMetaExpanded(true);
    setConfirmReset(false);
  }, [externalDraft, externalDraftSeq]);

  // Receive jump-to-edit signal
  useEffect(() => {
    if (startInEditSeq === 0 || startInEditSeq === lastStartEditSeqRef.current) return;
    if (!entry || entryLoading) return;
    lastStartEditSeqRef.current = startInEditSeq;
    setDraft(entryToDraft(entry, entryBody));
    setDirty(false);
    setPaneMode("edit");
    setMetaExpanded(false);
    setConfirmReset(false);
  }, [startInEditSeq, entry, entryBody, entryLoading]);

  // Sync draft when switching selected entry
  useEffect(() => {
    if (draft?.isNew && externalDraft) return;
    setConfirmReset(false);
    if (!entry) {
      if (!draft?.isNew) {
        setDraft(null);
        setDirty(false);
        setPaneMode("read");
      }
      return;
    }
    if (!entryLoading) {
      setDraft(entryToDraft(entry, entryBody));
      setDirty(false);
      setPaneMode(prev => (prev === "diff" ? "read" : prev));
    }
  }, [entry?.id, entry?.version, entryBody, entryLoading]);

  const enterMode = (nextMode: EditorPaneMode) => {
    if ((nextMode === "edit" || nextMode === "split") && !draft && entry) {
      setDraft(entryToDraft(entry, entryBody));
      setDirty(false);
    }
    setConfirmReset(false);
    setPaneMode(nextMode);
  };

  const updateDraft = (patch: Partial<EntryDraft>) => {
    setDraft(prev => (prev ? { ...prev, ...patch } : prev));
    setDirty(true);
  };

  const handleSaveDraft = async () => {
    if (!draft || saving) return;
    const trimmedTitle = draft.title.trim();
    if (!trimmedTitle) {
      onToast("请填写指导条目标题", true);
      setMetaExpanded(true);
      return;
    }
    if (!draft.categoryId) {
      onToast("请选择所属分类", true);
      setMetaExpanded(true);
      return;
    }
    const finalSlug = ensureValidSlug(draft.slug || trimmedTitle, trimmedTitle, "guide");
    const finalSummary = draft.summary.trim() || `${trimmedTitle}（按需查阅）`;

    setSaving(true);
    try {
      const saved = await onSaveEntry({
        ...(draft.isNew ? {} : { entryId: draft.entryId, expectedVersion: draft.expectedVersion }),
        categoryId: draft.categoryId,
        slug: finalSlug,
        title: trimmedTitle,
        summary: finalSummary,
        content: draft.content,
        taskTypes: draft.taskTypes,
        stages: draft.stages,
        artifactTypes: draft.artifactTypes,
        triggers: draft.triggers,
        prerequisites: draft.prerequisites,
        acceptanceChecks: draft.acceptanceChecks,
        status: draft.status,
        source: draft.isNew ? "manual" : draft.source,
      });
      setDirty(false);
      onClearExternalDraft?.();
      if (saved) {
        setDraft(entryToDraft(saved, saved.content ?? draft.content));
        onSelectSavedEntry?.(saved);
      }
      if (draft.isNew) {
        setMetaExpanded(false);
        setPaneMode("read");
      }
    } finally {
      setSaving(false);
    }
  };

  // Ctrl+S / Cmd+S shortcut
  useEffect(() => {
    if (paneMode !== "edit" && paneMode !== "split") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!e.repeat && draft && !saving) {
          void handleSaveDraft();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paneMode, draft, saving]);

  const handleToggleStatus = async () => {
    if (!entry || togglingStatus) return;
    const nextStatus = entry.status === "active" ? "disabled" : "active";
    setTogglingStatus(true);
    try {
      await onSaveEntry({
        entryId: entry.id,
        expectedVersion: entry.version,
        categoryId: entry.categoryId,
        slug: entry.slug,
        title: entry.title,
        summary: entry.summary || entry.title,
        content: entryBody,
        taskTypes: entry.taskTypes ?? [],
        stages: entry.stages ?? [],
        artifactTypes: entry.artifactTypes ?? [],
        triggers: entry.triggers ?? [],
        prerequisites: entry.prerequisites ?? [],
        acceptanceChecks: entry.acceptanceChecks ?? [],
        status: nextStatus,
        source: entry.source || "manual",
      });
      onToast(nextStatus === "active" ? "已重新启用该指导条目" : "已停用该指导条目（AI 将不再检索）");
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleDuplicateAsNew = () => {
    if (!entry) return;
    const copyTitle = `${entry.title}（副本）`;
    const nextDraft: EntryDraft = {
      isNew: true,
      categoryId: entry.categoryId,
      slug: ensureValidSlug(`${entry.slug}-copy-${Date.now().toString(36).slice(-3)}`, copyTitle, "copy"),
      title: copyTitle,
      summary: entry.summary ?? "",
      content: entryBody,
      taskTypes: [...(entry.taskTypes ?? [])],
      stages: [...(entry.stages ?? [])],
      artifactTypes: [...(entry.artifactTypes ?? [])],
      triggers: [...(entry.triggers ?? [])],
      prerequisites: [...(entry.prerequisites ?? [])],
      acceptanceChecks: [...(entry.acceptanceChecks ?? [])],
      status: "active",
      source: "manual",
    };
    setDraft(nextDraft);
    setDirty(true);
    setMetaExpanded(true);
    setPaneMode("edit");
    setConfirmReset(false);
  };

  const handleResetConfirmed = async () => {
    if (!entry || resetting) return;
    setResetting(true);
    try {
      await onResetEntry(entry.id);
      setConfirmReset(false);
      setDirty(false);
      setPaneMode("read");
    } finally {
      setResetting(false);
    }
  };

  if (!draft?.isNew && !entry) {
    return (
      <div className="db-empty">
        <strong>{emptyTitle}</strong>
        <span>{emptyHint}</span>
      </div>
    );
  }

  const activeSourceKind = entry ? getEntrySourceKind(entry) : null;
  const canShowDiff = Boolean(!draft?.isNew && entry && activeSourceKind === "overridden" && entry.builtinContent);
  const canReset = Boolean(!draft?.isNew && entry && activeSourceKind === "overridden");
  const isEditingOrSplit = paneMode === "edit" || paneMode === "split";
  const workflowMeta = entry ? resolvePlaybookWorkflowMeta(entry) : null;

  return (
    <div className="db-g-workspace-inner">
      <header className="db-g-entry-header">
        <div className="db-g-header-title-row">
          <div className="db-g-title-group">
            {isEditingOrSplit && draft ? (
              <input
                type="text"
                className="db-g-title-inline-input"
                placeholder="输入指导条目标题…"
                value={draft.title}
                onChange={e => updateDraft({ title: e.target.value })}
              />
            ) : (
              <h2>{entry?.title || draft?.title || "未命名条目"}</h2>
            )}

            {draft?.isNew ? (
              <span className="db-g-badge is-custom">新建草稿</span>
            ) : (
              activeSourceKind && (
                <span className={`db-g-badge is-${activeSourceKind}`}>
                  {getSourceLabel(activeSourceKind)}
                </span>
              )
            )}

            {!draft?.isNew && entry?.builtinUpdateAvailable && (
              <span className="db-g-badge is-notice">官方有新版可对比</span>
            )}

            {!draft?.isNew && entry?.status !== "active" && (
              <span className="db-g-badge is-disabled">已停用</span>
            )}

            <span className="db-g-badge is-muted">
              {formatBytes(isEditingOrSplit ? (draft?.content ?? "") : entryBody)}
            </span>

            {!draft?.isNew && entry && (
              <span className="db-g-version-text">v{entry.version}</span>
            )}
          </div>

          <div className="db-g-header-actions">
            {!draft?.isNew && entry && (
              <button
                type="button"
                role="switch"
                aria-checked={entry.status === "active"}
                className={`db-g-status-switch ${entry.status === "active" ? "is-on" : ""}`}
                disabled={togglingStatus}
                onClick={() => void handleToggleStatus()}
                title={entry.status === "active" ? "点击停用此条目（AI 将不再检索）" : "点击重新启用此条目"}
              >
                <span className="db-g-switch-track">
                  <span className="db-g-switch-thumb" />
                </span>
                <span>{entry.status === "active" ? "已启用" : "已停用"}</span>
              </button>
            )}

            <div className="db-seg" role="tablist">
              <button
                type="button"
                className={paneMode === "read" ? "is-active" : ""}
                disabled={Boolean(draft?.isNew)}
                onClick={() => enterMode("read")}
              >
                阅读
              </button>
              <button
                type="button"
                className={paneMode === "edit" ? "is-active" : ""}
                onClick={() => enterMode("edit")}
              >
                编辑
              </button>
              <button
                type="button"
                className={paneMode === "split" ? "is-active" : ""}
                onClick={() => enterMode("split")}
              >
                分屏
              </button>
            </div>

            {(isEditingOrSplit || dirty) && (
              <button
                type="button"
                className="db-btn db-btn-primary"
                disabled={saving}
                onClick={() => void handleSaveDraft()}
                title="保存修改 (Ctrl+S / Cmd+S)"
              >
                {saving ? "保存中…" : dirty ? "保存 *" : "保存"}
              </button>
            )}

            {draft?.isNew && (
              <button
                type="button"
                className="db-btn"
                onClick={() => {
                  onClearExternalDraft?.();
                  setDraft(entry ? entryToDraft(entry, entryBody) : null);
                  setDirty(false);
                  setPaneMode("read");
                }}
              >
                放弃草稿
              </button>
            )}

            {!draft?.isNew && entry && (
              <button type="button" className="db-btn" onClick={handleDuplicateAsNew}>
                {duplicateLabel}
              </button>
            )}

            {canShowDiff && (
              <button
                type="button"
                className={`db-btn ${paneMode === "diff" ? "is-active" : ""}`}
                onClick={() => setPaneMode(paneMode === "diff" ? "read" : "diff")}
              >
                对比出厂版
              </button>
            )}

            {canReset && (
              <button
                type="button"
                className="db-btn db-btn-danger"
                disabled={resetting}
                onClick={() => setConfirmReset(true)}
              >
                恢复默认
              </button>
            )}
          </div>
        </div>

        {/* Explicit "AI 如何发现它" Transparency Banner */}
        {!draft?.isNew && entry && (
          <DiscoveryBanner
            entry={entry}
            l4Rules={l4Rules}
            onPromoteToL3={onPromoteToL3}
            onBindToL4={onBindToL4}
          />
        )}

        {/* Inline Reset Confirmation Strip */}
        {confirmReset && entry && (
          <div className="db-g-confirm-bar">
            <span>
              确认将「{entry.title}」恢复为出厂默认版？你的本地覆写内容将被替换。
            </span>
            <div className="db-g-confirm-actions">
              <button type="button" className="db-btn" onClick={() => setConfirmReset(false)} disabled={resetting}>
                取消
              </button>
              <button
                type="button"
                className="db-btn db-btn-danger"
                disabled={resetting}
                onClick={() => void handleResetConfirmed()}
              >
                {resetting ? "恢复中…" : "确认恢复默认"}
              </button>
            </div>
          </div>
        )}

        {/* Metadata Strip */}
        {paneMode !== "diff" && (
          isEditingOrSplit && draft ? (
            <div className="db-g-meta-editor-wrap">
              <div className="db-g-meta-bar">
                <div className="db-g-meta-quick-row">
                  <label className="db-g-meta-inline-label">
                    <span>分类</span>
                    <select
                      className="db-select db-g-mini-select"
                      value={draft.categoryId}
                      onChange={e => updateDraft({ categoryId: e.target.value })}
                    >
                      {categories.map(cat => (
                        <option key={cat.id} value={cat.id}>
                          {cat.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="db-g-meta-inline-label" style={{ flex: 1 }}>
                    <span>AI 选型摘要</span>
                    <input
                      type="text"
                      className="db-input db-g-mini-input"
                      placeholder="用一句话告诉 AI 什么时候应该读这条、什么时候该跳过…"
                      value={draft.summary}
                      onChange={e => updateDraft({ summary: e.target.value })}
                    />
                  </label>
                  <button
                    type="button"
                    className="db-btn db-btn-ghost"
                    onClick={() => setMetaExpanded(prev => !prev)}
                  >
                    {metaExpanded ? "收起元数据 ▲" : "触发词与元数据 ▾"}
                  </button>
                </div>
              </div>

              {metaExpanded && (
                <div className="db-g-meta-grid">
                  <div className="db-g-meta-field">
                    <label>Slug 标识</label>
                    <input
                      type="text"
                      className="db-input"
                      placeholder="英文/数字/短横线，如 experiment-study"
                      value={draft.slug}
                      onChange={e => updateDraft({ slug: e.target.value })}
                    />
                  </div>
                  <div className="db-g-meta-field">
                    <label>触发词（triggers · AI 检索关键词）</label>
                    <TagInput
                      values={draft.triggers}
                      onChange={next => updateDraft({ triggers: next })}
                      placeholder="例如：实验, 消融, experiment"
                      ariaLabel="触发词"
                    />
                  </div>
                  <div className="db-g-meta-field">
                    <label>任务类型（taskTypes）</label>
                    <TagInput
                      values={draft.taskTypes}
                      onChange={next => updateDraft({ taskTypes: next })}
                      placeholder="例如：experiment, coding, review"
                      ariaLabel="任务类型"
                    />
                  </div>
                  <div className="db-g-meta-field">
                    <label>产物类型（artifactTypes）</label>
                    <TagInput
                      values={draft.artifactTypes}
                      onChange={next => updateDraft({ artifactTypes: next })}
                      placeholder="例如：readme, report, patch"
                      ariaLabel="产物类型"
                    />
                  </div>
                  <div className="db-g-meta-field is-full">
                    <label>验收自查项（acceptanceChecks）</label>
                    <TagInput
                      values={draft.acceptanceChecks}
                      onChange={next => updateDraft({ acceptanceChecks: next })}
                      placeholder="输入自查要点后按回车添加"
                      ariaLabel="验收自查项"
                    />
                  </div>
                </div>
              )}
            </div>
          ) : entry ? (
            <div className="db-g-meta-view">
              {entry.summary && (
                <div className="db-g-summary-line">
                  <span className="db-g-summary-label">AI 在目录中看到的选型说明</span>
                  <span className="db-g-summary-text">{entry.summary}</span>
                </div>
              )}
              <div className="db-g-chips-row">
                <span className="db-g-chip is-cat">{entry.categoryTitle || entry.categoryId}</span>
                <span className="db-g-chip is-mono">{entry.slug}</span>
                {workflowMeta && (
                  <span className="db-g-chip is-l4">workflow: {workflowMeta.workflowKey}</span>
                )}
                {(entry.triggers ?? []).map(t => (
                  <span key={`tr-${t}`} className="db-g-chip is-trigger">#{t}</span>
                ))}
                {(entry.taskTypes ?? []).map(t => (
                  <span key={`tt-${t}`} className="db-g-chip">任务:{t}</span>
                ))}
                {(entry.artifactTypes ?? []).map(t => (
                  <span key={`at-${t}`} className="db-g-chip">产物:{t}</span>
                ))}
              </div>
            </div>
          ) : null
        )}
      </header>

      {/* Body: Read / Edit / Split / Diff */}
      {paneMode === "diff" && canShowDiff && entry ? (
        <BuiltinDiffView
          title={entry.title}
          builtinContent={entry.builtinContent ?? ""}
          currentContent={entryBody}
          builtinUpdateAvailable={entry.builtinUpdateAvailable}
          resetting={resetting}
          onReset={() => void handleResetConfirmed()}
          onClose={() => setPaneMode("read")}
        />
      ) : entryLoading && !draft?.isNew ? (
        <div className="db-empty"><span>正在加载完整指导正文…</span></div>
      ) : paneMode === "read" ? (
        <div className="db-g-reader-scroll">
          <div
            className="db-prose db-g-prose"
            data-testid="core-guidance-prose"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(entryBody) }}
          />
          {entry && (entry.acceptanceChecks?.length ?? 0) > 0 && (
            <div className="db-g-checks-card">
              <div className="db-g-checks-title">交付验收自查项</div>
              <ul>
                {entry.acceptanceChecks.map((check, i) => (
                  <li key={i}>{check}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : paneMode === "edit" && draft ? (
        <div className="db-g-editor-full">
          <TextEditor
            className="db-textarea db-g-markdown-textarea"
            aria-label="编辑指导正文 Markdown"
            placeholder="在这里编写 Markdown 指导正文…（Ctrl+S / Cmd+S 保存）"
            value={draft.content}
            onChange={val => updateDraft({ content: val })}
            onSave={() => void handleSaveDraft()}
          />
        </div>
      ) : paneMode === "split" && draft ? (
        <div className="db-g-split-editor">
          <div className="db-g-split-pane is-editor">
            <div className="db-g-pane-label">Markdown 编辑（Ctrl+S 保存）</div>
            <TextEditor
              className="db-textarea db-g-markdown-textarea"
              aria-label="分屏编辑指导正文 Markdown"
              placeholder="在这里编写 Markdown 指导正文…"
              value={draft.content}
              onChange={val => updateDraft({ content: val })}
              onSave={() => void handleSaveDraft()}
            />
          </div>
          <div className="db-g-split-pane is-preview">
            <div className="db-g-pane-label">实时预览</div>
            <div className="db-g-preview-scroll">
              <div
                className="db-prose db-g-prose"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(draftContentDeferred) }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
