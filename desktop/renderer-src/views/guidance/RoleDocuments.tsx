import React, { useState } from "react";
import type { ChatRole, SoulFile, SoulScope } from "../../chat-types.js";
import { renderMarkdown } from "../../markdown.js";

// 使用公共阅读器的被动模式。保留结构，不生成全局锚点，也不加载图片或激活链接。
export const RoleText = React.memo(function RoleText({ text }: { text: string }) {
  return <article className="db-role-prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(text, { passive: true }) }} />;
});

export type EditControls = {
  dirty: (changed: boolean) => void;
  busy: boolean;
  lock: (saving: boolean) => void;
  done: (message: string) => void;
};

export function Handbook({ role, saved, dirty, busy, lock, done, page = false }: EditControls & {
  role: ChatRole;
  page?: boolean;
  saved: (next: ChatRole) => void;
}) {
  // textarea 使用 LF。把手册改回原样时，Windows 换行不应让草稿仍然显示为已修改。
  const current = (page ? role.pageInstructions ?? "" : role.instructions).replace(/\r\n?/g, "\n");
  const original = (page ? role.defaultPageInstructions ?? "" : role.defaultInstructions).replace(/\r\n?/g, "\n");
  const title = page ? "页面职责" : "手册";
  const [draft, edit] = useState(current);
  const [editing, enable] = useState(false);
  const [compare, toggle] = useState(false);
  const [error, fail] = useState("");
  const modified = draft !== current;
  async function save(value: string | null) {
    if (busy || (value === null && !window.confirm("恢复随附的" + title + "？其他设置会保留。"))) return;
    lock(true);
    fail("");
    try {
      if (value === original) value = null;
      const next = await window.dashbear.chat.saveRole({
        roleId: role.id, expectedVersion: role.version,
        ...(page ? { pageInstructions: value } : { instructions: value }),
      });
      saved(next);
      done(title + "已保存，下一轮对话生效");
    } catch (e) { fail(String(e)); } finally { lock(false); }
  }
  return <>
    {page && <p>{role.id === "core" ? "文件页由课题 Bot 接待，这份内容只注入课题 Bot。" :
      "这份内容只注入页面常驻 Bot。独立执行者使用角色手册和自己的身份说明。"}修改适用于本机所有课题。</p>}
    <div className="db-role-line">
      <div><small>{page ? role.pageSource ?? role.source : role.source} · {current === original ? "随附默认" : "本机自定义"} · {draft.length.toLocaleString()} 字符</small></div>
      {current !== original && (
        <button className="db-btn" aria-pressed={compare} onClick={() => toggle(!compare)}>
          {compare ? "收起默认" : "对照默认"}
        </button>
      )}
      <button className="db-btn" onClick={() => enable(!editing)}>{editing ? "预览" : "编辑" + title}</button>
    </div>
    {editing ? <textarea aria-label={page ? "编辑页面职责" : "编辑角色手册"} className="db-soul-text" value={draft} maxLength={16000}
      disabled={busy} onChange={e => { edit(e.target.value); dirty(e.target.value !== current); }} />
      : <RoleText text={draft} />}
    {compare && <><strong>随附默认{title}</strong><RoleText text={original} /></>}
    {error && <p role="alert">{error}</p>}
    {(editing || modified || current !== original) && <footer>
      {current !== original && <button className="db-btn" disabled={busy} onClick={() => void save(null)}>恢复默认</button>}
      {(editing || modified) && <button className="db-btn db-btn-primary" disabled={busy || !modified || !draft.trim()} onClick={() => void save(draft)}>保存{title}</button>}
    </footer>}
  </>;
}

export function SoulEditor({ file, role, scope, topicId, dirty, busy, lock, done, reload }: EditControls & {
  file: SoulFile;
  role: ChatRole;
  scope: SoulScope;
  topicId: string;
  reload: () => void;
}) {
  const [draft, edit] = useState(file.text);
  const [error, fail] = useState("");
  const local = scope === "topic";
  const modified = draft !== file.text;
  function change(value: string) {
    edit(value);
    dirty(value !== file.text);
  }
  async function save() {
    if (busy || !modified) return;
    if (!draft.trim() && file.text.trim() && !window.confirm("清空这份 SOUL.md？另一份会保留。")) return;
    lock(true);
    fail("");
    try {
      await window.dashbear.chat.saveSoul({
        roleId: role.id, ...(local ? { topicId } : {}), scope,
        text: draft.trim() ? draft : "", expectedVersion: file.version,
      });
      done("SOUL.md 已保存，下一轮对话生效");
    } catch (e) { fail(String(e)); } finally { lock(false); }
  }
  return <>
    <p>{local
      ? "仅用于本课题的" + role.name + "。两份 SOUL.md 同时生效，偏好冲突时以这份为准。"
      : "用于所有课题的" + role.name + "。可写下你希望它如何判断、表达和与你协作。"}</p>
    <textarea className="db-soul-text" aria-label="SOUL.md" spellCheck={false} value={draft} maxLength={16000}
      disabled={busy} onChange={e => change(e.target.value)}
      placeholder={local ? "例如，本课题把训练成本定义为总 GPU 小时。比较结果时先核对硬件与精度。"
        : "例如，先给结论，再说理由。发现我的假设和证据冲突时，直接指出最有力的反例。"} />
    <div className="db-soul-path"><small>{file.exists ? "文件位置" : "首次保存时创建"}</small><code>{file.path}</code></div>
    <small>内容会随指令发送给所选模型，请勿填写密钥或凭据。</small>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button className="db-btn" disabled={busy} onClick={() => {
        if (!modified || window.confirm("丢弃草稿并从磁盘重新读取？")) { dirty(false); reload(); }
      }}>重新读取</button>
      <button className="db-btn" disabled={busy || !draft} onClick={() => change("")}>清空</button>
      <button className="db-btn db-btn-primary" disabled={busy || !modified} onClick={() => void save()}>保存</button>
    </footer>
  </>;
}
