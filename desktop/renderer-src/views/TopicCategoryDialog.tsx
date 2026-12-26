import { isImeKey } from "../ime.js";
import React, { useMemo, useState } from "react";
import { CloseIcon } from "../icons.js";
import {
  CATEGORY_NAME_LIMIT, categoryCandidates, categoryNameError, searchTopics, type TopicCategory, type TopicEntry,
} from "../topic-library.js";

export interface CategoryDraft {
  category?: TopicCategory;
  initialTopicId?: string;
}

interface Props extends CategoryDraft {
  entries: TopicEntry[];
  categories: TopicCategory[];
  onSave: (category: TopicCategory) => void;
  onDelete: (categoryId: string) => void;
  onClose: () => void;
}

export function TopicCategoryDialog({ entries, categories, category, initialTopicId, onSave, onDelete, onClose }: Props) {
  const [name, setName] = useState(category?.name ?? "");
  const [query, setQuery] = useState("");
  const candidates = useMemo(() => categoryCandidates(entries, category?.id), [entries, category?.id]);
  const [selected, setSelected] = useState(() => new Set(category?.topicIds ??
    (initialTopicId && candidates.some(e => e.topic.id === initialTopicId) ? [initialTopicId] : [])));
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const matches = useMemo(() => searchTopics(candidates, query), [candidates, query]);
  const allSelected = matches.length > 0 && matches.every(({ topic }) => selected.has(topic.id));
  const selectedCount = useMemo(() => candidates.filter(e => selected.has(e.topic.id)).length, [candidates, selected]);

  function select(ids: string[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  function save(event: React.FormEvent) {
    event.preventDefault();
    const reason = categoryNameError(categories, name, category?.id);
    if (reason) return setError(reason);
    // 保留本组暂时不可见的原成员，但不写入已从候选列表消失的新选择。
    const allowed = new Set(category?.topicIds);
    for (const entry of candidates) allowed.add(entry.topic.id);
    const topicIds = [...selected].filter(id => allowed.has(id));
    onSave({ id: category?.id ?? crypto.randomUUID(), name: name.trim(), topicIds });
  }

  return (
    <dialog className="db-modal db-category-dialog" aria-labelledby="topic-category-heading" onCancel={onClose}
      ref={node => { if (node && !node.open) node.showModal(); }}>
      <div className="db-section-head">
        <h3 id="topic-category-heading">{deleting ? "删除分类" : category ? "编辑分类" : "新建分类"}</h3>
        <button type="button" className="db-icon-btn" aria-label="关闭" onClick={onClose}><CloseIcon /></button>
      </div>
      {deleting && category ? (
        <>
          <p>删除「{category.name}」后，其中的课题将回到「未分类」。课题、文件和页签都会保留。</p>
          <div className="db-library-actions">
            <button type="button" className="db-btn" onClick={() => setDeleting(false)}>取消</button>
            <button type="button" className="db-btn db-btn-danger" onClick={() => onDelete(category.id)}>确认删除</button>
          </div>
        </>
      ) : (
        <form onSubmit={save}>
          <div className="db-field">
            <label htmlFor="topic-category-name">分类名称</label>
            <input id="topic-category-name" className="db-input" value={name} autoFocus maxLength={CATEGORY_NAME_LIMIT}
              placeholder="例如，论文研究" onChange={event => { setName(event.target.value); setError(""); }} />
            {error && <span role="alert" className="db-category-error">{error}</span>}
          </div>
          <div className="db-section-head">
            <h3>包含课题</h3>
            <span aria-live="polite">已选 {selectedCount} 个</span>
          </div>
          <p className="db-category-note">
            {!candidates.length ? (category ? "暂无可添加的未分类课题。" : "暂无未分类课题，可以先创建空分类。")
              : category ? "可以添加未分类课题。取消勾选后，课题将回到「未分类」。"
              : "这里只列出未分类课题，可以多选，也可以先创建空分类。"}
          </p>
          {candidates.length > 0 && <>
            <div className="db-category-find">
              <input type="search" className="db-input" value={query} aria-label="搜索待归类课题"
                placeholder="搜索名称、目标或路径…" onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (!isImeKey(e) && e.key === "Enter") e.preventDefault(); }} />
              <button type="button" className="db-btn db-btn-ghost" disabled={!matches.length}
                onClick={() => select(matches.map(e => e.topic.id), !allSelected)}>
                {allSelected ? "取消全选" : "全选"}{query.trim() ? "匹配项" : ""}
              </button>
            </div>
            <div className="db-category-members">
              {!matches.length && <span className="db-category-note">没有匹配的课题。</span>}
              {matches.map(({ topic, category: current }) => (
                <label key={topic.id} title={topic.workspaceRoot}>
                  <input type="checkbox" checked={selected.has(topic.id)}
                    onChange={event => select([topic.id], event.target.checked)} />
                  <span>{topic.title}</span>
                  {category && <small>{current ? "本分类" : "未分类"}</small>}
                </label>
              ))}
            </div>
          </>}
          <div className="db-library-actions">
            {category && <button type="button" className="db-btn db-btn-danger" onClick={() => setDeleting(true)}>删除分类</button>}
            <button type="button" className="db-btn" onClick={onClose}>取消</button>
            <button type="submit" className="db-btn db-btn-primary">{category ? "保存" : "创建分类"}</button>
          </div>
        </form>
      )}
    </dialog>
  );
}
