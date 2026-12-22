import React, { useRef, useState } from "react";
import type { ChatBot, ChatProvider, ChatRole, SoulFile } from "../../chat-types.js";
import {
  ArrowLeftIcon, ChevronRightIcon, CloseIcon, CpuIcon, FolderIcon, ListChecksIcon, OverviewIcon, SettingsIcon,
} from "../../icons.js";
import { RoleDialog, RoleIcon, useRead } from "../RoleUI.js";
import { providers } from "../sessions/logic.js";
import { SoulEditor } from "./RoleDocuments.js";
import { RoleSystem } from "./RoleSystem.js";
import "./role-settings.css";

const titles = {
  home: "设置", bot: "名称与默认助手", system: "助手指令", global: "全局灵魂", topic: "课题灵魂",
};
type Page = keyof typeof titles;
type BotConfig = { bot: ChatBot; update: (next: ChatBot) => void };
type Topic = { id: string; title: string };

export function SessionRoleSettings({ topic, roleId, sessionId, provider, config, close, resident = false }: {
  topic: Topic;
  roleId: string;
  sessionId?: string | undefined;
  provider?: ChatProvider | undefined;
  resident?: boolean;
  config?: BotConfig | undefined;
  close: () => void;
}) {
  const roles = useRead(() => window.dashbear.chat.listRoles({ topicId: topic.id }), topic.id);
  const role = roles.value?.find(r => r.id === roleId);
  if (!role) return <RoleDialog title="角色设置" close={close}>{roles.pending ?? "原角色已停用，请检查插件。"}</RoleDialog>;
  return <RoleRoot role={role} topic={topic} sessionId={sessionId} config={config} provider={provider} close={close} resident={resident}
    saved={next => roles.replace(roles.value!.map(r => r.id === next.id ? next : r))} />;
}

function topicOptions() {
  return window.dashbear.listTopics().then(data => data.items ?? data.topics ?? []);
}

function soulLabel(file?: SoulFile) {
  if (!file) return "";
  return file.text.trim() ? "已设置" : "未设置";
}

export function RoleRoot({ role, saved, close, topic, sessionId, config, provider, resident }: {
  role: ChatRole;
  saved: (next: ChatRole) => void;
  close?: () => void;
  topic?: Topic;
  sessionId?: string | undefined;
  resident?: boolean;
  config?: BotConfig | undefined;
  provider?: ChatProvider | undefined;
}) {
  const [page, show] = useState<Page>("home");
  const [chosen, pick] = useState("");
  const [busy, lock] = useState(false);
  const [notice, notify] = useState("");
  const [error, fail] = useState("");
  const changed = useRef(false);
  const editingTopic = !topic && (page === "topic" || page === "system");
  const listTopics = editingTopic || !!chosen;
  const topics = useRead(async () => listTopics ? topicOptions() : [], String(listTopics));
  const topicId = topic?.id || chosen;
  const topicName = topic?.title || topics.value?.find(t => t.id === chosen)?.title;
  const needsFile = page === "topic" || page === "global" || page === "home";
  const fileTopic = page === "global" ? "" : topicId;
  const files = useRead(async () => {
    if (!role.available || !needsFile || (page === "topic" && !topicId)) return;
    return window.dashbear.chat.readSouls({ roleId: role.id, ...(fileTopic ? { topicId: fileTopic } : {}) });
  }, JSON.stringify([role.id, page, fileTopic, role.available]));
  const name = config?.bot.title || (resident && role.residentPage === "tasks" ? "任务助手" : role.name);
  function canLeave() {
    return !busy && (!changed.current || window.confirm("放弃尚未保存的修改？"));
  }
  function leaveSection() {
    if (!canLeave()) return false;
    changed.current = false;
    notify("");
    return true;
  }
  function navigate(next: Page, message = "") {
    changed.current = false;
    notify(message);
    fail("");
    show(next);
  }
  function dismiss() {
    if (!canLeave()) return;
    if (page !== "home") navigate("home");
    else close?.();
  }
  const editing = {
    busy, lock, dirty: (value: boolean) => { changed.current = value; },
    done: (message: string) => navigate("home", message),
  };
  function row(target: Page, icon: React.ReactNode, value?: string) {
    return <button type="button" data-role-page={target} className="db-profile-row" onClick={() => navigate(target)}>
      {icon}<span>{titles[target]}</span><small title={value}>{value}</small><ChevronRightIcon size={14} />
    </button>;
  }
  const file = page === "global" || page === "topic" ? files.value?.[page] : undefined;
  const overview = <>
    <div className="db-profile-intro">
      <RoleIcon icon={role.icon} size={40} />
      <div><strong>{name}</strong><small>{role.description}</small></div>
    </div>
    {role.reason && <p role="status">{role.reason}</p>}
    {notice && <p role="status">{notice}</p>}
    {config && <div className="db-profile-group">{row("bot", <CpuIcon />, providers[config.bot.provider])}</div>}
    {role.defaultInstructions && <div className="db-profile-group">
      {row("system", <ListChecksIcon />, sessionId ? "当前会话" : "按发送顺序查看")}
    </div>}
    {role.available && <section>
      <h3>个人偏好 · SOUL.md</h3>
      <div className="db-profile-group">
        {row("global", <OverviewIcon />, soulLabel(files.value?.global))}
        {row("topic", <FolderIcon />, topicId ? [topicName, soulLabel(files.value?.topic)].filter(Boolean).join(" · ") : "选择课题")}
      </div>
      {files.error && files.pending}
    </section>}
  </>;
  if (!close && page === "home") return <section className="db-profile db-role-general">{overview}</section>;

  const title = titles[page];
  return <dialog className="db-role-dialog db-profile" data-profile-page={page} aria-label={name + " · " + title}
    ref={el => { if (el && !el.open) el.showModal(); }}
    onCancel={e => { e.preventDefault(); dismiss(); }}>
    <div className="db-profile-bar">
      {page === "home" ? <SettingsIcon /> :
        <button className="db-profile-icon" aria-label="返回角色设置" disabled={busy} onClick={dismiss}><ArrowLeftIcon /></button>}
      <span>{name}</span><i>/</i><strong>{title}</strong>
      <button className="db-profile-icon" aria-label="关闭角色设置" disabled={busy} onClick={() => {
        if (canLeave()) { navigate("home"); close?.(); }
      }}><CloseIcon /></button>
    </div>
    <div key={page} className="db-profile-body">
      {page === "home" && overview}
      {page === "bot" && config && <form className="db-profile-form" onChange={() => editing.dirty(true)} onSubmit={async e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        lock(true);
        try {
          const next = await window.dashbear.chat.configureBot({
            topicId, title: String(data.get("title")), provider: data.get("provider") as ChatProvider,
          });
          config.update(next);
          editing.done("课题 Bot 设置已保存");
        } catch (e) { fail(String(e)); } finally { lock(false); }
      }}>
        <label>名称<input required disabled={busy} maxLength={160} name="title" defaultValue={config.bot.title} /></label>
        <label>新会话默认助手<select name="provider" disabled={busy} defaultValue={config.bot.provider}>
          {Object.entries(providers).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select></label>
        <small>默认助手只影响新会话。</small>
        {error && <p role="alert">{error}</p>}
        <footer><button className="db-btn db-btn-primary" disabled={busy}>保存</button></footer>
      </form>}
      {editingTopic && page === "topic" && <>
        {topics.pending}
        <select aria-label="选择课题" value={chosen} disabled={busy} onChange={e => {
          if (canLeave()) { editing.dirty(false); pick(e.target.value); }
        }}>
          <option value="">选择课题</option>
          {topics.value?.map(t => <option key={t.id} value={t.id}>{t.title} · {t.id.slice(-6)}</option>)}
        </select>
      </>}
      {page === "topic" && topic && <strong>{topic.title}</strong>}
      {(page === "global" || page === "topic") && <>
        {files.pending}
        {file && <SoulEditor key={file.path} file={file} scope={page} role={role} topicId={topicId}
          reload={files.reload} {...editing} />}
      </>}
      {page === "system" && <RoleSystem key={role.id} role={role} topicId={topicId} sessionId={sessionId}
        initial={provider} resident={resident} saved={saved} leave={leaveSection} {...editing}
        done={message => { editing.dirty(false); notify(message); }} notice={notice}>
        {topic ? <strong title={topic.title}>{topic.title}</strong> : <>
          {topics.error && topics.pending}
          <select aria-label="选择课题" value={chosen} disabled={busy} onChange={e => {
            if (leaveSection()) pick(e.target.value);
          }}>
            <option value="">全局配置</option>
            {topics.value?.map(t => <option key={t.id} value={t.id}>{t.title} · {t.id.slice(-6)}</option>)}
          </select>
        </>}
      </RoleSystem>}
    </div>
  </dialog>;
}
