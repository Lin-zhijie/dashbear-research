import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon, SettingsIcon, TerminalIcon } from "../../icons.js";
import type { ChatSession, ChatBot, ChatSelection } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import { status, displaySession, sortedSessions, mergeSessions, upsert, scopeOf, globalSession } from "./logic.js";
import { ChatNavigation } from "./ChatNavigation.js";
import { useReading } from "../../annotations/Annotations.js";
import { TaskContext } from "./ChildTasks.js";
import { SessionMenu } from "../SessionMenu.js";
import { ChatWorkspace } from "../page-chat/MessageContent.js";
import { stillOpen, useSidebar } from "../page-chat/sidebar.js";
import { SessionCaption } from "./SessionCaption.js";
import "./chat.css";
import { SessionRoleSettings } from "../guidance/RoleRoot.js";
import { RoleIcon } from "../RoleUI.js";
import { RoleActions, workspaceLabel, type NewChat } from "./RoleActions.js";
import { CreateChild, WorkspaceDialog } from "./RoleSessions.js";
import { forgetHistory } from "./recentHistory.js";

const loadConversation = () => import("./Conversation.js");
const Conversation = React.lazy(loadConversation);
const chat = window.dashbear.chat;

export type Actions = {
  select: (id: string, anchor?: string) => Promise<void>;
  create: (selection?: Partial<ChatSelection>) => Promise<void>;
  fail: (e: unknown) => void;
};

type Target = { sessionId: string; messageId?: string };

export default function Workbench({
  openHomeRequest,
  topic,
  terminal,
  target,
  openRun,
  stage,
  sidebarCollapsed,
  active,
  legacy,
  activate,
  notify,
  syncPending,
}: {
  openHomeRequest: number;
  openRun: (id: string) => void;
  target?: Target;
  topic: TopicRecord;
  stage: HTMLDivElement | null;
  sidebarCollapsed: boolean;
  active: boolean;
  legacy: boolean;
  terminal: () => void;
  activate: () => void;
  notify: (message: string, error?: boolean) => void;
  syncPending: (rows: ChatSession[]) => void;
}) {
  const topicId = topic.id;
  const [targetTask, openTask] = useState<{ sessionId: string; card?: string }>();
  const [bot, setBot] = useState<ChatBot>();
  const [items, setItems] = useState<ChatSession[]>([]);
  const sidebar = useSidebar();
  // 全屏和右栏复用唯一的正文挂载点。借用侧栏不改变主导航的选中记录。
  const slot = !active && sidebar?.slot?.topicId === topicId ? sidebar.slot : undefined;
  const [selectedId, pick] = useState(target?.sessionId || "");
  const id = slot?.sessionId ?? selectedId;
  const wantsHome = useRef(false);
  const [anchor, locate] = useState<string>();
  const [pendingJump, jump] = useState<Target>();
  const [error, setError] = useState("");
  const [retry, reload] = useState(0);
  const [settings, manage] = useState(false);
  const [creating, begin] = useState<NewChat>();
  const [workspace, manageFiles] = useState("");
  const [returned, deliver] = useState<string>();
  const [menu, show] = useState<HTMLButtonElement>();
  const dismiss = useCallback(() => show(undefined), []);
  const version = useRef(0);
  const visible = active && !legacy;
  // 首次直接进入会话页时，正文模块和摘要并行加载。隐藏页不预取聊天。
  useEffect(() => {
    if (!bot && (visible || slot)) void loadConversation().catch(() => {});
  }, [bot, visible, !!slot]);
  const reading = useReading();
  const fail = (e: unknown) => {
    const text = e instanceof Error ? e.message : String(e);
    if (visible) setError(text);
    else notify(text, true);
  };

  // 一级导航只持有当前课题的摘要。消息订阅和草稿编辑器随正文一起挂载、卸载。
  useEffect(() => {
    let live = true;
    const dispose = chat.onSessionChanged((s) => {
      if (!live || s.topicId !== topicId || !globalSession(s)) return;
      if (s.archived) forgetHistory(s);
      setItems((old) => upsert(old, s));
    });
    void chat
      .listBotSessions(topicId)
      .then(({ bot, sessions: all }) => {
        if (!live) return;
        const sessions = all.filter(globalSession);
        setBot(bot);
        setItems((old) => mergeSessions(sessions, old));
        const requestedHome = wantsHome.current;
        pick(
          (current) =>
            (requestedHome && bot.homeChatId) ||
            current ||
            sessions.find((s) => s.sessionId === bot.selectedSessionId && s.role !== "worker" && !s.archived)
              ?.sessionId ||
            bot.homeChatId,
        );
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
      dispose();
    };
  }, [topicId, retry]);

  // 仅为首次列表补齐待答数。后续增量由 App 的跨课题订阅按单行维护。
  useEffect(() => {
    if (bot) syncPending(items);
  }, [bot?.homeChatId, syncPending]);

  useLayoutEffect(() => {
    if (!visible) {
      dismiss();
      manage(false);
      begin(undefined);
      manageFiles("");
      deliver(undefined);
      jump(undefined);
      locate(undefined);
      version.current++;
    }
  }, [visible, dismiss, slot?.sessionId, slot?.host]);
  useLayoutEffect(
    () => () => {
      version.current++;
    },
    [],
  );

  const rows = useMemo(
    () => (bot ? sortedSessions(items, bot.homeChatId).map((s) => displaySession(s, bot)) : []),
    [items, bot],
  );
  const selected = rows.find((s) => s.topicId === topicId && s.sessionId === id && !s.archived && s.role !== "worker");
  const title = selected?.title;
  const homeSession = rows.find((s) => s.sessionId === bot?.homeChatId);

  async function select(sessionId: string, at?: string, pending?: Target, fromLink = false) {
    const known = items.find((x) => x.sessionId === sessionId);
    const archived = known?.archived;
    if (fromLink && archived) {
      ++version.current;
      pick("");
      setError("会话已归档，请从会话列表手动恢复。");
      return;
    }
    if (at && archived && !window.confirm("来源已归档，恢复后查看？")) return;
    const ticket = ++version.current;
    try {
      if (archived) {
        const restored = await chat.restoreSession({ topicId, sessionId });
        setItems((old) => upsert(old, restored));
      }
      if (ticket !== version.current) return;
      const result = chat.selectSession({ topicId, sessionId });
      // 先切到已知目标，避免进入模块时短暂订阅上一次打开的聊天。
      pick(sessionId);
      locate(at);
      jump(pending);
      openTask(undefined);
      setError("");
      const s = await result;
      if (ticket === version.current && s.seq !== known?.seq) setItems((old) => upsert(old, s));
    } catch (e) {
      if (ticket === version.current) {
        // 链接失效时不能把输入框悄悄交回上一位收件人。
        pick(fromLink ? "" : selectedId);
        jump(undefined);
        locate(undefined);
        fail(e);
      }
    }
  }

  useLayoutEffect(() => {
    if (!target) return;
    wantsHome.current = false;
    if (bot) void select(target.sessionId, target.messageId, target.messageId ? undefined : target, true);
    else pick(target.sessionId);
  }, [target, bot?.homeChatId]);

  // 从导航打开主聊天与点击待答是两条独立路径，不能用最近选中项替代主指针。
  function home() {
    if (bot) void select(bot.homeChatId, undefined, { sessionId: bot.homeChatId });
    else wantsHome.current = true;
    activate();
  }
  // 选文提问只定位到本课题的主聊天，保留原来打开的子会话及其草稿。
  const handledRequest = useRef(0);
  useLayoutEffect(() => {
    if (openHomeRequest === handledRequest.current) return;
    handledRequest.current = openHomeRequest;
    home();
  }, [openHomeRequest]);
  useLayoutEffect(() => {
    if (wantsHome.current && bot) {
      wantsHome.current = false;
      if (visible) void select(bot.homeChatId);
    }
  }, [bot?.homeChatId]);

  function start(input: NewChat) {
    if (!visible && !slot) activate();
    begin(input);
  }

  async function create(selection?: Partial<ChatSelection>) {
    start({
      selection,
      roleId: selection?.provider && selected?.role === "subchat" ? selected.roleId : undefined,
    });
  }

  async function archive(s: ChatSession) {
    const ticket = version.current;
    try {
      await chat.archiveSession(scopeOf(s));
      if (visible && ticket === version.current && selectedId === s.sessionId && bot) await select(bot.homeChatId);
    } catch (e) {
      fail(e);
    }
  }

  function open(s: ChatSession) {
    if (s.archived && !visible) pick("");
    void select(s.sessionId, undefined, s.pendingCount ? { sessionId: s.sessionId } : undefined);
    if (!visible) activate();
  }
  const destination = visible && stage?.dataset.sessionTopic === topicId ? stage : slot?.host;
  const navigate = slot ? async (next: string, at?: string) => {
    if (stillOpen(slot)) slot.open(next, at);
  } : select;
  return (
    <>
      <ChatNavigation
        bot={bot}
        rows={rows}
        current={visible ? id : undefined}
        legacy={legacy}
        annotations={reading.notes.length}
        hidden={sidebarCollapsed}
        home={home}
        open={open}
        create={() => void create()}
        archive={archive}
        fail={fail}
      />
      {destination &&
        createPortal(
          <section className="bc" data-sidebar={slot ? true : undefined} aria-label={slot ? "会话" : "课题 Bot 工作台"}>
            {creating && bot && homeSession && (
              <CreateChild
                key={topicId}
                home={homeSession}
                bot={bot}
                input={creating}
                close={() => begin(undefined)}
                created={(session) => {
                  begin(undefined);
                  setItems((old) => upsert(old, session));
                  void navigate(session.sessionId);
                }}
              />
            )}
            {workspace && workspace === selected?.sessionId && (
              <WorkspaceDialog
                key={selected.sessionId}
                session={selected}
                close={() => manageFiles("")}
                openRun={openRun}
                saved={(next) => setItems((old) => upsert(old, next))}
              />
            )}
            {settings && bot && selected && (
              <SessionRoleSettings
                key={selected.sessionId}
                sessionId={selected.sessionId}
                topic={topic}
                roleId={selected.role === "home" ? "core" : selected.roleId || "general"}
                provider={selected.provider}
                config={selected.role === "home" ? { bot, update: setBot } : undefined}
                close={() => manage(false)}
              />
            )}
            <div className="bc-main">
              {slot ? selected && <SessionCaption slot={slot} session={selected}
                previous={rows.find(s => s.sessionId === slot.pinned)} settings={() => manage(true)} />
              : <div className="bc-head">
                {selected && <RoleIcon icon={selected.roleIcon} name={selected.roleName} size={26} />}
                <strong title={title}>{title || topic.title}</strong>
                {selected && selected.role !== "worker" && (
                  <button
                    className="bc-settings"
                    title={selected.role === "home" ? "管理课题 Bot" : "角色设置"}
                    aria-label={selected.role === "home" ? "管理课题 Bot" : "角色设置"}
                    disabled={!bot}
                    onClick={() => manage(true)}
                  >
                    <SettingsIcon size={15} />
                  </button>
                )}
                {selected && selected.status !== "idle" && (
                  <span className="bc-state">
                    <span className="bc-dot" data-state={selected.status} />
                    {status(selected)}
                  </span>
                )}
                <span className="bc-spacer" />
                {sidebarCollapsed && bot && (
                  <button
                    className="bc-plus"
                    aria-label="新建子会话"
                    title="新建子会话"
                    onClick={() => void create()}
                  >
                    ＋
                  </button>
                )}
                {selected?.role === "subchat" && (
                  <button className="bc-workspace" title={workspaceLabel(selected)} onClick={() => manageFiles(id)}>
                    工作区
                  </button>
                )}
                {selected && (
                  <button aria-label="查看子任务记录" onClick={() => openTask({ sessionId: id })}>
                    子任务
                  </button>
                )}
                <button
                  aria-label="更多会话操作"
                  title="更多会话操作"
                  aria-expanded={!!menu}
                  onClick={(e) => show(menu ? undefined : e.currentTarget)}
                >
                  ···
                </button>
                {menu && (
                  <SessionMenu anchor={menu} close={dismiss}>
                    {selected?.role === "home" && (
                      <button onClick={() => start({ task: "" })}>委派专家…</button>
                    )}
                    <button className="bc-legacy" title="独立终端，不接续本次对话" onClick={terminal}>
                      <TerminalIcon /> 传统终端
                    </button>
                  </SessionMenu>
                )}
              </div>}
              {error && (
                <div role="alert" className="bc-error">
                  {error}
                  {!bot && (
                    <button
                      onClick={() => {
                        setError("");
                        reload((n) => n + 1);
                      }}
                    >
                      重新加载
                    </button>
                  )}
                  {bot && (
                    <button aria-label="关闭提示" onClick={() => setError("")}>
                      <CloseIcon />
                    </button>
                  )}
                </div>
              )}
              {!selected && !error && (slot && bot ? <div className="bc-center" role="alert">
                {rows.find(s => s.sessionId === id)?.archived ? "会话已归档" : "会话不存在或已无权访问"}
                {slot.pinned === id && <button onClick={() => slot.pin(undefined, true)}>取消固定</button>}
              </div> : <div className="bc-center">{bot && (!id || rows.some(s => s.sessionId === id && s.archived))
                ? "会话不可用，请从列表选择其他会话。" : "正在打开会话…"}</div>)}
              {selected && bot && (
                <TaskContext.Provider value={{ sessions: rows, target: targetTask, open: openTask }}>
                  <RoleActions.Provider
                    value={{
                      home: id === bot.homeChatId,
                      open: (sessionId) => {
                        const item = rows.find((row) => row.sessionId === sessionId);
                        if (!item?.archived || window.confirm("派工会话已归档，恢复后查看？"))
                          void navigate(sessionId);
                      },
                      create: start,
                      bringBack: (text) => {
                        deliver("来自「" + (selected.roleName || selected.title) + "」的回复\n" + text);
                        void navigate(bot.homeChatId);
                      },
                    }}
                  >
                    <ChatWorkspace.Provider value={topic.workspaceRoot}>
                      <React.Suspense fallback={<div className="bc-center">正在打开会话…</div>}>
                        <Conversation
                          key={JSON.stringify([topicId, id])}
                          returned={id === bot.homeChatId ? returned : undefined}
                          consumed={() => deliver(undefined)}
                          material={slot?.material}
                          anchor={slot ? slot.messageId : anchor}
                          pendingJump={slot ? undefined : pendingJump}
                          selected={selected}
                          topic={topic}
                          bot={bot}
                          fail={fail}
                          select={navigate}
                          create={create}
                        />
                      </React.Suspense>
                    </ChatWorkspace.Provider>
                  </RoleActions.Provider>
                </TaskContext.Provider>
              )}
            </div>
          </section>,
          destination,
        )}
    </>
  );
}
