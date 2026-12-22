import React, { useRef, useState } from "react";
import type { ChatRole, InstructionPreview } from "../../chat-types.js";
import { CopyIcon, RefreshIcon } from "../../icons.js";
import { useRead } from "../RoleUI.js";
import { RoleText } from "./RoleDocuments.js";

type Provider = "codex" | "claude" | "other";

export function RolePreview({ role, topicId, sessionId, initial, children }: React.PropsWithChildren<{
  role: ChatRole;
  topicId: string;
  sessionId?: string | undefined;
  initial?: string | undefined;
}>) {
  const [provider, choose] = useState<Provider>(
    initial === "claude" ? "claude" : initial && initial !== "codex" ? "other" : "codex",
  );
  const key = JSON.stringify([role.id, topicId, sessionId, provider]);
  const data = useRead(() => window.dashbear.chat.previewRole({
    roleId: role.id, ...(topicId ? { topicId } : {}), ...(sessionId ? { sessionId } : {}),
    provider, detailed: true,
  }), key);
  return <>
    <div className="db-preview-config">
      {children}
      <select aria-label="预览客户端" value={provider} onChange={e => choose(e.target.value as Provider)}>
        <option value="codex">Codex</option><option value="claude">Claude Code</option><option value="other">其他 ACP 客户端</option>
      </select>
      <button className="db-profile-icon" title="刷新预览" aria-label="刷新预览" onClick={data.reload}><RefreshIcon /></button>
    </div>
    {data.pending}
    {data.value && <PreviewContent key={key} data={data.value} />}
    <small className="db-preview-hint">
      {sessionId ? "按当前会话预览。" :
        topicId ? "已选择课题。工作目录和关联任务在会话中确定。" : "未选课题，仅组合全局配置。"}
      {provider === "other" ? "ACP 在首条普通消息及配置变更或压缩后补发。" : "建立新连接时发送。"}
      工具后续返回的指导见「实际投递记录」。
    </small>
  </>;
}

export function PreviewContent({ data }: { data: InstructionPreview }) {
  const [raw, toggle] = useState(false);
  const [copyState, report] = useState("");
  const [active, select] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const { text, sections } = data;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      report("已复制");
    } catch { report("请手动复制"); toggle(true); }
  }
  function jump(index: number) {
    const el = body.current?.children[index];
    if (!el || !body.current) return;
    select(index);
    body.current.scrollTop += el.getBoundingClientRect().top - body.current.getBoundingClientRect().top;
  }
  function track() {
    const root = body.current;
    if (!root) return;
    const top = root.getBoundingClientRect().top;
    const atEnd = root.scrollHeight - root.clientHeight - root.scrollTop < 2;
    // 几个短段落可能同时抵达底部。保留用户点选的可见来源。
    if (atEnd && (root.children[active]?.getBoundingClientRect().top ?? 0) >= top - 1) return;
    const next = Array.from(root.children).findIndex(el => el.getBoundingClientRect().bottom > top + 2);
    if (next !== -1) select(next);
  }
  return <>
    <div className="db-preview-tools">
      <div className="db-preview-tabs" role="group" aria-label="指令视图">
        <button aria-pressed={!raw} onClick={() => { if (raw) { toggle(false); select(0); } }}>按来源</button>
        <button aria-pressed={raw} onClick={() => toggle(true)}>完整原文</button>
      </div>
      <small>{sections.length} 段 · {text.length.toLocaleString()} 字符</small>
      <button className="db-preview-copy" onClick={copy} aria-live="polite"><CopyIcon size={14} />{copyState || "复制全文"}</button>
    </div>
    {data.warning && <p role="alert">{data.warning}</p>}
    {raw ? <pre className="db-preview-raw">{text}</pre> : <div className="db-preview-grid">
      <nav aria-label="指令来源">
        {sections.map((part, index) => <button key={part.id}
          data-source={part.id} aria-current={active === index ? "location" : undefined}
          onClick={() => jump(index)}>
          <span>{String(index + 1).padStart(2, "0")}</span>{part.title}
        </button>)}
      </nav>
      <select aria-label="跳转到指令来源" value={active} onChange={e => jump(Number(e.target.value))}>
        {sections.map((part, i) => <option key={part.id} value={i}>{i + 1} · {part.title}</option>)}
      </select>
      <div className="db-preview-scroll" ref={body} onScroll={track}>
        {sections.map((part, index) => <section key={part.id} data-part={part.id} data-active={index === active}>
          <div className="db-preview-source">
            <strong>{index + 1} · {part.title}</strong>
            <small>{part.text.length.toLocaleString()} 字符</small>
          </div>
          {part.id === "manifest" || part.id === "experts" ? <pre>{part.text}</pre>
            : <RoleText text={part.text.startsWith("## " + part.title + "\n\n")
              ? part.text.slice(part.title.length + 5) : part.text} />}
        </section>)}
      </div>
    </div>}
  </>;
}
