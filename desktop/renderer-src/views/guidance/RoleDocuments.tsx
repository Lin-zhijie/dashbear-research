import React, { useState } from "react";
import type { ChatRole, SoulFile, SoulScope } from "../../chat-types.js";
import { DocumentModes, MarkdownView, type DocumentMode } from "@dashbear/document-kit";

// 使用公共 MarkdownView 的被动模式：保留公式/嵌套列表/结构，不生成全局锚点，也不加载图片或激活链接。
export const RoleText = React.memo(function RoleText({ text }: { text: string }) {
  return <MarkdownView as="article" passive className="db-role-prose" text={text} />;
});

export type EditControls = {
  dirty: (changed: boolean) => void;
  busy: boolean;
  lock: (saving: boolean) => void;
  done: (message: string) => void;
};

export function Handbook({ role, page = false }: Partial<EditControls> & {
  role: ChatRole;
  page?: boolean;
  saved?: (next: ChatRole) => void;
}) {
  // 系统注入由 DashBear 与插件托管，仅做只读展示；个人偏好请前往 SOUL.md 编辑。
  const current = (page ? role.pageInstructions ?? "" : role.instructions).replace(/\r\n?/g, "\n");
  return <>
    {page && <p>{role.id === "core" ? "文件页由课题 Bot 接待，这份内容只注入课题 Bot。" :
      "这份内容只注入页面常驻 Bot。独立执行者使用角色手册和自己的身份说明。"}</p>}
    <div className="db-role-line">
      <div><small>{page ? role.pageSource ?? role.source : role.source} · 系统托管（只读）· {current.length.toLocaleString()} 字符</small></div>
    </div>
    <RoleText text={current} />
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
  const [mode, setMode] = useState<DocumentMode>(() => (file.text.trim() ? "preview" : "edit"));
  const [error, fail] = useState("");
  const local = scope === "topic";
  const modified = draft !== file.text;
  function change(value: string) {
    edit(value);
    dirty(value !== file.text);
  }
  async function save() {
    if (busy || !modified) return;
    if (!draft.trim() && file.text.trim() && !window.confirm("清空这份 SOUL.md？其他范围的偏好会保留。")) return;
    lock(true);
    fail("");
    try {
      await window.dashbear.chat.saveSoul({
        roleId: scope === "shared" ? "core" : role.id, ...(local ? { topicId } : {}), scope,
        text: draft.trim() ? draft : "", expectedVersion: file.version,
      });
      done("SOUL.md 已保存，下一轮对话生效");
    } catch (e) { fail(String(e)); } finally { lock(false); }
  }
  const placeholder = local
    ? "例如，本课题把训练成本定义为总 GPU 小时。比较结果时先核对硬件与精度。"
    : "例如，先给结论，再说理由。发现我的假设和证据冲突时，直接指出最有力的反例。";
  const editorNode = (
    <textarea
      className="db-soul-text"
      aria-label="SOUL.md"
      spellCheck={false}
      value={draft}
      maxLength={16000}
      disabled={busy}
      onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void save();
        }
      }}
      placeholder={placeholder}
    />
  );
  const previewNode = (
    <div
      className="db-soul-preview"
      title="双击切换至编辑"
      onDoubleClick={() => {
        if (!busy && mode === "preview") setMode("edit");
      }}
    >
      {draft.trim() ? (
        <RoleText text={draft} />
      ) : (
        <p className="db-soul-empty">尚未填写内容，可切换到「编辑」写下你希望它如何判断、表达和与你协作。</p>
      )}
    </div>
  );
  return <>
    <div className="db-soul-head">
      <p>{scope === "shared"
        ? "用于本机所有课题的全部 Bot，包括插件专家。适合写下共同的沟通习惯和协作偏好。"
        : local
        ? "仅用于本课题的" + role.name + "。偏好冲突时以这份为准。"
        : "用于所有课题的" + role.name + "。可写下你希望它如何判断、表达和与你协作。"}</p>
      <DocumentModes mode={mode} change={setMode} prefix="soul" />
    </div>
    <div className={`db-soul-workspace is-${mode}`} data-soul-mode={mode}>
      {mode === "preview" && previewNode}
      {mode === "edit" && editorNode}
      {mode === "split" && (
        <>
          {editorNode}
          {previewNode}
        </>
      )}
    </div>
    <div className="db-soul-path"><small>{file.exists ? "文件位置" : "首次保存时创建"}</small><code>{file.path}</code></div>
    <small>SOUL.md 随正常会话增量注入，保存或清空后下一轮直接生效且不断线、不破坏缓存；上下文压缩后会自动重新注入一次。请勿填写密钥或凭据。</small>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button className="db-btn" disabled={busy} onClick={() => {
        if (!modified || window.confirm("丢弃草稿并从磁盘重新读取？")) { dirty(false); reload(); }
      }}>重新读取</button>
      <button className="db-btn" disabled={busy || !draft} onClick={() => {
        change("");
        if (mode === "preview") setMode("edit");
      }}>清空</button>
      <button className="db-btn db-btn-primary" disabled={busy || !modified} onClick={() => void save()}>保存</button>
    </footer>
  </>;
}
