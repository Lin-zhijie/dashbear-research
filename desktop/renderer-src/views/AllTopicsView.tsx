import { globalViewTitles } from "../types.js";
import React, { useMemo, useState } from "react";
import { FolderIcon, PinIcon, RefreshIcon, SearchIcon } from "../icons.js";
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
import { orderTopicsForList } from "../topic-tabs.js";
import type { TopicRecord } from "../types.js";

interface Props {
  topics: TopicRecord[];
  pinnedTopicIds: string[];
  openTabIds: string[];
  activeTopicId: string | null;
  onOpenTopic: (topicId: string) => void;
  onTogglePin: (topicId: string) => void;
  onRefresh: () => void;
  onOpenMcp: () => void;
  /** 通过内核 research_create_topic 登记课题；成功后返回内核给出的课题记录。 */
  onCreateTopic: (request: {
    title: string;
    goal: string;
    workspaceRoot: string;
    idempotencyKey: string;
  }) => Promise<TopicRecord>;
}

const EMPTY_DRAFT: TopicDraft = { title: "", goal: "", workspaceRoot: "" };

/**
 * 「全部课题」页面：没有打开任何课题页签时的默认页面。
 * 点击课题卡片即打开（或激活）它的页签；置顶课题始终排在最前。
 * 页头与空状态都提供「新建课题」：只登记已有目录，创建经内核 research_create_topic。
 */
export const AllTopicsView: React.FC<Props> = ({
  topics,
  pinnedTopicIds,
  openTabIds,
  activeTopicId,
  onOpenTopic,
  onTogglePin,
  onRefresh,
  onOpenMcp,
  onCreateTopic,
}) => {
  const [query, setQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<TopicDraft>(EMPTY_DRAFT);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [fieldError, setFieldError] = useState<TopicDraftError | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);

  const ordered = useMemo(() => orderTopicsForList(topics, pinnedTopicIds), [topics, pinnedTopicIds]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ordered;
    return ordered.filter(
      t =>
        t.title.toLowerCase().includes(q) ||
        t.goal.toLowerCase().includes(q) ||
        t.workspaceRoot.toLowerCase().includes(q),
    );
  }, [ordered, query]);

  const pinnedCount = useMemo(
    () => topics.filter(t => pinnedTopicIds.includes(t.id)).length,
    [topics, pinnedTopicIds],
  );

  const openCreateDialog = () => {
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
      if (picked) updateDraft({ workspaceRoot: picked });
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
      });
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

  const createDialog = createOpen ? (
    <div className="db-modal-backdrop" onClick={closeCreateDialog}>
      <div
        className="db-modal"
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
          <label>课题名称（可留空）</label>
          <input
            className="db-input"
            data-testid="create-topic-title"
            value={draft.title}
            maxLength={TOPIC_TITLE_MAX}
            placeholder={defaultTopicTitle(draft.workspaceRoot) || "留空时使用工作区文件夹名"}
            autoFocus
            disabled={creating}
            onChange={e => updateDraft({ title: e.target.value })}
          />
          {errorFor("title")}
          <span style={{ fontSize: 11.5, color: "var(--db-ink-muted)", marginTop: 4 }}>
            留空时采用工作区文件夹名。
          </span>
        </div>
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
        <div className="db-field">
          <label>工作区目录</label>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              className="db-input"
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
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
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
  ) : null;

  if (topics.length === 0) {
    return (
      <div className="db-page-scroll" data-testid="all-topics-page">
        <div className="db-empty" style={{ marginTop: 96 }} data-testid="empty-no-topics">
          <strong>欢迎使用 DashBear 科研工作台</strong>
          <span>
            选择已有项目文件夹新建课题，或先在「{globalViewTitles.mcp}」连接客户端。重启客户端后，在项目中新建会话，告诉 AI「把这个项目注册成课题」。
          </span>
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button
              type="button"
              className="db-btn db-btn-primary"
              data-testid="empty-create-topic"
              onClick={openCreateDialog}
            >
              新建课题
            </button>
            <button type="button" className="db-btn" onClick={onOpenMcp}>
              连接 AI
            </button>
            <button type="button" className="db-btn db-btn-ghost" onClick={onRefresh}>
              <RefreshIcon size={14} /> 刷新课题列表
            </button>
          </div>
        </div>
        {createDialog}
      </div>
    );
  }

  return (
    <div className="db-page-scroll" data-testid="all-topics-page">
      <div className="db-page-header">
        <div>
          <h1>全部课题</h1>
          <p className="db-page-subtitle">
            共 {topics.length} 个课题 · 已打开 {openTabIds.length} 个页签 · 已置顶 {pinnedCount} 个。点击课题打开页签，页签可拖拽排序、可关闭。
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" className="db-btn db-btn-primary" data-testid="all-topics-create" onClick={openCreateDialog}>
            新建课题
          </button>
          <button type="button" className="db-btn db-btn-ghost" onClick={onRefresh} title="刷新课题列表">
            <RefreshIcon size={14} />
            <span>刷新</span>
          </button>
        </div>
      </div>

      <div className="db-all-topics-search">
        <SearchIcon size={14} />
        <input
          className="db-input"
          data-testid="all-topics-search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索课题名称、目标或路径..."
        />
      </div>

      {visible.length === 0 ? (
        <div className="db-empty" data-testid="all-topics-no-match">
          <span>没有匹配的课题。</span>
        </div>
      ) : (
        <div className="db-all-topics-grid" data-testid="all-topics-list">
          {visible.map(topic => {
            const pinned = pinnedTopicIds.includes(topic.id);
            const opened = openTabIds.includes(topic.id);
            const active = activeTopicId === topic.id;
            return (
              <div
                key={topic.id}
                className={`db-topic-card ${pinned ? "is-pinned" : ""} ${active ? "is-active" : ""}`}
                data-topic-card={topic.id}
              >
                <button
                  type="button"
                  className="db-topic-card-main"
                  data-open-topic={topic.id}
                  onClick={() => onOpenTopic(topic.id)}
                  title={opened ? `切换到已打开的页签：${topic.title}` : `打开课题页签：${topic.title}`}
                >
                  <span className="db-topic-card-title">
                    <FolderIcon size={15} />
                    <span>{topic.title}</span>
                  </span>
                  {topic.goal ? <span className="db-topic-card-goal">{topic.goal}</span> : null}
                  <span className="db-topic-card-path">{topic.workspaceRoot}</span>
                  <span className="db-topic-card-badges">
                    {pinned && <span className="db-pill">已置顶</span>}
                    {opened && <span className="db-pill">已打开</span>}
                    {active && <span className="db-pill">当前</span>}
                  </span>
                </button>
                <button
                  type="button"
                  className={`db-topic-card-pin ${pinned ? "is-pinned" : ""}`}
                  data-pin-topic={topic.id}
                  aria-pressed={pinned}
                  onClick={() => onTogglePin(topic.id)}
                  title={pinned ? "取消置顶" : "置顶该课题"}
                  aria-label={pinned ? `取消置顶 ${topic.title}` : `置顶 ${topic.title}`}
                >
                  <PinIcon size={14} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {createDialog}
    </div>
  );
};
