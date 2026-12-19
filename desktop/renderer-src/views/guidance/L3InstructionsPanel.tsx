import React, { useEffect, useState } from "react";
import type { GuidanceInstructionRule } from "../../types.js";

interface L3InstructionsPanelProps {
  items: GuidanceInstructionRule[];
  loading?: boolean;
  error?: string;
  compact?: boolean;
  onSaveItems: (nextItems: GuidanceInstructionRule[]) => Promise<void>;
  onResetAll: () => Promise<void>;
  autoFocusAdd?: boolean;
}

export const L3InstructionsPanel: React.FC<L3InstructionsPanelProps> = ({
  items,
  loading = false,
  error,
  compact = false,
  onSaveItems,
  onResetAll,
  autoFocusAdd = false,
}) => {
  const [localItems, setLocalItems] = useState<GuidanceInstructionRule[]>(items);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [newText, setNewText] = useState("");
  const [adding, setAdding] = useState(autoFocusAdd);
  const [saving, setSaving] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    setLocalItems(items);
  }, [items]);

  useEffect(() => {
    if (autoFocusAdd) setAdding(true);
  }, [autoFocusAdd]);

  const activeCount = localItems.filter(r => r.enabled).length;
  const hasOverridesOrCustom = localItems.some(r => !r.builtin || r.overridden || !r.enabled);

  const commit = async (next: GuidanceInstructionRule[]) => {
    setSaving(true);
    try {
      await onSaveItems(next);
      setLocalItems(next);
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (id: string) => {
    const next = localItems.map(item =>
      item.id === id ? { ...item, enabled: !item.enabled } : item,
    );
    await commit(next);
  };

  const handleStartEdit = (rule: GuidanceInstructionRule) => {
    setEditingId(rule.id);
    setEditingText(rule.text);
  };

  const handleSaveEdit = async () => {
    if (!editingId) return;
    const trimmed = editingText.trim();
    if (!trimmed) return;
    const next = localItems.map(item =>
      item.id === editingId
        ? {
            ...item,
            text: trimmed,
            overridden: item.builtin ? trimmed !== (item.builtinText ?? item.text) : item.overridden,
          }
        : item,
    );
    await commit(next);
    setEditingId(null);
    setEditingText("");
  };

  const handleDelete = async (id: string) => {
    const next = localItems.filter(item => item.id !== id);
    await commit(next);
  };

  const handleRestoreOne = async (rule: GuidanceInstructionRule) => {
    if (!rule.builtin || !rule.builtinText) return;
    const next = localItems.map(item =>
      item.id === rule.id
        ? { ...item, text: rule.builtinText ?? item.text, overridden: false, enabled: true }
        : item,
    );
    await commit(next);
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newText.trim();
    if (!trimmed) return;
    const created: GuidanceInstructionRule = {
      id: `l3_custom_${Date.now().toString(36)}`,
      text: trimmed,
      builtin: false,
      enabled: true,
    };
    await commit([...localItems, created]);
    setNewText("");
    setAdding(false);
  };

  const handleResetConfirmed = async () => {
    setSaving(true);
    try {
      await onResetAll();
      setConfirmReset(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`db-g-l3-panel ${compact ? "is-compact" : ""}`} data-testid="guidance-l3-panel">
      <div className="db-g-l3-head">
        <div className="db-g-l3-head-left">
          <div className="db-g-l3-title-row">
            <strong>L3 行为红线（Instructions）</strong>
            <span className="db-g-badge is-always">每次开局 100% 直达</span>
            <span className="db-g-badge is-muted">
              已启用 {activeCount} / {localItems.length} 条
            </span>
          </div>
          <p className="db-g-l3-sub">
            写入这里的每一条都会在 AI 首次调用 bootstrap 时完整注入上下文，适合“绝不能犯”的底线规则（建议保持精炼，每条 1-2 句话）。
          </p>
        </div>
        <div className="db-g-l3-head-actions">
          <button
            type="button"
            className="db-btn db-btn-primary"
            disabled={saving}
            onClick={() => setAdding(prev => !prev)}
          >
            {adding ? "取消新增" : "+ 新增红线"}
          </button>
          {hasOverridesOrCustom && (
            <button
              type="button"
              className="db-btn"
              disabled={saving}
              onClick={() => setConfirmReset(true)}
            >
              恢复出厂红线
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="db-f-notice" style={{ margin: "0 0 10px" }}>
          <span>{error}</span>
        </div>
      )}

      {confirmReset && (
        <div className="db-g-confirm-bar" style={{ marginBottom: 10 }}>
          <span>确认将所有 L3 行为红线恢复为出厂默认（自定义红线将被清除）？</span>
          <div className="db-g-confirm-actions">
            <button type="button" className="db-btn" disabled={saving} onClick={() => setConfirmReset(false)}>
              取消
            </button>
            <button
              type="button"
              className="db-btn db-btn-danger"
              disabled={saving}
              onClick={() => void handleResetConfirmed()}
            >
              {saving ? "恢复中…" : "确认恢复"}
            </button>
          </div>
        </div>
      )}

      {adding && (
        <form className="db-g-l3-add-form" onSubmit={e => void handleAdd(e)}>
          <textarea
            className="db-textarea db-g-l3-textarea"
            rows={2}
            autoFocus
            placeholder="写一句清晰、无歧义的必守底线，例如：所有实验对比表格必须标注随机种子和样本量，严禁估算数据。"
            value={newText}
            onChange={e => setNewText(e.target.value)}
          />
          <div className="db-g-l3-add-foot">
            <span className="db-g-hint-inline">保存后立即生效，AI 下次开局直接读入。</span>
            <div className="db-g-inline-btns">
              <button type="button" className="db-btn" onClick={() => { setAdding(false); setNewText(""); }}>
                取消
              </button>
              <button type="submit" className="db-btn db-btn-primary" disabled={saving || !newText.trim()}>
                {saving ? "保存中…" : "添加到红线"}
              </button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div className="db-empty"><span>正在读取 L3 行为红线…</span></div>
      ) : localItems.length === 0 ? (
        <div className="db-empty">
          <strong>暂无行为红线</strong>
          <span>点击「+ 新增红线」添加一条 AI 每次开局 100% 必读的规则。</span>
        </div>
      ) : (
        <div className="db-g-l3-list">
          {localItems.map((rule, idx) => {
            const isEditing = editingId === rule.id;
            return (
              <div
                key={rule.id}
                className={`db-g-l3-item ${rule.enabled ? "" : "is-disabled"}`}
              >
                <div className="db-g-l3-item-index">{idx + 1}</div>
                <div className="db-g-l3-item-main">
                  {isEditing ? (
                    <div className="db-g-l3-edit-box">
                      <textarea
                        className="db-textarea db-g-l3-textarea"
                        rows={2}
                        autoFocus
                        value={editingText}
                        onChange={e => setEditingText(e.target.value)}
                      />
                      <div className="db-g-inline-btns">
                        <button
                          type="button"
                          className="db-btn"
                          disabled={saving}
                          onClick={() => setEditingId(null)}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="db-btn db-btn-primary"
                          disabled={saving || !editingText.trim()}
                          onClick={() => void handleSaveEdit()}
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="db-g-l3-text">{rule.text}</div>
                      <div className="db-g-l3-meta">
                        <span className={`db-g-src-tag ${rule.overridden ? "is-overridden" : rule.builtin ? "is-builtin" : "is-custom"}`}>
                          {rule.overridden ? "内置·已改写" : rule.builtin ? "内置" : "自建"}
                        </span>
                        {!rule.enabled && <span className="db-g-badge is-disabled">已停用</span>}
                        {rule.overridden && rule.builtinText && (
                          <span className="db-g-l3-orig" title={rule.builtinText}>
                            原出厂文案：{rule.builtinText.slice(0, 48)}{rule.builtinText.length > 48 ? "…" : ""}
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>

                {!isEditing && (
                  <div className="db-g-l3-item-actions">
                    <button
                      type="button"
                      className="db-g-link-btn"
                      disabled={saving}
                      onClick={() => void handleToggle(rule.id)}
                    >
                      {rule.enabled ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      className="db-g-link-btn"
                      disabled={saving}
                      onClick={() => handleStartEdit(rule)}
                    >
                      编辑
                    </button>
                    {rule.overridden && rule.builtinText && (
                      <button
                        type="button"
                        className="db-g-link-btn"
                        disabled={saving}
                        onClick={() => void handleRestoreOne(rule)}
                      >
                        还原
                      </button>
                    )}
                    {!rule.builtin && (
                      <button
                        type="button"
                        className="db-g-link-btn is-danger"
                        disabled={saving}
                        onClick={() => void handleDelete(rule.id)}
                      >
                        删除
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
