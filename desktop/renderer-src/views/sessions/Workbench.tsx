import { detectLocalAgents, useLocalAgents } from "../localAgents.js";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CloseIcon, SidebarToggleIcon, TerminalIcon } from "../../icons.js";
import type { ChatSession, ChatBot, ChatSelection } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import { status, displaySession, sortedSessions, mergeSessions, upsert, scopeOf, globalSession, isDispatchedWorker } from "./logic.js";
import { ChatNavigation } from "./ChatNavigation.js";
import { useReading } from "../../annotations/Annotations.js";
import { TaskContext } from "./ChildTasks.js";
import { SessionMenu } from "../SessionMenu.js";
import { ChatWorkspace } from "../page-chat/MessageContent.js";
import { stillOpen, useSidebar } from "../page-chat/sidebar.js";
import { SessionCaption } from "./SessionCaption.js";
import { TopicPane } from "./TopicPane.js";
import { SessionSurface } from "./SessionSurface.js";
import { SessionRightPane } from "./SessionRightPane.js";
import type { ArtifactTabItem } from "./session-pane-bus.js";
import "./chat.css";
import { RoleIcon } from "../RoleUI.js";
import { RoleActions, workspaceLabel, type NewChat } from "./RoleActions.js";
import { CreateChild, WorkspaceDialog } from "./RoleSessions.js";
import { forgetHistory, recentTopicSessions, rememberTopicSessions } from "./recentHistory.js";

const loadConversation = () => import("./Conversation.js");
const Conversation = React.lazy(loadConversation);
const ArchivedConversation = React.lazy(() => import("./ArchivedConversation.js"));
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
  openFile,
  openPlugin,
  refreshToken = 0,
  stage,
  sidebarCollapsed,
  archiveSlot,
  active,
  legacy,
  activate,
  notify,
  syncPending,
}: {
  openHomeRequest: number;
  openRun: (id: string, docPath?: string) => void;
  openFile?: (path: string) => void;
  openPlugin?: (item: ArtifactTabItem, sessionId?: string) => void;
  refreshToken?: number;
  target?: Target;
  topic: TopicRecord;
  stage: HTMLDivElement | null;
  sidebarCollapsed: boolean;
  archiveSlot?: HTMLDivElement | null;
  active: boolean;
  legacy: boolean;
  terminal: () => void;
  activate: () => void;
  notify: (message: string, error?: boolean) => void;
  syncPending: (rows: ChatSession[]) => void;
}) {
  const topicId = topic.id;
  const cachedTopic = useMemo(() => recentTopicSessions(topicId), [topicId]);
  const [targetTask, openTask] = useState<{ sessionId: string; card?: string }>();
  const [bot, setBot] = useState<ChatBot | undefined>(() => cachedTopic?.bot);
  const [items, setItems] = useState<ChatSession[]>(() => cachedTopic?.sessions ?? []);
  const [dispatchers, setDispatchers] = useState<Record<string, { name: string; icon?: string }>>(
    () => cachedTopic?.dispatchers ?? {},
  );
  const sidebar = useSidebar();
  // 全屏和右栏复用唯一的正文挂载点。借用侧栏不改变主导航的选中记录。
  const slot = !active && sidebar?.slot?.topicId === topicId ? sidebar.slot : undefined;
  const [selectedId, pick] = useState(() => {
    if (target?.sessionId) return target.sessionId;
    if (!cachedTopic) return "";
    const preferred = cachedTopic.sessions.find(
      (s) => s.sessionId === cachedTopic.bot.selectedSessionId && s.role !== "worker" && !s.archived,
    );
    return preferred?.sessionId || cachedTopic.bot.homeChatId || "";
  });
  // 归档只借用聊天的阅读区，原会话仍持有选中记录、草稿和右栏。
  const [previewId, preview] = useState<string>();
  const id = slot?.sessionId ?? selectedId;
  const wantsHome = useRef(false);
  const [anchor, locate] = useState<string>();
  const [pendingJump, jump] = useState<Target>();
  const [error, setError] = useState("");
  const [retry, reload] = useState(0);
  const { ids, pending: detecting } = useLocalAgents();
  const lastRetry = useRef<typeof ids | null>(null);
  const needsAgent = !bot && error.includes("未发现本机 CLI");
  useEffect(() => {
    if (needsAgent && ids.length && !detecting && lastRetry.current !== ids) {
      lastRetry.current = ids;
      setError("");
      reload(n => n + 1);
    }
  }, [needsAgent, ids, detecting]);
  const [creating, begin] = useState<NewChat>();
  const [workspace, manageFiles] = useState("");
  const [returned, deliver] = useState<{ sessionId: string; text: string }>();
  const [contextTrigger, setContextTrigger] = useState(0);
  const [menu, show] = useState<HTMLButtonElement>();
  const reading = useReading();
  const [maximized, setMaximized] = useState(false);
  const { cancelPending, expanded, setExpanded } = React.useContext(TopicPane);
  const visible = active && !legacy;
  const paneOpen = visible && expanded;
  const paneButton = useRef<HTMLButtonElement>(null);
  const togglePane = useCallback((next: boolean) => {
    if (!next) {
      cancelPending();
      setMaximized(false);
      paneButton.current?.focus({ preventScroll: true });
    }
    setExpanded(next);
  }, [setMaximized, cancelPending, setExpanded]);
  const dismiss = useCallback(() => show(undefined), []);
  const version = useRef(0);
  const lastChat = useRef(id);
  useLayoutEffect(() => {
    if (visible && lastChat.current !== id) cancelPending();
    lastChat.current = id;
  }, [id, visible, cancelPending]);
  // 首次直接进入会话页时，正文模块和摘要并行加载。隐藏页不预取聊天。
  useEffect(() => {
    if (!bot && (visible || slot)) void loadConversation().catch(() => {});
  }, [bot, visible, !!slot]);
  useLayoutEffect(() => { setMaximized(false); }, [target, id, visible, setMaximized]);
  const fail = (e: unknown) => {
    const text = e === "" ? "" : e instanceof Error ? e.message : String(e);
    if (!text) {
      setError("");
      return;
    }
    if (visible) setError(text);
    else notify(text, true);
  };
  // 会话已就绪时的普通操作提示（如附件校验）自动消失；初始加载失败仍常驻等待「重新加载」。
  useEffect(() => {
    if (!error || !bot) return;
    const timer = setTimeout(() => setError(""), 6000);
    return () => clearTimeout(timer);
  }, [error, !!bot]);

  // 一级导航只持有当前课题的摘要。消息订阅和草稿编辑器随正文一起挂载、卸载。
  useEffect(() => {
    let live = true;
    const dispose = chat.onSessionChanged((s) => {
      if (!live || s.topicId !== topicId) return;
      if (s.residentPage) {
        setDispatchers((old) => ({
          ...old,
          [s.sessionId]: { name: s.roleName || s.title || "专家助手", icon: s.roleIcon },
        }));
      }
      if (!globalSession(s)) return;
      if (s.archived) forgetHistory(s);
      setItems((old) => upsert(old, s));
    });
    const onConfigured = (event: Event) => {
      const next = (event as CustomEvent<ChatBot>).detail;
      if (next.topicId !== topicId) return;
      setBot(next);
      setDispatchers(old => ({ ...old, [next.homeChatId]: { name: next.title || "课题 Bot" } }));
    };
    window.addEventListener("dashbear:bot-configured", onConfigured);
    void chat
      .listBotSessions(topicId)
      .then(({ bot, sessions: all }) => {
        if (!live) return;
        // 页签只接收宿主的查询结果。首帧缓存可能仍停在上次离开课题时的运行态。
        syncPending(all);
        const map: Record<string, { name: string; icon?: string }> = {
          [bot.homeChatId]: { name: bot.title || "课题 Bot" },
        };
        for (const item of all) {
          if (item.residentPage) {
            map[item.sessionId] = { name: item.roleName || item.title || "专家助手", icon: item.roleIcon };
          }
        }
        setDispatchers(map);
        const sessions = all.filter(globalSession);
        setBot(bot);
        setItems((old) => {
          const merged = mergeSessions(sessions, old);
          rememberTopicSessions(topicId, { bot, sessions: merged, dispatchers: map });
          return merged;
        });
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
      window.removeEventListener("dashbear:bot-configured", onConfigured);
      dispose();
    };
  }, [topicId, retry, syncPending]);

  // 同步最新课题会话列表缓存，切回任意已访问课题时首帧零白屏秒开。
  useEffect(() => {
    if (!bot || !items.length) return;
    rememberTopicSessions(topicId, {
      bot: selectedId ? { ...bot, selectedSessionId: selectedId } : bot,
      sessions: items,
      dispatchers,
    });
  }, [topicId, bot, items, dispatchers, selectedId]);

  useLayoutEffect(() => {
    if (!visible) {
      preview(undefined);
      dismiss();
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
  const archivedPreview = visible && previewId
    ? rows.find(s => s.topicId === topicId && s.sessionId === previewId && s.archived)
    : undefined;
  // 其他窗口恢复后，稍后再次归档同一条记录也不应重新打开预览。
  useLayoutEffect(() => {
    if (visible && previewId && !archivedPreview) preview(undefined);
  }, [visible, previewId, archivedPreview]);
  const title = archivedPreview?.title ?? selected?.title;
  const homeSession = rows.find((s) => s.sessionId === bot?.homeChatId);

  async function select(sessionId: string, at?: string, pending?: Target, fromLink = false) {
    setMaximized(false);
    const known = items.find((x) => x.sessionId === sessionId);
    const archived = known?.archived;
    if (fromLink && archived) {
      ++version.current;
      preview(undefined);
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
      preview(undefined);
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
    setMaximized(false);
    if (bot) void select(bot.homeChatId, undefined, { sessionId: bot.homeChatId });
    else wantsHome.current = true;
    activate();
  }
  // 选文提问只定位到本课题的主聊天，保留原来打开的子会话及其草稿。
  const handledRequest = useRef(0);
  useLayoutEffect(() => {
    if (openHomeRequest === handledRequest.current) return;
    handledRequest.current = openHomeRequest;
    if (maximized && visible && id === bot?.homeChatId) return;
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
    if (input.task !== undefined) {
      const selection = selected && { provider: selected.provider, model: selected.model, effort: selected.effort };
      begin({ selection, ...input, parentSessionId: id });
    }
    else {
      const names = new Set(items.map((s) => s.title));
      let number = 1;
      while (names.has("副课题 Bot " + number)) number++;
      begin({ ...input, title: "副课题 Bot " + number });
    }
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

  async function archiveMany(targets: ChatSession[]) {
    const idleTargets = targets.filter((s) => !s.archived && isDispatchedWorker(s) && s.status === "idle" &&
      !s.queuedCount && !s.pendingCount && !s.pendingDecision);
    if (!idleTargets.length) return;
    const ticket = version.current;
    let failed = 0;
    for (const s of idleTargets) {
      try {
        await chat.archiveSession(scopeOf(s));
      } catch {
        failed++;
      }
    }
    if (visible && ticket === version.current && bot && idleTargets.some((s) => s.sessionId === selectedId)) {
      await select(bot.homeChatId);
    }
    if (failed) fail(`有 ${failed} 条派工未能归档，请核对是否仍在运行或存在待发队列。`);
  }

  function open(s: ChatSession) {
    if (s.archived) {
      version.current++;
      dismiss();
      setMaximized(false);
      setError("");
      preview(s.sessionId);
    } else {
      void select(s.sessionId, undefined, s.pendingCount ? { sessionId: s.sessionId } : undefined);
    }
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
        dispatchers={dispatchers}
        current={visible ? archivedPreview?.sessionId ?? id : undefined}
        legacy={legacy}
        annotations={reading.notes.length}
        hidden={sidebarCollapsed}
        archiveSlot={archiveSlot}
        home={home}
        open={open}
        restore={(s) => {
          void select(s.sessionId);
          if (!visible) activate();
        }}
        onLeaveArchive={() => preview(undefined)}
        create={() => void create()}
        archive={archive}
        archiveMany={archiveMany}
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
            <SessionSurface floating={paneOpen && maximized && !!selected && !archivedPreview} title={title || topic.title}
              focusRequest={reading.composerFocusSeq} status={selected?.status}>
              {slot ? selected && <SessionCaption slot={slot} session={selected}
                previous={rows.find(s => s.sessionId === slot.pinned)} />
              : archivedPreview ? <div className={`bc-head ${!paneOpen ? "has-pane-pin" : ""}`}>
                  <strong title={title}>{title}</strong>
                  <span className="bc-archive-label">已归档 · 只读</span>
                  <span className="bc-spacer" />
                  <button aria-label="关闭归档预览" title="关闭归档预览" onClick={() => preview(undefined)}>
                    <CloseIcon />
                  </button>
                </div>
              : <div className={`bc-head ${!paneOpen ? "has-pane-pin" : ""}`}>
                {selected && <RoleIcon icon={selected.roleIcon} name={selected.roleName} size={26} />}
                <strong title={title}>{title || topic.title}</strong>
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
                <button
                  className="bc-more"
                  aria-label="更多会话操作"
                  title="更多会话操作"
                  aria-expanded={!!menu}
                  onClick={(e) => show(menu ? undefined : e.currentTarget)}
                >
                  ···
                </button>
                {menu && (
                  <SessionMenu anchor={menu} close={dismiss}>
                    <button onClick={() => start({ roleId: "core" })}>新建副课题 Bot…</button>
                    {(selected?.role === "home" || selected?.role === "parallel") && (
                      <button onClick={() => start({ task: "" })}>委派专家…</button>
                    )}
                    {selected && (
                      <button onClick={() => openTask({ sessionId: id })}>客户端子代理记录</button>
                    )}
                    {selected && (
                      <button onClick={() => setContextTrigger((n) => n + 1)}>上下文与服务状态</button>
                    )}
                    <button className="bc-legacy" title="独立终端，不接续本次对话" onClick={terminal}>
                      <TerminalIcon /> 传统终端
                    </button>
                  </SessionMenu>
                )}
              </div>}
              {needsAgent && <div className="bc-center" role="status">
                未发现本机 CLI。请先安装并登录所用的 AI 工具，再重新检测。
                <button type="button" className="db-btn" disabled={detecting}
                  onClick={() => void detectLocalAgents(true)}>{detecting ? "正在检测…" : "重新检测"}</button>
              </div>}
              {error && !needsAgent && (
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
              {!archivedPreview && !selected && !error && (slot && bot ? <div className="bc-center" role="alert">
                {rows.find(s => s.sessionId === id)?.archived ? "会话已归档" : "会话不存在或已无权访问"}
                {slot.pinned === id && <button onClick={() => slot.pin(undefined, true)}>取消固定</button>}
              </div> : <div className="bc-center">{bot && (!id || rows.some(s => s.sessionId === id && s.archived))
                ? "会话不可用，请从列表选择其他会话。" : "正在打开会话…"}</div>)}
              {archivedPreview ? (
                <ChatWorkspace.Provider value={topic.workspaceRoot}>
                  <React.Suspense fallback={<div className="bc-center">正在读取归档…</div>}>
                    <ArchivedConversation key={archivedPreview.sessionId} session={archivedPreview} />
                  </React.Suspense>
                </ChatWorkspace.Provider>
              ) : selected && bot && (
                <TaskContext.Provider value={{ sessions: rows, target: targetTask, open: openTask }}>
                  <RoleActions.Provider
                    value={{
                      home: id === bot.homeChatId || selected.role === "parallel",
                      open: (sessionId) => {
                        const item = rows.find((row) => row.sessionId === sessionId);
                        if (!item?.archived || window.confirm("派工会话已归档，恢复后查看？"))
                          void navigate(sessionId);
                      },
                      create: start,
                      bringBack: (text) => {
                        deliver({ sessionId: bot.homeChatId, text: "来自「" + (selected.roleName || selected.title) + "」的回复\n" + text });
                        void navigate(bot.homeChatId);
                      },
                    }}
                  >
                    <ChatWorkspace.Provider value={topic.workspaceRoot}>
                      <React.Suspense fallback={<div className="bc-center">正在打开会话…</div>}>
                        <Conversation
                          key={JSON.stringify([topicId, id])}
                          returned={returned?.sessionId === id ? returned.text : undefined}
                          consumed={() => deliver(undefined)}
                          openContextSeq={contextTrigger}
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
            </SessionSurface>
            {!slot && (selected || error || bot) && (
              <>
                <SessionRightPane
                  key={id}
                  active={visible}
                  topic={topic}
                  session={selected ?? { sessionId: id || bot?.homeChatId || "topic" }}
                  maximized={maximized}
                  onMaximize={setMaximized}
                  sessions={rows}
                  open={paneOpen}
                  onToggleOpen={togglePane}
                  refreshToken={refreshToken}
                  onSelectSession={(sessionId, anchorId) => void navigate(sessionId, anchorId)}
                  onOpenRunPage={(runId, docPath) => openRun(runId, docPath)}
                  onOpenPluginPage={(item) => openPlugin?.(item, selected?.sessionId)}
                  onNotify={notify}
                />
                <div className="bc-pane-pin">
                  <button
                    type="button"
                    className={`bc-pane-pin-btn ${paneOpen ? "is-open" : ""}`}
                    ref={paneButton}
                    data-testid="session-pane-toggle"
                    aria-label={paneOpen ? "收起右侧栏" : "展开右侧栏"}
                    aria-expanded={paneOpen}
                    title={paneOpen ? "收起右侧栏" : "展开右侧栏"}
                    onClick={() => { if (!paneOpen) cancelPending(); togglePane(!paneOpen); }}
                  >
                    <SidebarToggleIcon />
                    {!paneOpen && <span>打开右栏</span>}
                  </button>
                </div>
              </>
            )}
          </section>,
          destination,
        )}
    </>
  );
}
