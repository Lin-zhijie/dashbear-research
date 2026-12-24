import React, { Suspense, useEffect, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatBot, ChatSelection, ChatSession } from "../../chat-types.js";
import type { PageChatProps, PageMember } from "../../page-chat-types.js";
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  BrandMark,
  ChevronDownIcon,
  CloseIcon,
  FileTextIcon,
  HistoryIcon,
  SettingsIcon,
  SparklesIcon,
  UsersIcon,
} from "../../icons.js";
import { RoleDialog, RoleIcon, useRead } from "../RoleUI.js";
import { ToolIcon } from "../ToolIcon.js";
import { SessionRoleSettings } from "../guidance/RoleRoot.js";
import { PermissionPicker } from "../sessions/PermissionPicker.js";
import { providers } from "../sessions/logic.js";
import { effortLabel, reroutes } from "../sessions/modelChoices.js";
import { Messages } from "./Messages.js";
import { ChatWorkspace } from "./MessageContent.js";
import { useDiscussion } from "./useDiscussion.js";
import { remember } from "./memory.js";
import { draftKey, entryLabel, route, scopeKey, type Change } from "./state.js";
import "../sessions/chat.css";
import "./page-chat.css";

const ModelPicker = React.lazy(() =>
  import("../sessions/ModelPicker.js").then((m) => ({ default: m.ModelPicker })),
);

interface DomainProfile {
  tagline: string;
  starters: string[];
}

function domainProfile(pageId: string): DomainProfile {
  if (pageId === "plugin:diagram") {
    return {
      tagline: "梳理结构、优化版式配色，交付可编辑的科研图示",
      starters: [
        "检查当前图的对齐、留白与配色规范",
        "帮我优化这张图的信息层级并给出新方案",
        "基于当前研究内容起草一版系统架构图",
      ],
    };
  }
  if (pageId === "plugin:literature") {
    return {
      tagline: "检索文献、核验出处与精读整理，守住每一条引文依据",
      starters: [
        "梳理当前课题文献库的核心脉络与研究空白",
        "检查当前文献中还缺哪些关键对比基线",
        "总结这篇论文的方法创新点与局限",
      ],
    };
  }
  if (pageId === "plugin:news") {
    return {
      tagline: "追踪前沿线索、交叉核实信源，凝练高信噪比动态",
      starters: [
        "汇总当前关注方向最值得留意的最新进展",
        "检查当前信源配置和待消化的读者反馈",
        "按优先级整理下一期采编提纲",
      ],
    };
  }
  return {
    tagline: "围绕当前材料直接讨论、推敲细节或核验依据",
    starters: [
      "概括当前内容的核心要点",
      "指出这里可能存在的逻辑漏洞或缺失依据",
    ],
  };
}

function modelLabelKey(s: Pick<ChatSession, "provider" | "model" | "profileId">) {
  return `dashbear.modelLabel:${s.provider}:${s.profileId || ""}:${s.model || ""}`;
}

function displayModel(s: Pick<ChatSession, "provider" | "model" | "profileId">): string {
  if (!s.model) return providers[s.provider] || "默认模型";
  try {
    const cached = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(modelLabelKey(s)) : null;
    if (cached) return cached;
  } catch {}
  return s.model;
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
  if (!props.visible) return null;
  const scope = scopeKey(props);
  return <section className="page-chat" aria-label={entryLabel(props.pageId, props.label)}>
    <ChatWorkspace.Provider value={props.workspaceRoot}>
      <Discussion key={scope} scope={scope} {...props} />
    </ChatWorkspace.Provider>
  </section>;
}

function Discussion({ scope, ...props }: PageChatProps & { scope: string }) {
  const [memory] = useState(() => remember(scope));
  const [menu, open] = useState<"history" | "people" | undefined>();
  const consult = memory.consult;
  const [settings, manage] = useState(false);
  const [picking, setPicking] = useState(false);
  const [configuring, setConfiguring] = useState(false);
  const [configError, setConfigError] = useState("");
  const [residentInfo, setResidentInfo] = useState<{ bot?: ChatBot; session?: ChatSession }>({});
  const [quote, include] = useState<{ text: string; receiver: string | undefined }>();
  const [, redraw] = useReducer(n => n + 1, 0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composeWrapRef = useRef<HTMLDivElement>(null);
  const { selection, ...object } = props.context;
  const quoted = !!selection && quote?.text === selection && quote.receiver === consult?.sessionId;
  const context = quoted ? props.context : object;
  const { state, preview, error, reload, change, busy, loadEarlier } = useDiscussion({ ...props, context }, memory);
  const action = useRef(act);
  action.current = act;
  const [run] = useState(() => (command: Change) => void action.current(command));

  // 只读读取当前课题 Bot 默认配置与本页已存在的常驻专家会话（绝不新建会话或唤醒模型），并订阅配置变更。
  useEffect(() => {
    if (!props.visible || typeof window === "undefined" || !window.dashbear?.chat) return;
    let alive = true;
    const chatApi = window.dashbear.chat;
    void chatApi.listBotSessions(props.topicId).then(({ bot, sessions }) => {
      if (!alive) return;
      const found = sessions.find((s) => s.residentPage === props.pageId);
      setResidentInfo({ bot, session: found });
    }).catch(() => {});
    const dispose = chatApi.onSessionChanged((s) => {
      if (!alive || s.topicId !== props.topicId) return;
      if (s.residentPage === props.pageId) {
        setResidentInfo((prev) => ({ ...prev, session: s }));
      }
    });
    return () => {
      alive = false;
      dispose();
    };
  }, [props.visible, props.topicId, props.pageId]);

  // 点击模型选择器外部或按 Esc 时关闭弹窗
  useEffect(() => {
    if (!picking) return;
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Node && !composeWrapRef.current?.contains(e.target)) setPicking(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicking(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [picking]);

  const problem = configError || error || state?.needsReview;
  const warning = problem && <div className="pc-warning" role="alert">
    <span>{problem}</span>
    <button type="button" disabled={busy} onClick={() => { setConfigError(""); reload(); }}>刷新</button>
  </div>;
  const related = state?.related.filter(item => item.discussionId !== state.discussionId) ?? [];
  const autoResumed = useRef<string | undefined>(undefined);
  // 同一对象不制造“新开分段”错觉：重启或重返时若已有讨论记录，自动接续最近一条连续对话。
  useEffect(() => {
    if (!state || state.discussionId || busy || !related[0]) return;
    const targetId = related[0].discussionId;
    if (autoResumed.current === targetId) return;
    autoResumed.current = targetId;
    void action.current({ action: "resume", discussionId: targetId });
  }, [state, busy, related[0]?.discussionId]);
  if (!state) return warning || <div className="pc-loading" role="status">正在读取讨论…</div>;

  const active = state.members.find(m => m.sessionId === state.activeId);
  const available = consult && [...state.members, ...state.candidates].find(m => m.sessionId === consult.sessionId);
  const receiver = consult ? available ?? consult : active;
  const name = receiver?.title || state.defaultName;
  const draft = draftKey(props, state, consult?.sessionId);
  const text = memory.drafts.get(draft) || "";
  const queued = receiver?.status === "replying";
  const unavailable = !!consult && !available;
  const disabled = busy || unavailable || !text.trim() || !!receiver?.archived || receiver?.status === "needs_you";
  const candidates = state.candidates.filter(item => !state.members.some(m => m.sessionId === item.sessionId));
  const isSpecificObject = !!context.key && context.key !== "@page";
  const profile = domainProfile(props.pageId);

  // 当前可配置模型与权限的目标会话：优先实际接话成员，否则本页常驻专家，尚未建会话前则以课题 Bot 默认值展示。
  const realSession: ChatSession | undefined = receiver ?? residentInfo.session;
  const effectiveSession: ChatSession | undefined = realSession ?? (residentInfo.bot ? {
    topicId: props.topicId,
    sessionId: "",
    role: "subchat",
    title: name,
    provider: residentInfo.bot.provider,
    model: residentInfo.bot.model,
    effort: residentInfo.bot.effort,
    profileId: residentInfo.bot.profileId,
    permission: residentInfo.bot.permission,
    workMode: residentInfo.bot.workMode,
    status: "idle",
    archived: false,
    updatedAt: 0,
    unread: 0,
    seq: 0,
    preview: "",
    generation: 0,
    residentPage: props.pageId,
  } : undefined);
  const canConfigure = !!effectiveSession && !busy && !configuring && !unavailable && !realSession?.archived &&
    (!realSession || (realSession.status === "idle" && !realSession.queuedCount));
  // 尚未建立常驻专家会话时，模型目录只读查询借用本课题已存在的主聊天范围，绝不提前创建专家会话。
  const pickerSession: ChatSession | undefined = effectiveSession
    ? (effectiveSession.sessionId
      ? effectiveSession
      : residentInfo.bot?.homeChatId
        ? { ...effectiveSession, sessionId: residentInfo.bot.homeChatId }
        : effectiveSession)
    : undefined;
  const modelText = effectiveSession ? displayModel(effectiveSession) : "";

  async function configureOption(next: Partial<ChatSelection>, _group?: string, modelLabel?: string) {
    if (!effectiveSession || !window.dashbear?.chat) return;
    setConfiguring(true);
    setConfigError("");
    setPicking(false);
    try {
      let targetId = realSession?.sessionId;
      if (!targetId) {
        const opened = await window.dashbear.chat.openResident({ topicId: props.topicId, pageId: props.pageId });
        targetId = opened.sessionId;
        setResidentInfo((prev) => ({ ...prev, session: opened }));
      }
      if (!targetId) throw Error("当前页面未找到可配置的常驻会话");
      const updated = await window.dashbear.chat.setOption({
        topicId: props.topicId,
        sessionId: targetId,
        ...next,
        confirmRoute: true,
        handoff: true,
      });
      if (updated && updated.residentPage === props.pageId) {
        setResidentInfo((prev) => ({ ...prev, session: updated }));
      }
      if (modelLabel) {
        try { sessionStorage.setItem(modelLabelKey({ ...effectiveSession, ...next }), modelLabel); } catch {}
      }
      if (state?.discussionId) reload();
    } catch (e) {
      setConfigError(e instanceof Error ? e.message : String(e));
    } finally {
      setConfiguring(false);
    }
  }

  async function act(command: Change, clear?: string) {
    if (await change(command, clear)) {
      open(undefined);
      delete memory.consult;
      redraw();
      include(undefined);
    }
  }
  function send() {
    if (!disabled) void act(consult
      ? { action: "consult", targetId: consult.sessionId, text }
      : { action: queued ? "queue" : "send", text }, draft);
  }
  function fillStarter(prompt: string) {
    memory.drafts.set(draft, prompt);
    redraw();
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  function person(m: PageMember, member: boolean) {
    const isActive = m.sessionId === state?.activeId;
    const stateTag = m.archived
      ? { text: "已归档", cls: "" }
      : isActive
        ? { text: "接话中", cls: "is-live" }
        : m.status === "replying"
          ? { text: "忙碌", cls: "is-warn" }
          : member
            ? { text: "静默", cls: "" }
            : null;
    return (
      <div key={m.sessionId} className={`pc-person-card ${isActive ? "is-active" : ""}`}>
        <div className="pc-person-top">
          <div className="pc-person-id" title={route(m)}>
            <RoleIcon icon={m.roleIcon} size={22} />
            <div className="pc-person-info">
              <span className="pc-person-name pc-clip" title={m.title}>{m.title}</span>
              {m.provenance && <span className="pc-person-sub pc-clip">{m.provenance}</span>}
            </div>
          </div>
          {stateTag && <span className={`pc-status-pill ${stateTag.cls}`}>{stateTag.text}</span>}
        </div>
        <div className="pc-person-ops">
          {!isActive && !m.archived && <button type="button" className="pc-pill-btn is-primary" disabled={busy}
            onClick={() => act({ action: member ? "switch" : "invite", targetId: m.sessionId })}>
            {member ? "切换接话" : "邀请加入"}
          </button>}
          {!isActive && !m.archived && !m.residentPage &&
            <button type="button" className="pc-pill-btn" disabled={busy}
              onClick={() => { memory.consult = m; include(undefined); open(undefined); }}>私下问</button>}
          {!m.residentPage && <button type="button" className="pc-pill-btn"
            onClick={() => props.onOpenSession(m.sessionId)}>看会话</button>}
          {member && !isActive && !m.residentPage && m.sessionId !== state?.members[0]?.sessionId &&
            <button type="button" className="pc-pill-btn is-danger" disabled={busy}
              onClick={() => act({ action: "remove", targetId: m.sessionId })}>移出</button>}
        </div>
      </div>
    );
  }

  const emptyHero = (
    <div className="pc-empty">
      <div className="pc-empty-aura">
        {receiver ? <RoleIcon icon={receiver.roleIcon} name={receiver.roleName} size={42} /> : <BrandMark size={42} />}
      </div>
      <strong className="pc-empty-name">{name}</strong>
      <p className="pc-empty-desc">{profile.tagline}</p>
      <div className="pc-starters">
        {profile.starters.map((prompt) => (
          <button key={prompt} type="button" className="pc-starter" disabled={busy} onClick={() => fillStarter(prompt)}>
            <SparklesIcon size={13} />
            <span>{prompt}</span>
          </button>
        ))}
      </div>
    </div>
  );

  return <>
    <header className="pc-head">
      <div className="pc-head-id">
        <div className="pc-avatar-wrap">
          {receiver ? <RoleIcon icon={receiver.roleIcon} name={receiver.roleName} size={24} /> : <BrandMark size={24} />}
          {receiver?.status === "replying" && <span className="pc-avatar-dot is-live" title="思考回复中" />}
          {receiver?.status === "needs_you" && <span className="pc-avatar-dot is-warn" title="等待你的确认" />}
        </div>
        <strong className="pc-head-name pc-clip" title={name}>{name}</strong>
      </div>
      <div className="pc-head-actions">
        {related.length > 0 && (
          <button
            type="button"
            className="pc-icon-btn"
            aria-label="更早记录"
            aria-pressed={menu === "history"}
            title={`更早记录（${related.length}）`}
            onClick={() => open(menu === "history" ? undefined : "history")}
          >
            <HistoryIcon size={15} />
            <span className="pc-icon-badge">{related.length}</span>
          </button>
        )}
        <button
          type="button"
          className="pc-icon-btn"
          aria-label={state.members.length > 1 ? "成员与邀请" : "找人协作"}
          aria-pressed={menu === "people"}
          title={state.members.length > 1 ? `协作中（${state.members.length} 位）` : "找人协作"}
          onClick={() => open(menu === "people" ? undefined : "people")}
        >
          <UsersIcon size={15} />
          {state.members.length > 1 && <span className="pc-icon-badge">{state.members.length}</span>}
        </button>
        <button
          type="button"
          className="pc-icon-btn"
          aria-label="页面助手设置"
          title={name + " · 设置"}
          onClick={() => manage(true)}
        >
          <SettingsIcon size={15} />
        </button>
      </div>
    </header>

    {settings && createPortal(receiver ? <SessionRoleSettings topic={{ id: props.topicId, title: props.topicTitle || props.topicId }}
      sessionId={receiver.sessionId}
      roleId={receiver.role === "home" ? "core" : receiver.roleId || (receiver.residentPage && props.roleId) || "general"}
      provider={receiver.provider} resident={!!receiver.residentPage} close={() => manage(false)} />
      : <PageSettings {...props} close={() => manage(false)} />, document.body)}

    {menu === "history" ? (
      <div className="pc-drawer">
        <div className="pc-drawer-head">
          <strong>历史讨论</strong>
          <button type="button" className="pc-drawer-back" onClick={() => open(undefined)}>
            <ArrowLeftIcon size={13} />返回
          </button>
        </div>
        <div className="pc-drawer-body">
          {!related.length ? (
            <div className="pc-drawer-empty">
              <HistoryIcon size={22} />
              <span>当前对象还没有历史讨论记录</span>
            </div>
          ) : (
            related.map(item => (
              <button key={item.discussionId} type="button" className="pc-history-card" disabled={busy} title={item.title}
                onClick={() => act({ action: "resume", discussionId: item.discussionId })}>
                <span className="pc-history-title pc-clip">{item.title}</span>
                <span className="pc-history-date">{new Date(item.updatedAt).toLocaleDateString()}</span>
              </button>
            ))
          )}
        </div>
      </div>
    ) : menu === "people" ? (
      <div className="pc-drawer">
        <div className="pc-drawer-head">
          <strong>成员与协作</strong>
          <button type="button" className="pc-drawer-back" onClick={() => open(undefined)}>
            <ArrowLeftIcon size={13} />返回
          </button>
        </div>
        <div className="pc-drawer-body">
          {state.members.length > 0 && (
            <div className="pc-drawer-group">
              <div className="pc-drawer-label">当前成员</div>
              {state.members.map(m => person(m, true))}
            </div>
          )}
          <div className="pc-drawer-group">
            <div className="pc-drawer-label">可邀请的课题会话</div>
            {candidates.length === 0 ? (
              <div className="pc-drawer-empty">
                <UsersIcon size={22} />
                <span>暂无其他可邀请的课题会话</span>
              </div>
            ) : (
              candidates.map(m => person(m, false))
            )}
          </div>
        </div>
      </div>
    ) : <>
      {state.members.length > 1 && <div className="pc-members" role="group" aria-label="切换下一句的接话人">
        {state.members.map(m => <button key={m.sessionId} type="button" className="pc-member-chip"
          aria-pressed={m.sessionId === state.activeId}
          disabled={busy || m.archived} title={m.title} onClick={() => {
            if (m.sessionId !== state.activeId) void act({ action: "switch", targetId: m.sessionId });
          }}>
          <RoleIcon icon={m.roleIcon} size={15} /><span className="pc-clip">{m.title}</span>
        </button>)}
      </div>}
      <Messages
        key={state.discussionId}
        loadEarlier={loadEarlier}
        topicId={props.topicId}
        state={state}
        busy={busy}
        preview={preview}
        reference={context.path || context.title}
        emptySlot={emptyHero}
        act={run}
      />
    </>}

    {warning}

    {!menu && (
      <div className="pc-compose-wrap" ref={composeWrapRef}>
        {picking && pickerSession && (
          <div className="bc-popup pc-model-popup" role="dialog" aria-label="选择模型和智能体" data-menu="model">
            <Suspense fallback={<div className="pc-loading">正在读取模型目录…</div>}>
              <ModelPicker
                session={pickerSession}
                workspaceRoot={props.workspaceRoot}
                configure={configureOption}
                close={() => setPicking(false)}
                focusEffort={false}
              />
            </Suspense>
          </div>
        )}
        {(consult || isSpecificObject || selection) && (
          <div className="pc-context-strip">
            {consult && (
              <span className="pc-ctx-pill is-consult">
                <span>私询 · {consult.title}</span>
                <button type="button" title="取消私询" aria-label="取消私询"
                  onClick={() => { delete memory.consult; redraw(); include(undefined); }}>
                  <CloseIcon size={11} />
                </button>
              </span>
            )}
            {isSpecificObject && (
              <span className="pc-ctx-pill" title={context.path || context.title}>
                <FileTextIcon size={12} />
                <span className="pc-clip">{context.title}</span>
                {context.dirty && <span className="pc-ctx-dirty" title="仅引用已保存版本" />}
              </span>
            )}
            {selection && (
              <button type="button" className={`pc-ctx-pill is-action ${quoted ? "is-quoted" : ""}`}
                disabled={busy} aria-pressed={quoted}
                onClick={() => include(quoted ? undefined : { text: selection, receiver: consult?.sessionId })}
                title={selection}>
                <span className="pc-clip">{quoted ? "已附选段 · " + selection : "＋ 附上选段"}</span>
                {quoted && <CloseIcon size={11} />}
              </button>
            )}
          </div>
        )}
        <div className="pc-compose">
          <textarea
            ref={textareaRef}
            rows={2}
            readOnly={busy}
            value={text}
            aria-label={"给" + name + "的消息"}
            placeholder={queued ? "忙碌中，输入可排队留言…" : consult ? `私下问 ${consult.title}…` : `向 ${name} 提问，Shift + Enter 换行`}
            onChange={e => {
              memory.drafts.set(draft, e.target.value);
              redraw();
            }}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !e.repeat) {
                e.preventDefault();
                if (!queued) send();
              }
            }}
          />
          <div className="pc-compose-foot">
            <div className="pc-compose-controls">
              {effectiveSession?.provider === "codex" && (
                <PermissionPicker
                  value={effectiveSession.permission}
                  disabled={!canConfigure}
                  onOpen={() => setPicking(false)}
                  onChange={(permission) => void configureOption({ permission })}
                />
              )}
              {effectiveSession && (
                <button
                  type="button"
                  className={`pc-model-btn ${picking ? "is-open" : ""}`}
                  aria-label="选择模型"
                  aria-expanded={picking}
                  aria-haspopup="dialog"
                  disabled={!canConfigure}
                  title={[
                    providers[effectiveSession.provider],
                    effectiveSession.model ? modelText : "默认模型",
                    effectiveSession.effort && effortLabel(effectiveSession.effort),
                  ].filter(Boolean).join(" · ")}
                  onMouseEnter={() => {
                    if (!pickerSession?.sessionId) return;
                    void import("../sessions/ModelPicker.js").then((m) => m.prefetchModelPicker(pickerSession, props.workspaceRoot)).catch(() => {});
                  }}
                  onClick={() => setPicking((v) => !v)}
                >
                  <ToolIcon kind={effectiveSession.provider} />
                  <span className="pc-clip">{modelText}</span>
                  {effectiveSession.effort && <small>{effortLabel(effectiveSession.effort)}</small>}
                  <ChevronDownIcon size={12} />
                </button>
              )}
              {(unavailable || receiver?.archived || receiver?.status === "needs_you" || queued || receiver?.queuedCount || memory.drafts.unsaved) && (
                <span className="pc-meta pc-clip">
                  {unavailable ? "私询不可用" : receiver?.archived ? "已归档" :
                    receiver?.status === "needs_you" ? "待确认" : queued ? "本轮后发" :
                    receiver?.queuedCount ? `排队 ${receiver.queuedCount}` :
                    memory.drafts.unsaved ? "仅本窗草稿" : ""}
                </span>
              )}
              {receiver?.status === "needs_you" && !receiver.residentPage && (
                <button type="button" className="pc-inline-link" onClick={() => props.onOpenSession(receiver.sessionId)}>
                  去处理
                </button>
              )}
            </div>
            <button
              type="button"
              className={`pc-send-circle ${!disabled ? "is-ready" : ""}`}
              disabled={disabled}
              aria-label={queued ? (consult ? "私询留言" : "留言") : (consult ? "发送私询" : "发送")}
              title={queued ? "排队留言" : "发送 (Enter)"}
              onClick={send}
            >
              <ArrowUpIcon size={15} />
            </button>
          </div>
        </div>
      </div>
    )}
  </>;
}
