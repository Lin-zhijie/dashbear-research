import { useLocalAgents } from "./localAgents.js";
import { useDialogFocus } from "../useDialogFocus.js";
import React, { useState } from "react";
import { TopicCollection, type TopicCollectionProps } from "./TopicCollection.js";
import {
  TOPIC_GOAL_MAX,
  TOPIC_TITLE_MAX,
  createTopicIdempotencyKey,
  defaultTopicTitle,
  describeTopicCreateError,
  topicCreateErrorHint,
  validateTopicDraft,
  type TopicDraft,
  type TopicDraftError,
} from "../topic-create.js";
import { UNCATEGORIZED } from "../topic-library.js";
import type { TopicRecord } from "../types.js";

interface Props extends TopicCollectionProps {
  /** 通过内核 research_create_topic 登记课题；成功后返回内核给出的课题记录。 */
  onCreateTopic: (request: {
    title: string;
    goal: string;
    workspaceRoot: string;
    idempotencyKey: string;
  }, categoryId: string) => Promise<TopicRecord>;
  /** 打开 AI 帮忙新建课题对话窗口。 */
  onCreateWithAi?: (categoryId: string) => void;
}

const EMPTY_DRAFT: TopicDraft = { title: "", goal: "", workspaceRoot: "" };

export const AllTopicsView: React.FC<Props> = ({ onCreateTopic, onCreateWithAi: startWithAi, ...collection }) => {
  const { ids } = useLocalAgents();
  const onCreateWithAi = ids.length ? startWithAi : undefined;
  const [categoryId, setCategoryId] = useState(UNCATEGORIZED);
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<TopicDraft>(EMPTY_DRAFT);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [fieldError, setFieldError] = useState<TopicDraftError | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);

  const openCreateDialog = (category: string) => {
    setCategoryId(category);
    setDraft(EMPTY_DRAFT);
    setFieldError(null);
    setSubmitError(null);
    // 幂等键在打开对话框时生成：同一份草稿重复提交时，内核返回同一个课题。
    setIdempotencyKey(createTopicIdempotencyKey(Date.now(), Math.random().toString(36).slice(2)));
    setCreateOpen(true);
  };

  const closeCreateDialog = () => {
    if (creating) return;
    setCreateOpen(false);
  };

  const updateDraft = (patch: Partial<TopicDraft>) => {
    setDraft(prev => ({ ...prev, ...patch }));
    setFieldError(null);
  };

  const handlePickWorkspace = async () => {
    setPicking(true);
    try {
      const picked = await window.dashbear.chooseRoot("选择课题工作区目录");
      if (picked) updateDraft({
        workspaceRoot: picked,
        ...(!draft.title.trim() || draft.title === defaultTopicTitle(draft.workspaceRoot)
          ? { title: defaultTopicTitle(picked).slice(0, TOPIC_TITLE_MAX) } : {}),
      });
    } catch (error) {
      setSubmitError(describeTopicCreateError(error));
    } finally {
      setPicking(false);
    }
  };

  const handleCreate = async () => {
    const invalid = validateTopicDraft(draft);
    setFieldError(invalid);
    if (invalid) return;
    setCreating(true);
    setSubmitError(null);
    try {
      await onCreateTopic({
        // 名称留空时用所选目录名兜底，与内核按工作区文件夹名兜底保持一致。
        title: draft.title.trim() || defaultTopicTitle(draft.workspaceRoot),
        goal: draft.goal.trim(),
        workspaceRoot: draft.workspaceRoot.trim(),
        idempotencyKey,
      }, categoryId);
      // 刷新列表与打开页签由上层负责；这里只关闭对话框并清空草稿。
      setCreateOpen(false);
      setDraft(EMPTY_DRAFT);
    } catch (error) {
      const message = describeTopicCreateError(error);
      const hint = topicCreateErrorHint(message);
      setSubmitError(hint === null ? message : `${message}\n${hint}`);
    } finally {
      setCreating(false);
    }
  };

  const errorFor = (field: TopicDraftError["field"]) =>
    fieldError !== null && fieldError.field === field ? (
      <span style={{ fontSize: 11.5, color: "var(--db-danger)", marginTop: 4 }}>{fieldError.message}</span>
    ) : null;

  const dialog = useDialogFocus(createOpen, closeCreateDialog);
  const createDialog = createOpen ? (
    <div className="db-modal-backdrop" onClick={closeCreateDialog}>
      <div
        className="db-modal"
        ref={dialog} role="dialog" aria-modal="true" aria-label="新建课题"
        data-testid="create-topic-modal"
        style={{ width: 560, maxWidth: "92vw" }}
        onClick={e => e.stopPropagation()}
      >
        <div className="db-section-head">
          <h3>新建课题</h3>
          <button type="button" className="db-btn db-btn-ghost" onClick={closeCreateDialog} disabled={creating}>
            Esc
          </button>
        </div>
        <p style={{ marginTop: 0, fontSize: 12.5, color: "var(--db-ink-secondary)", lineHeight: 1.6 }}>
          请选择已有目录。名称留空时采用目录名，研究目标可以稍后补充。若目录已登记，将直接打开原课题并保留原有信息。
        </p>
        <div className="db-field">
          <label>工作区目录</label>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              className="db-input"
              data-initial-focus aria-label="工作区目录" required
              data-testid="create-topic-workspace"
              value={draft.workspaceRoot}
              placeholder="选择一个已存在的绝对路径"
              style={{ flex: 1, minWidth: 0 }}
              disabled={creating}
              onChange={e => updateDraft({ workspaceRoot: e.target.value })}
            />
            <button
              type="button"
              className="db-btn"
              data-testid="create-topic-pick"
              disabled={picking || creating}
              onClick={() => void handlePickWorkspace()}
            >
              {picking ? "选择中..." : "选择目录"}
            </button>
          </div>
          {errorFor("workspaceRoot")}
          <span style={{ fontSize: 11.5, color: "var(--db-ink-muted)", marginTop: 4 }}>
            可选择任意位置的已有文件夹。
          </span>
        </div>
        <div className="db-field">
          <label>课题名称（可留空）</label>
          <input
            className="db-input"
            aria-label="课题名称"
            data-testid="create-topic-title"
            value={draft.title}
            maxLength={TOPIC_TITLE_MAX}
            placeholder={defaultTopicTitle(draft.workspaceRoot) || "留空时使用工作区文件夹名"}
            disabled={creating}
            onChange={e => updateDraft({ title: e.target.value })}
          />
          {errorFor("title")}
          <span style={{ fontSize: 11.5, color: "var(--db-ink-muted)", marginTop: 4 }}>
            留空时采用工作区文件夹名。
          </span>
        </div>
        {collection.library.categories.length > 0 && (
          <div className="db-field">
            <label htmlFor="create-topic-category">分类</label>
            <select id="create-topic-category" className="db-select" value={categoryId} disabled={creating}
              onChange={event => setCategoryId(event.target.value)}>
              <option value={UNCATEGORIZED}>未分类</option>
              {collection.library.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
        <div className="db-field">
          <label>研究目标（可留空）</label>
          <textarea
            className="db-textarea"
            data-testid="create-topic-goal"
            rows={4}
            value={draft.goal}
            maxLength={TOPIC_GOAL_MAX}
            placeholder="可以留空，之后再补充"
            disabled={creating}
            onChange={e => updateDraft({ goal: e.target.value })}
          />
          {errorFor("goal")}
        </div>
        {submitError !== null ? (
          <div
            data-testid="create-topic-error"
            style={{
              whiteSpace: "pre-line",
              fontSize: 12,
              lineHeight: 1.6,
              color: "var(--db-danger)",
              background: "var(--db-bg-hover)",
              border: "1px solid var(--db-border)",
              borderRadius: "var(--db-radius-sm)",
              padding: "8px 10px",
              marginBottom: 12,
            }}
          >
            {submitError}
          </div>
        ) : null}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          {onCreateWithAi ? (
            <button
              type="button"
              className="db-btn db-btn-ghost"
              disabled={creating}
              onClick={() => {
                setCreateOpen(false);
                onCreateWithAi(categoryId);
              }}
            >
              改用 AI 一句话建课题 →
            </button>
          ) : <span />}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="db-btn" onClick={closeCreateDialog} disabled={creating}>
              取消
            </button>
            <button
              type="button"
              className="db-btn db-btn-primary"
              data-testid="create-topic-submit"
              disabled={creating}
              onClick={() => void handleCreate()}
            >
              {creating ? "创建中..." : "创建课题"}
            </button>
          </div>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <TopicCollection {...collection} onCreate={openCreateDialog} onCreateWithAi={onCreateWithAi} />
      {createDialog}
    </>
  );
};
