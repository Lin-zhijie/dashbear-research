import React, { useState } from "react";
import type { ChatRole, InstructionPreview } from "../../chat-types.js";
import { CopyIcon, RefreshIcon } from "../../icons.js";
import { useRead } from "../RoleUI.js";
import { RoleText, type EditControls } from "./RoleDocuments.js";

type Provider = "codex" | "claude" | "other";
type Section = InstructionPreview["sections"][number];
type Editor = EditControls & {
  role: ChatRole;
  saved: (next: ChatRole) => void;
  leave: () => boolean;
};
type Props = Editor & {
  topicId: string;
  sessionId?: string | undefined;
  initial?: string | undefined;
  resident?: boolean | undefined;
  notice?: string;
};

export function RoleSystem({ topicId, sessionId, initial, children, resident, notice, ...editor }: React.PropsWithChildren<Props>) {
  const { role, busy, leave } = editor;
  const [provider, choose] = useState<Provider>(
    initial === "claude" ? "claude" : initial && initial !== "codex" ? "other" : "codex",
  );
  const assigned = resident ?? (!sessionId && !!role.residentPage);
  const [page, choosePage] = useState(assigned);
  const [selected, select] = useState("");
  const current = page === assigned ? sessionId : undefined;
  const request = {
    roleId: role.id, provider, detailed: true, systemOnly: true,
    ...(topicId ? { topicId } : {}),
    ...(current ? { sessionId: current } : page && role.residentPage ? { residentPage: role.residentPage } : {}),
  } as const;
  const key = JSON.stringify([request, role.version, role.available]);
  const data = useRead(async () => {
    if (role.available) return window.dashbear.chat.previewRole(request);
    // 未就绪的插件仍可维护随包文本，不声称它能启动会话。
    const sections = [{ id: "manual", title: "角色手册", text: role.instructions }];
    if (role.pageInstructions) sections.push({ id: "page", title: "页面职责", text: role.pageInstructions });
    return { text: "", sections, warning: "专家尚未就绪，仅展示已安装的角色文档。" };
  }, key);
  return <>
    {role.available && <div className="db-injection-scope">
      {children}
      {role.residentPage && <select aria-label="会话身份" value={page ? "resident" : "execution"} disabled={busy}
        onChange={e => { if (leave()) choosePage(e.target.value === "resident"); }}>
        <option value="resident">{role.residentPage === "tasks" ? "任务页常驻 Bot" : "页面常驻 Bot"}</option>
        <option value="execution">独立执行者</option>
      </select>}
      {role.id === "core" && <span>课题 Bot</span>}
      <select aria-label="客户端" value={provider} disabled={busy}
        onChange={e => { if (leave()) choose(e.target.value as Provider); }}>
        <option value="codex">Codex</option><option value="claude">Claude Code</option><option value="other">其他 ACP 客户端</option>
      </select>
      <button className="db-profile-icon" disabled={busy} title="重新读取" aria-label="重新读取助手指令"
        onClick={() => { if (leave()) data.reload(); }}><RefreshIcon /></button>
    </div>}
    {notice && <small role="status">{notice}</small>}
    {data.pending}
    {data.value?.warning && <p role="alert">{data.value.warning}</p>}
    {data.value && <InstructionList key={key} data={data.value} selected={selected} select={select} {...editor} />}
  </>;
}

// 目录只取宿主返回的段落。身份、插件或客户端发生变化时，缺失的段落回退到第一项。
export function InstructionList({ data, selected, select, ...editor }: Editor & {
  data: InstructionPreview;
  selected: string;
  select: (id: string) => void;
}) {
  const { role, busy, leave } = editor;
  const [example, chooseExample] = useState("");
  const additions = data.additions || [];
  const examples = selected === "additions" && additions.length > 0;
  const part = data.sections.find(s => s.id === selected) ?? data.sections[0];
  const extra = additions.find(s => s.id === example) ?? additions[0];
  if (!part) return <p>当前没有可查看的助手指令。</p>;
  const active = examples ? "additions" : part.id;
  function open(id: string) {
    if (active !== id && leave()) select(id);
  }
  const number = (i: number) => String(i + 1).padStart(2, "0");
  return <div className="db-injection-grid">
    <nav aria-label="助手指令目录">
      <small>{role.available ? "发送顺序" : "角色文档"}</small>
      {data.sections.map((s, i) => <button type="button" key={s.id} data-source={s.id} disabled={busy}
        aria-current={active === s.id ? "location" : undefined} onClick={() => open(s.id)}>
        <span>{number(i)}</span>{s.title}
      </button>)}
      {!!additions.length && <button data-instruction-additions="" type="button" disabled={busy}
        aria-current={examples ? "location" : undefined} onClick={() => open("additions")}>按需附加示例</button>}
    </nav>
    <select aria-label="选择指令" disabled={busy} value={active} onChange={e => open(e.target.value)}>
      {data.sections.map((s,i) => <option key={s.id} value={s.id}>{number(i)}　{s.title}</option>)}
      {!!additions.length && <option value="additions">按需附加示例</option>}
    </select>
    {examples && extra ? <section key="additions" className="db-injection-part">
      <strong>按需附加示例</strong>
      <p>SOUL.md 个人偏好、系统升级热补丁、动态清单与页面上下文一律随正常会话增量附加，不改写系统前缀以保护 KV 缓存；上下文压缩后自动重新注入 SOUL.md 并按需刷新底层前缀。尖括号标出示例数据。</p>
      <div className="db-injection-examples">
        {additions.map(s => <button key={s.id} type="button" className="db-btn" data-example={s.id}
          aria-pressed={extra.id === s.id} onClick={() => chooseExample(s.id)}>{s.title}</button>)}
      </div>
      <pre data-example-text="">{extra.text}</pre>
    </section> : <InstructionSection key={part.id} part={part} note={data.clientNote} {...editor} />}
  </div>;
}

function InstructionSection({ part, note, role }: Editor & { part: Section; note?: string | undefined }) {
  const [copied, report] = useState("");
  const page = part.id === "page";
  const manual = part.id === "manual";
  const title = "## " + part.title + "\n\n";
  const sourceLabel = page ? role.pageSource ?? role.source : role.source;
  return <section className="db-injection-part" data-part={part.id} aria-label={part.title}>
    <div className="db-injection-heading">
      <strong>{part.title}</strong>
      <small>系统托管 · 只读</small>
      <button type="button" className="db-btn" aria-live="polite" onClick={async () => {
        try { await navigator.clipboard.writeText(part.text); report("已复制"); }
        catch { report("请手动复制"); }
      }}><CopyIcon size={14} />{copied || "复制本项"}</button>
    </div>
    {(manual || page) && (
      <div className="db-role-line">
        <div><small>{sourceLabel} · 随附系统文档 · {part.text.length.toLocaleString()} 字符（个人风格与课题偏好请前往「个人偏好 · SOUL.md」编辑）</small></div>
      </div>
    )}
    {["manifest", "experts", "userRules"].includes(part.id) ? <pre>{part.text}</pre> :
      <RoleText text={part.text.startsWith(title) ? part.text.slice(title.length) : part.text} />}
    {part.id === "common" && note && <small className="db-injection-note">{note}</small>}
    {part.id === "bootstrap" && <small className="db-injection-note">
      可在「命令与接口」查阅工具。若插件提供命令行工具，首次使用或换版后请用配套程序的 <code>--help</code> 核对。
    </small>}
  </section>;
}
