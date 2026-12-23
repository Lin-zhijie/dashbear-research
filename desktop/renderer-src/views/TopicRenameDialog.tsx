import React, { useState } from "react";
import { CloseIcon } from "../icons.js";
import { TOPIC_TITLE_MAX } from "../topic-create.js";
import type { TopicRecord } from "../types.js";

interface Props {
  topic: TopicRecord;
  latest: TopicRecord | undefined;
  onReview: (topic: TopicRecord) => void;
  onRename: (topic: TopicRecord, title: string) => Promise<void>;
  onRefresh: () => void;
  onClose: () => void;
}

export function TopicRenameDialog({ topic, latest, onReview, onRename, onRefresh, onClose }: Props) {
  const [draft, setDraft] = useState(topic.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const title = draft.trim();
  const changed = latest?.version !== topic.version;
  const canSave = !changed && !saving && title.length > 0 && title.length <= TOPIC_TITLE_MAX && title !== topic.title;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      await onRename(topic, title);
      onClose();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/TOPIC_(VERSION_CONFLICT|NOT_FOUND|STATUS_CONFLICT)/.test(message)) {
        setError("课题信息已变更，请核对最新信息后再保存。");
        onRefresh();
      } else {
        setError("未能确认保存结果，请检查内核连接并刷新课题列表。");
      }
      setSaving(false);
    }
  }

  return (
    <dialog className="db-modal db-rename-dialog" aria-labelledby="topic-rename-heading"
      onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
      ref={node => {
        if (node && !node.open) {
          node.showModal();
          node.querySelector("input")?.select();
        }
      }}>
      <div className="db-section-head">
        <h3 id="topic-rename-heading">重命名课题</h3>
        <button type="button" className="db-icon-btn" aria-label="关闭" disabled={saving} onClick={onClose}><CloseIcon /></button>
      </div>
      <form onSubmit={save}>
        <div className="db-field">
          <label htmlFor="topic-rename-title">课题名称</label>
          <input className="db-input" id="topic-rename-title" autoFocus maxLength={TOPIC_TITLE_MAX}
            disabled={saving} value={draft} onChange={e => { setDraft(e.target.value); setError(""); }} />
          <span className="db-category-note">工作目录保持不变 · <bdi>{topic.workspaceRoot}</bdi></span>
          {!latest ? <span role="alert" className="db-category-error">此课题已不在列表中。</span>
            : changed ? <div role="alert">
              课题已更新，当前名称为「{latest.title}」。
              <button type="button" className="db-btn" disabled={saving}
                onClick={() => { onReview(latest); setError(""); }}>保留输入，继续编辑</button>
            </div>
            : (error || !title) && <span role="alert" className="db-category-error">{error || "请输入课题名称。"}</span>}
        </div>
        <div className="db-library-actions">
          <button type="button" className="db-btn" disabled={saving} onClick={onClose}>取消</button>
          <button type="submit" className="db-btn db-btn-primary" disabled={!canSave}>{saving ? "保存中…" : "保存"}</button>
        </div>
      </form>
    </dialog>
  );
}
