import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon, SettingsIcon, TerminalIcon } from "../../icons.js";
import type { ChatSession, ChatBot, ChatSelection } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import { status, displaySession, sortedSessions, mergeSessions, upsert, scopeOf } from "./logic.js";
import { ChatNavigation } from "./ChatNavigation.js";
import { useReading } from "../../annotations/Annotations.js";
import { TaskContext } from "./ChildTasks.js";
import { SessionMenu } from "../SessionMenu.js";
import "./chat.css";
import { SessionRoleSettings } from "../guidance/RoleRoot.js";
import { GuidanceRecords, RoleDialog, RoleIcon } from "../RoleUI.js";
import { RoleActions, workspaceLabel, type NewChat } from "./RoleActions.js";
import { CreateChild, WorkspaceDialog } from "./RoleSessions.js";

const Conversation = React.lazy(() => import("./Conversation.js"));
const chat = window.dashbear.chat;

export type Actions = {
  select: (id: string, anchor?: string) => Promise<void>;
  create: (selection?: Partial<ChatSelection>) => Promise<void>;
  fail: (e: unknown) => void;
};

type Target = { sessionId: string };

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
  const [id, pick] = useState(target?.sessionId || "");
  const wantsHome = useRef(false);
  const [anchor, locate] = useState<string>();
  const [pendingJump, jump] = useState<Target>();
  const [error, setError] = useState("");
  const [retry, reload] = useState(0);
  const [settings, manage] = useState(false);
  const [creating, begin] = useState<NewChat>();
  const [workspace, manageFiles] = useState("");
  const [evidence, inspect] = useState<{ sessionId: string; turnId?: string }>();
  const [returned, deliver] = useState<string>();
  const [menu, show] = useState<HTMLButtonElement>();
  const dismiss = useCallback(() => show(undefined), []);
  const version = useRef(0);
  const visible = active && !legacy;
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
      if (live && s.topicId === topicId) setItems((old) => upsert(old, s));
    });
    void chat
      .listBotSessions(topicId)
      .then(({ bot, sessions }) => {
        if (!live) return;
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
      inspect(undefined);
      deliver(undefined);
      jump(undefined);
      locate(undefined);
      version.current++;
    }
  }, [visible, dismiss]);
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
  const selected = rows.find((s) => s.sessionId === id && !s.archived && s.role !== "worker");
  const title = selected?.title;
  const homeSession = rows.find((s) => s.sessionId === bot?.homeChatId);

  async function select(sessionId: string, at?: string, pending?: Target) {
    const archived = items.find((x) => x.sessionId === sessionId)?.archived;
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
      if (ticket === version.current) setItems((old) => upsert(old, s));
    } catch (e) {
      if (ticket === version.current) {
        pick(id);
        jump(undefined);
        locate(undefined);
        fail(e);
      }
    }
  }

  useLayoutEffect(() => {
    if (!target) return;
    wantsHome.current = false;
    if (bot) void select(target.sessionId, undefined, target);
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
    if (!visible) activate();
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
      if (ticket === version.current && id === s.sessionId && bot) await select(bot.homeChatId);
    } catch (e) {
      fail(e);
    }
  }

  function open(s: ChatSession) {
    if (s.archived && !visible) pick("");
    void select(s.sessionId, undefined, s.pendingCount ? { sessionId: s.sessionId } : undefined);
    if (!visible) activate();
  }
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
      {visible &&
        stage?.dataset.sessionTopic === topicId &&
        createPortal(
          <section className="bc" aria-label="课题 Bot 工作台">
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
                  void select(session.sessionId);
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
            {evidence && evidence.sessionId === selected?.sessionId && (
              <RoleDialog
                title={evidence.turnId ? "查看本轮指导" : "会话指导记录"}
                close={() => inspect(undefined)}
              >
                <GuidanceRecords scope={scopeOf(selected)} turnId={evidence.turnId} />
              </RoleDialog>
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
              <div className="bc-head">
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
                    {selected && <button onClick={() => inspect({ sessionId: id })}>查看会话指导</button>}
                    {selected?.role === "home" && (
                      <button onClick={() => start({ task: "" })}>委派专家…</button>
                    )}
                    <button className="bc-legacy" title="独立终端，不接续本次对话" onClick={terminal}>
                      <TerminalIcon /> 传统终端
                    </button>
                  </SessionMenu>
                )}
              </div>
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
              {!selected && !error && <div className="bc-center">正在打开会话…</div>}
              {selected && bot && (
                <TaskContext.Provider value={{ sessions: rows, target: targetTask, open: openTask }}>
                  <RoleActions.Provider
                    value={{
                      home: id === bot.homeChatId,
                      open: (sessionId) => {
                        const item = rows.find((row) => row.sessionId === sessionId);
                        if (!item?.archived || window.confirm("派工会话已归档，恢复后查看？"))
                          void select(sessionId);
                      },
                      inspect: (turnId) => inspect({ sessionId: id, turnId }),
                      create: start,
                      bringBack: (text) => {
                        deliver("来自「" + (selected.roleName || selected.title) + "」的回复\n" + text);
                        void select(bot.homeChatId);
                      },
                    }}
                  >
                    <React.Suspense fallback={<div className="bc-center">正在打开会话…</div>}>
                      <Conversation
                        key={id}
                        returned={id === bot.homeChatId ? returned : undefined}
                        consumed={() => deliver(undefined)}
                        anchor={anchor}
                        pendingJump={pendingJump}
                        id={id}
                        topic={topic}
                        bot={bot}
                        fail={fail}
                        select={select}
                        create={create}
                      />
                    </React.Suspense>
                  </RoleActions.Provider>
                </TaskContext.Provider>
              )}
            </div>
          </section>,
          stage,
        )}
    </>
  );
}
