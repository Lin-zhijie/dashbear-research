import React, { useRef, useState } from "react";
import type { ChatProvider, ChatRole, SoulScope } from "../../chat-types.js";
import {
  BookOpenIcon, ChevronRightIcon, CloseIcon, CpuIcon, FolderIcon, ListChecksIcon, PencilIcon, UsersIcon,
} from "../../icons.js";
import { RoleIcon, useRead } from "../RoleUI.js";
import { providers } from "../sessions/logic.js";
import { RoleText, SoulEditor } from "./RoleDocuments.js";
import { RoleSystem } from "./RoleSystem.js";
import "./role-settings.css";

const titles = {
  bot: "名称与默认助手", system: "助手指令", common: "共同引导", merged: "生效的个人偏好",
  shared: "所有 Bot 的共同偏好", global: "角色偏好 · 所有课题", topic: "角色偏好 · 当前课题",
};
type Page = keyof typeof titles;
type Topic = { id: string; title: string };

export function RoleRoot({ role, shared = false, topics = [], topicId = "", chooseTopic }: {
  role: ChatRole;
  shared?: boolean;
  topics?: Topic[];
  topicId?: string;
  chooseTopic?: (id: string) => void;
}) {
  const [page, show] = useState<Page>();
  const [busy, lock] = useState(false);
  const [notice, notify] = useState("");
  const [error, fail] = useState("");
  const [sessionId, pickSession] = useState("");
  const changed = useRef(false);
  const topic = shared ? undefined : topics.find(t => t.id === topicId);
  const scope = { roleId: role.id, sharedOnly: shared, ...(topic ? { topicId: topic.id } : {}) };
  const files = useRead(async () => {
    if (role.available) return window.dashbear.chat.readSouls(scope);
  }, JSON.stringify([scope, role.available]));
  const prefs = files.value;
  const name = shared ? "所有 Bot" : role.name;

  // 只有主动查阅已有会话或改名时才查会话库。无主聊天的课题不创建会话。
  const lookup = topic && (page === "system" || page === "bot") ? topic.id : "";
  const existing = useRead(async () => {
    if (lookup) return window.dashbear.chat.listBotSessions({ topicId: lookup, existingOnly: true });
  }, lookup);
  const bot = existing.value?.bot;
  const sessions = existing.value?.sessions.filter(s => !s.archived && s.role !== "worker" &&
    (s.role === "home" ? "core" : s.roleId || "general") === role.id) || [];
  const selected = sessions.find(s => s.sessionId === sessionId);

  function open(next?: Page, message = "") {
    if (busy && !message) return;
    if (!message && changed.current && !window.confirm("放弃尚未保存的修改？")) return;
    changed.current = false;
    pickSession("");
    fail("");
    notify(message);
    show(next);
  }
  const editing = {
    busy, lock, dirty: (value: boolean) => { changed.current = value; },
    done: (message: string) => { open(undefined, message); files.reload(); },
  };
  function row(target: Page, icon: React.ReactNode, title: string, description: string, action: string, disabled = false) {
    return <button type="button" key={target} data-role-page={target} className="db-guide-row"
      disabled={disabled} onClick={() => open(target)}>
      {icon}<span><strong>{title}</strong><small>{description}</small></span>
      <span className="db-guide-action">{action}<ChevronRightIcon size={14} /></span>
    </button>;
  }
  function preference(target: SoulScope, label: string, hint: string) {
    const value = prefs?.[target];
    const text = value?.text.trim();
    const waiting = target === "topic" && !topic;
    const action = waiting ? "请先选择课题" : !value ? (files.error || prefs?.sharedError ? "暂不可用" : "读取中…") : text ? "查看与编辑" : "添加";
    return row(target, target === "shared" ? <UsersIcon /> : target === "topic" ? <FolderIcon /> : <PencilIcon />,
      label, text ? text.slice(0, 150) : hint, action, !value);
  }
  const file = page === "shared" || page === "global" || page === "topic" ? prefs?.[page] : undefined;
  return <div className="db-bot-scroll">
    <div className="db-profile db-bot-profile">
      <div className="db-bot-heading">
        {shared ? <UsersIcon size={28} /> : <RoleIcon icon={role.icon} size={36} />}
        <div><h2>{name}</h2><small>{shared ? "适用于本机所有课题、内置角色与插件专家" : role.description}</small></div>
        {!shared && <select aria-label="选择课题" value={topic?.id || ""}
          onChange={e => { notify(""); chooseTopic?.(e.target.value); }}>
          <option value="">不限定课题</option>
          {topics.map(t => <option key={t.id} value={t.id}>{t.title} · {t.id.slice(-6)}</option>)}
        </select>}
      </div>
      {role.reason && <p role="status">{role.reason}</p>}
      {notice && <p role="status" className="db-guide-saved">{notice}</p>}
      <section>
        <h3>系统提供 <span>只读</span></h3>
        <div className="db-guide-stack">
          {shared ? row("common", <BookOpenIcon />, "共同引导", "工作台的基本规则、授权边界与交付方式", "查看原文")
            : row("system", <ListChecksIcon />, "助手指令", role.available
              ? "共同引导、席位职责、角色手册" + (role.pageInstructions ? "、页面职责" : "") + "及按需附加示例"
              : "查看已安装的角色手册", "按发送顺序查看")}
        </div>
      </section>
      {role.available && <section>
        <h3>我的定制 <span>SOUL.md</span></h3>
        <p>{shared ? "把希望每位助手都遵守的沟通与工作习惯写在这里。选中某个 Bot，还能单独为它补充偏好。"
          : "这里的设置只影响当前角色。偏好冲突时，当前课题优先于所有课题，角色偏好优先于共同偏好。"}</p>
        {files.error && files.pending}
        {prefs?.sharedError && <p role="alert">{prefs.sharedError} <button className="db-btn" onClick={files.reload}>重试</button></p>}
        <div className="db-guide-stack">
          {shared ? preference("shared", "共同偏好", "例如回答语言、称呼与汇报习惯") : <>
            {preference("global", name + " · 所有课题", "补充角色手册，例如这个角色应如何核对证据、呈现结论")}
            {preference("topic", name + " · " + (topic?.title || "当前课题"), "仅限所选课题，例如特定术语、单位与判断标准")}
          </>}
        </div>
        <div className="db-guide-foot">
          <small>保存后从下一轮普通消息起生效。偏好不改变身份、工具或权限。</small>
          {!shared && prefs?.merged && <button className="db-btn" onClick={() => open("merged")}>查看合并偏好</button>}
        </div>
      </section>}
      {!shared && topic && role.id === "core" &&
        <div className="db-guide-stack">{row("bot", <CpuIcon />, "名称与默认助手", topic.title, "课题设置")}</div>}
    </div>
    {page && <dialog className="db-role-dialog db-profile" data-profile-page={page} aria-label={titles[page]}
      ref={el => { if (el && !el.open) el.showModal(); }}
      onCancel={e => { e.preventDefault(); open(); }}>
      <div className="db-profile-bar">
        {page !== "shared" && <><span>{name}</span><i>/</i></>}
        <strong>{titles[page]}</strong>
        <button className="db-profile-icon" aria-label="关闭" disabled={busy} onClick={() => open()}><CloseIcon /></button>
      </div>
      <div key={page} className="db-profile-body">
        {page === "common" && <><small>DashBear 托管 · 只读。实际会话会附上所属课题信息。</small><RoleText text={role.common} /></>}
        {page === "merged" && prefs?.merged && <><small>当前配置的合并正文，首次发送、内容变化或上下文压缩后附加。</small>
          <pre className="db-merged-soul">{prefs.merged}</pre></>}
        {page === "bot" && <>
          {existing.pending}
          {existing.value && !bot && <p>此课题还没有主聊天。先打开一次课题聊天，即可设置名称和默认助手。</p>}
          {bot && <form className="db-profile-form" onChange={() => editing.dirty(true)} onSubmit={async e => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            lock(true);
            try {
              const next = await window.dashbear.chat.configureBot({
                topicId, title: String(data.get("title")), provider: data.get("provider") as ChatProvider,
              });
              window.dispatchEvent(new CustomEvent("dashbear:bot-configured", { detail: next }));
              open(undefined, "课题 Bot 设置已保存");
            } catch (e) { fail(String(e)); } finally { lock(false); }
          }}>
            <label>名称<input required disabled={busy} maxLength={160} name="title" defaultValue={bot.title} /></label>
            <label>新会话默认助手<select name="provider" disabled={busy} defaultValue={bot.provider}>
              {Object.entries(providers).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select></label>
            <small>默认助手只影响新会话。</small>
            {error && <p role="alert">{error}</p>}
            <footer><button className="db-btn db-btn-primary" disabled={busy}>保存</button></footer>
          </form>}
        </>}
        {(page === "shared" || page === "global" || page === "topic") && <>
          {page === "topic" && <strong>{topic?.title}</strong>}
          {files.pending}
          {file && <SoulEditor key={file.path} file={file} scope={page} role={role} topicId={topicId}
            reload={files.reload} {...editing} />}
        </>}
        {page === "system" && <>
          {lookup && existing.error && existing.pending}
          <RoleSystem key={selected?.sessionId || role.id} role={role} topicId={topic?.id || ""}
            sessionId={selected?.sessionId} initial={selected?.provider}
            resident={selected ? !!selected.residentPage : undefined}>
            {sessions.length ? <select aria-label="预览会话" value={sessionId} onChange={e => pickSession(e.target.value)}>
              <option value="">按角色预览</option>
              {sessions.map(s => <option key={s.sessionId} value={s.sessionId}>{s.title}</option>)}
            </select> : <strong>{topic?.title || "不限定课题"}</strong>}
          </RoleSystem>
        </>}
      </div>
    </dialog>}
  </div>;
}
