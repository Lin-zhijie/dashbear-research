import React, { useEffect, useState } from "react";
import type { GuidanceCategoryView, GuidanceSaveCategoryInput } from "../../types.js";
import { ensureValidSlug, slugifyTitle } from "./model.js";

interface CategoryFormModalProps {
  open: boolean;
  editingCategory: GuidanceCategoryView | null;
  onClose: () => void;
  onSubmit: (payload: GuidanceSaveCategoryInput) => Promise<void>;
}

export const CategoryFormModal: React.FC<CategoryFormModalProps> = ({
  open,
  editingCategory,
  onClose,
  onSubmit,
}) => {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState("");
  const [useWhen, setUseWhen] = useState("");
  const [priority, setPriority] = useState(50);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    if (editingCategory) {
      setTitle(editingCategory.title);
      setSlug(editingCategory.slug);
      setSlugTouched(true);
      setDescription(editingCategory.description || "");
      setUseWhen(editingCategory.useWhen || "");
      setPriority(editingCategory.priority ?? 0);
    } else {
      setTitle("");
      setSlug("");
      setSlugTouched(false);
      setDescription("");
      setUseWhen("");
      setPriority(40);
    }
    setError("");
  }, [open, editingCategory]);

  if (!open) return null;

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    if (!slugTouched && !editingCategory) {
      setSlug(nextTitle.trim() ? slugifyTitle(nextTitle, "cat") : "");
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("请填写分类名称");
      return;
    }
    const finalSlug = ensureValidSlug(slug || trimmedTitle, trimmedTitle, "cat");
    const finalDesc = description.trim() || `${trimmedTitle} 相关研究经验与约束规范。`;
    const finalUseWhen = useWhen.trim() || `当任务涉及「${trimmedTitle}」相关工作流或规范时查阅。`;
    setSaving(true);
    setError("");
    try {
      await onSubmit({
        ...(editingCategory ? { categoryId: editingCategory.id, expectedVersion: editingCategory.version } : {}),
        slug: finalSlug,
        title: trimmedTitle,
        description: finalDesc,
        useWhen: finalUseWhen,
        taskTypes: editingCategory?.taskTypes ?? [],
        status: editingCategory?.status ?? "active",
        priority: Number.isFinite(priority) ? Math.trunc(priority) : 0,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="db-modal-backdrop" onClick={onClose}>
      <div className="db-modal db-g-cat-modal" onClick={e => e.stopPropagation()}>
        <div className="db-g-modal-head">
          <h3>{editingCategory ? "编辑分类" : "新建自定义分类"}</h3>
          <button type="button" className="db-btn db-btn-ghost" onClick={onClose}>关闭</button>
        </div>
        <form onSubmit={e => void handleSave(e)}>
          <div className="db-field">
            <label>分类名称</label>
            <input
              className="db-input"
              autoFocus
              placeholder="例如：论文写作规范 / 领域实验基线"
              value={title}
              onChange={e => handleTitleChange(e.target.value)}
            />
          </div>
          <div className="db-g-form-row">
            <div className="db-field" style={{ flex: 2 }}>
              <label>标识 Slug（英文/数字/短横线）</label>
              <input
                className="db-input"
                placeholder="例如：paper-writing"
                value={slug}
                onChange={e => {
                  setSlugTouched(true);
                  setSlug(e.target.value);
                }}
              />
            </div>
            <div className="db-field" style={{ flex: 1 }}>
              <label>排序权重</label>
              <input
                type="number"
                className="db-input"
                value={priority}
                onChange={e => setPriority(Number(e.target.value))}
              />
            </div>
          </div>
          <div className="db-field">
            <label>分类说明</label>
            <input
              className="db-input"
              placeholder="简要说明这一分类收纳哪类指导知识"
              value={description}
              onChange={e => setDescription(e.target.value)}
            />
          </div>
          <div className="db-field">
            <label>AI 选用时机（useWhen）</label>
            <input
              className="db-input"
              placeholder="告诉 AI 在什么任务或阶段应当打开该分类"
              value={useWhen}
              onChange={e => setUseWhen(e.target.value)}
            />
          </div>
          {error && <div className="db-g-form-error">{error}</div>}
          <div className="db-g-modal-actions">
            <button type="button" className="db-btn" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="db-btn db-btn-primary" disabled={saving}>
              {saving ? "保存中…" : editingCategory ? "保存修改" : "创建分类"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
