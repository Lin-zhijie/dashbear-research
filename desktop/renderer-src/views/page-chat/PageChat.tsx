import React, { useEffect, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PageChatProps, PageMember } from "../../page-chat-types.js";
import { BrandMark, CloseIcon, PinIcon, SettingsIcon } from "../../icons.js";
import { RoleDialog, RoleIcon, useRead } from "../RoleUI.js";
import { SessionRoleSettings } from "../guidance/RoleRoot.js";
import { Messages } from "./Messages.js";
import { ChatWorkspace } from "./MessageContent.js";
import { useDiscussion, type Memory } from "./useDiscussion.js";
import { Drafts, draftKey, entryLabel, route, scopeKey, type Change } from "./state.js";
import "./page-chat.css";

// 页面切换可能卸载插件视图，只保留本窗口最近使用的定位和未发文字。
const places = new Map<string, Memory>();
function remember(key: string): Memory {
  const value = places.get(key) ?? { place: {}, drafts: new Drafts(), operations: new Map() };
  places.delete(key);
  places.set(key, value);
  if (places.size > 80) {
    for (const [scope, item] of places) {
      if (!item.pending && !item.drafts.unsaved && !item.operations.size) {
        places.delete(scope);
        break;
      }
    }
  }
  return value;
}

// 只在用户打开设置后按用途定位。没有常驻会话时仍可检查配置，不新建会话。
function PageSettings({ topicId, topicTitle, pageId, roleId, close }: PageChatProps & { close: () => void }) {
  const sessions = useRead(() => window.dashbear.chat.listBotSessions(topicId), topicId);
  if (!sessions.value) return <RoleDialog title="页面助手设置" close={close}>{sessions.pending}</RoleDialog>;
  const resident = pageId !== "files";
  const target = sessions.value.sessions.find(s => resident ? s.residentPage === pageId : s.role === "home");
  return <SessionRoleSettings topic={{ id: topicId, title: topicTitle || topicId }}
    roleId={roleId || (resident ? "general" : "core")} resident={resident}
    sessionId={target?.sessionId} provider={target?.provider} close={close} />;
}

export function PageChat(props: PageChatProps) {
  const [open, expand] = useState(!!props.originSessionId);
  const [settings, manage] = useState(false);
  const [docked, pin] = useState(!!props.originSessionId);
  useEffect(() => {
    if (props.originSessionId) {
      expand(true);
      pin(true);
    }
  }, [props.originSessionId]);
  const label = entryLabel(props.pageId, props.label);
  const scope = scopeKey(props);
  if (!props.visible) return null;
  if (!open) return (
    <div className="page-chat">
      <button className="pc-launch" aria-expanded={false} onClick={() => expand(true)}>
        <BrandMark size={19} /> <span className="pc-clip">{label}</span>
      </button>
    </div>
  );
  return (
    <aside className={"page-chat is-open" + (docked ? " is-docked" : "")} aria-label={label}>
      <div className="pc-row pc-head">
        <BrandMark size={20} /><strong className="pc-fill pc-clip">{label}</strong>
        {props.originSessionId && <button onClick={() => props.onOpenSession(props.originSessionId!)}>回原对话</button>}
        <button aria-label="页面助手设置" title={props.pageId === "files" ? "课题 Bot 指令设置" : "页面助手设置"}
          onClick={() => manage(true)}><SettingsIcon /></button>
        <button className="pc-pin" aria-label="固定到右侧" title={docked ? "取消固定" : "固定到右侧"} aria-pressed={docked}
          onClick={() => pin(!docked)}><PinIcon /></button>
        <button title="收起对话" aria-label="收起对话" onClick={() => expand(false)}><CloseIcon /></button>
      </div>
      {settings && createPortal(<PageSettings {...props} close={() => manage(false)} />, document.body)}
      <ChatWorkspace.Provider value={props.workspaceRoot}>
        <Discussion key={scope} scope={scope} {...props} />
      </ChatWorkspace.Provider>
    </aside>
  );
}

function Discussion({ scope, ...props }: PageChatProps & { scope: string }) {
  const [memory] = useState(() => remember(scope));
  const [menu, open] = useState<"history" | "people" | undefined>();
  const [consult, ask] = useState<PageMember>();
  const [share, attach] = useState(false);
  const [quote, include] = useState(memory.quote ?? true);
  const [, redraw] = useReducer(n => n + 1, 0);
  const { selection, ...object } = props.context;
  const quoted = consult ? share : quote;
  const context = quoted ? props.context : object;
  const { state, error, reload, change, busy, loadEarlier } = useDiscussion({ ...props, context }, memory);
  const action = useRef(act);
  action.current = act;
  const [run] = useState(() => (command: Change) => void action.current(command));
  const problem = error || state?.needsReview;
  const warning = problem && <div className="pc-warning" role="alert">{problem}
    <button disabled={busy} onClick={reload}>刷新记录</button>
  </div>;
  if (!state) return warning || <div className="pc-log pc-hint" role="status">正在读取讨论…</div>;
  const active = state.members.find(m => m.sessionId === state.activeId);
  const receiver = consult ? [...state.members, ...state.candidates].find(m => m.sessionId === consult.sessionId) ?? consult : active;
  const name = receiver?.title || state.defaultName;
  const draft = draftKey(props, state, consult?.sessionId);
  const text = memory.drafts.get(draft) || "";
  const queued = receiver?.status === "replying";
  const disabled = busy || !text.trim() || !!receiver?.archived || receiver?.status === "needs_you";
  const related = state.related.filter(item => item.discussionId !== state.discussionId);
  const recent = !state.discussionId && (!props.originSessionId || memory.place.local) && related[0];
  const candidates = state.candidates.filter(item => !state.members.some(m => m.sessionId === item.sessionId));
  const owned = !!active?.residentPage || (!props.originSessionId && !state.discussionId);
  async function act(command: Change, clear?: string) {
    if (await change(command, clear)) {
      open(undefined);
      ask(undefined);
    }
  }
  function send() {
    if (!disabled) void act(consult
      ? { action: "consult", targetId: consult.sessionId, text }
      : { action: queued ? "queue" : "send", text }, draft);
  }
  function person(m: PageMember, member: boolean) {
    const isActive = m.sessionId === state?.activeId;
    return (
      <div key={m.sessionId} className="pc-person">
        <div className="pc-row">
          <RoleIcon icon={m.roleIcon} size={18} />
          <span className="pc-clip pc-fill" title={m.title}>{m.title}</span>
          <small>{m.archived ? "已归档" : isActive ? "接话中" : m.status === "replying" ? "忙碌" : member ? "静默" : ""}</small>
        </div>
        <div className="pc-hint">{route(m)}</div>
        {m.provenance && <div className="pc-hint">{m.provenance}</div>}
        <div className="pc-row">
          {!isActive && !m.archived && <button disabled={busy}
            onClick={() => act({ action: member ? "switch" : "invite", targetId: m.sessionId })}>
            {member ? "切换接话" : "邀请接话"}
          </button>}
          {!isActive && !m.archived && !m.residentPage &&
            <button disabled={busy} onClick={() => { ask(m); attach(false); open(undefined); }}>私下问</button>}
          {!m.residentPage && <button onClick={() => props.onOpenSession(m.sessionId)}>看会话</button>}
          {member && !isActive && !m.residentPage && m.sessionId !== state?.members[0]?.sessionId && <button disabled={busy}
            onClick={() => act({ action: "remove", targetId: m.sessionId })}>移出</button>}
        </div>
      </div>
    );
  }
  return <>
    <div className="pc-row pc-actions">
      <button aria-pressed={menu === "history"} onClick={() => open(menu === "history" ? undefined : "history")}>
        {related.length ? "历史 · " + related.length : "历史"}
      </button>
      <button aria-pressed={menu === "people"} onClick={() => open(menu === "people" ? undefined : "people")}>
        {state.members.length > 1 ? "成员与邀请" : "找人"}
      </button>
      <span className="pc-fill" />
      <button disabled={busy} onClick={() => act({ action: "new" })}>
        {owned || props.pageId === "files" ? "另问" : "问本页助手"}
      </button>
    </div>
    {menu === "history" ? <div className="pc-menu">
      {!related.length && <p className="pc-hint">此处还没有其他讨论。</p>}
      {related.map(item => <button key={item.discussionId} disabled={busy} title={item.title}
        onClick={() => act({ action: "resume", discussionId: item.discussionId })}>
        <span className="pc-fill pc-clip">{item.title}</span>
        <small>{new Date(item.updatedAt).toLocaleDateString()}</small>
      </button>)}
    </div> : menu === "people" ? <div className="pc-menu">
      {state.members.map(m => person(m, true))}
      <p className="pc-hint">{candidates.length ? "邀请只切换下一句的接话人，不发送消息。私询可另写问题。" : "没有其他可邀请的会话。"}</p>
      {candidates.map(m => person(m, false))}
    </div> : <>
      {state.members.length > 1 && <div className="pc-row pc-members" role="group" aria-label="切换下一句的接话人">
        {state.members.map(m => <button key={m.sessionId} aria-pressed={m.sessionId === state.activeId}
          disabled={busy || m.archived} title={m.title} onClick={() => {
            if (m.sessionId !== state.activeId) void act({ action: "switch", targetId: m.sessionId });
          }}>
          <RoleIcon icon={m.roleIcon} size={16} /><span className="pc-clip">{m.title}</span>
        </button>)}
      </div>}
      {recent && <button className="pc-last" title={recent.title} disabled={busy}
        onClick={() => act({ action: "resume", discussionId: recent.discussionId })}>
        <span className="pc-clip">续聊 · {recent.title}</span>
      </button>}
      <Messages key={state.discussionId} loadEarlier={loadEarlier} topicId={props.topicId} state={state} busy={busy}
        reference={context.path || context.title} act={run} />
    </>}
    {warning}
    {!menu && <div className="pc-compose">
      <div className="pc-row">
        <strong className="pc-clip" title={name}>{consult ? "私下问 " : "给 "}{name}</strong>
        <span className="pc-clip pc-meta pc-fill" title={context.path || context.title}>· {context.title}</span>
        {consult && <button title="取消私询" onClick={() => ask(undefined)}><CloseIcon /></button>}
      </div>
      {receiver && <div className="pc-meta pc-clip" title={route(receiver)}>{route(receiver)}</div>}
      {memory.drafts.unsaved && <div className="pc-meta">本地存储不可用，草稿仅保留在本窗口。</div>}
      {context.detail && <div className="pc-meta pc-clip" title={context.detail}>{context.detail}</div>}
      {context.dirty && <div className="pc-meta">正文仅引用已保存版本</div>}
      {selection && <button className="pc-quote" disabled={busy} aria-pressed={quoted}
        onClick={() => { if (consult) attach(!share); else { memory.quote = !quote; include(!quote); } }}
        title={selection}>
        <span className="pc-clip">{quoted ? "选段 · " + selection : "附上选段"}</span>
        {quoted && <CloseIcon />}
      </button>}
      <textarea rows={2} readOnly={busy} value={text} aria-label={"给" + name + "的消息"}
        placeholder={queued ? "忙碌中，可留言等候…" : "输入问题，Shift + Enter 换行"}
        onChange={e => {
          memory.drafts.set(draft, e.target.value);
          redraw();
        }}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !e.repeat) {
            e.preventDefault();
            if (!queued) send();
          }
        }} />
      <div className="pc-row">
        <span className="pc-fill pc-meta">{receiver?.archived ? "已归档，可另问" :
          receiver?.status === "needs_you" ? "等待你处理" : queued ? "本轮结束后再发送" :
          receiver?.queuedCount ? "已留言 " + receiver.queuedCount : busy ? "正在处理…" : ""}</span>
        {receiver?.status === "needs_you" && !receiver.residentPage &&
          <button onClick={() => props.onOpenSession(receiver.sessionId)}>去原会话处理</button>}
        <button className="pc-send" disabled={disabled} onClick={send}>{queued ? consult ? "私询留言" : "留言" : consult ? "发送私询" : "发送"}</button>
      </div>
    </div>}
  </>;
}
