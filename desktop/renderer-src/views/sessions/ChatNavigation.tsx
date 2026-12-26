import { isImeKey } from "../../ime.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ChatBot, ChatSession } from "../../chat-types.js";
import { RoleIcon } from "../RoleUI.js";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, CloseIcon, GitBranchIcon } from "../../icons.js";
import { SessionMenu } from "../SessionMenu.js";
import {
  compareWorkersStable,
  dispatcherOf,
  filterSubchats,
  isCompletedNoticeSession,
  isDispatchedWorker,
  isLiveWorker,
  isWorkingSession,
  scopeOf,
  sessionDisplayState,
  type SessionDisplayState,
} from "./logic.js";

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short" });
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const batch = 40;
const doneBatch = 8;

function age(time: number) {
  const today = new Date();
  const minutes = Math.floor((today.getTime() - time) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return minutes + " 分";
  today.setHours(0, 0, 0, 0);
  if (time >= today.getTime()) return Math.floor(minutes / 60) + " 小时";
  if (time >= today.setDate(today.getDate() - 1)) return "昨天";
  if (time >= today.setDate(today.getDate() - 5)) return weekday.format(time);
  return shortDate.format(time);
}

function PlusIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M12 3v18M3 12h18" />
    </svg>
  );
}

function DoneCheckIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.2 8.4l3.1 3.1 6.5-6.8" />
    </svg>
  );
}

function activityAttr(st?: SessionDisplayState): string | undefined {
  if (!st) return undefined;
  if (st.kind === "running" || st.kind === "asking_bot") return "working";
  if (st.kind === "completed") return "completed";
  if (st.kind === "needs_you") return "needs_you";
  if (st.kind === "failed") return "failed";
  return undefined;
}

function StatusPill({ state, compact }: { state?: SessionDisplayState; compact?: boolean }) {
  if (!state) return null;
  if (state.kind === "needs_you") {
    return <span className="bc-status-pill is-warn" data-state="needs_you">待处理</span>;
  }
  if (state.kind === "asking_bot") {
    return <span className="bc-status-pill is-asking" data-state="asking_bot">请示中</span>;
  }
  if (state.kind === "running") {
    return (
      <span className={"bc-status-pill is-working" + (compact ? " is-compact" : "")} data-state="replying">
        <i aria-hidden="true" />
        工作中
      </span>
    );
  }
  if (state.kind === "completed") {
    return (
      <span className="bc-status-pill is-completed" data-state="completed">
        <DoneCheckIcon />
        已完成
      </span>
    );
  }
  if (state.kind === "failed") {
    return <span className="bc-status-pill is-failed" data-state="failed">{state.label}</span>;
  }
  if (state.kind === "queued") {
    return <span className="bc-status-pill is-queued" data-state="queued">{state.label}</span>;
  }
  return null;
}

function hasStatusPill(st?: SessionDisplayState) {
  return Boolean(
    st && (st.kind === "needs_you" || st.kind === "asking_bot" || st.kind === "running" || st.kind === "completed" || st.kind === "failed" || st.kind === "queued"),
  );
}

type Navigation = {
  bot?: ChatBot;
  rows: ChatSession[];
  dispatchers?: Record<string, { name: string; icon?: string }>;
  current: string | undefined;
  legacy: boolean;
  annotations: number;
  hidden?: boolean;
  home: () => void;
  create: () => void;
  open: (s: ChatSession) => void;
  archive: (s: ChatSession) => void;
  archiveMany?: (targets: ChatSession[]) => void | Promise<void>;
  fail: (e: unknown) => void;
};

function Row({
  s,
  chosen,
  originLabel,
  showOriginTag,
  workerStyle,
  open,
  archive,
  fail,
}: {
  s: ChatSession;
  chosen: boolean;
  originLabel?: string;
  showOriginTag?: boolean;
  workerStyle?: boolean;
} & Pick<Navigation, "open" | "archive" | "fail">) {
  const [editing, edit] = useState(false);
  const [menu, show] = useState<HTMLButtonElement>();
  const close = useCallback(() => show(undefined), []);
  const displayState = sessionDisplayState(s);
  const activity = s.archived ? undefined : activityAttr(displayState);
  const origin = s.source && (s.source.aside ? "旁问来自 " : "分支来自 ") + s.source.title;
  const stateNote =
    displayState.kind === "completed"
      ? "工作已完成，点击查看"
      : displayState.kind === "running"
        ? "工作中"
        : displayState.kind === "needs_you"
          ? "待处理"
          : workerStyle ? displayState.label : undefined;
  // 短前缀和说明分行排版，搜索、重命名和无障碍名称始终使用完整原文。
  const parts = workerStyle && s.title.match(/^([^：]{2,10})：(.{6,})$/u);
  const label = [
    s.title,
    stateNote,
    s.linkedArtifacts?.map((item) => item.title || item.key).join("、"),
    originLabel ? "由 " + originLabel + " 派发" : undefined,
    s.roleName,
    origin,
    dateTime.format(s.updatedAt),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={"bc-entry" + (workerStyle ? " is-worker" : "")}>
      {editing ? (
        <input
          autoFocus
          aria-label="会话名称"
          maxLength={160}
          defaultValue={s.title}
          onFocus={(e) => e.target.select()}
          onBlur={() => edit(false)}
          onKeyDown={(e) => {
            if (isImeKey(e)) return;
            if (e.key === "Escape") {
              e.stopPropagation();
              edit(false);
            }
            if (e.key === "Enter" && e.currentTarget.value.trim()) {
              void window.dashbear.chat
                .renameSession({ ...scopeOf(s), title: e.currentTarget.value })
                .catch(fail);
              edit(false);
            }
          }}
        />
      ) : (
        <>
          <button
            className={"bc-row" + (workerStyle ? " is-worker" : "")}
            data-role={s.role}
            aria-current={chosen}
            data-activity={activity}
            title={label}
            aria-label={workerStyle ? label : undefined}
            onClick={() => open(s)}
          >
            <span className="bc-row-top">
              {workerStyle ? (
                <span className="bc-worker-avatar" aria-hidden="true">
                  <RoleIcon name={s.roleName} icon={s.roleIcon} size={20} />
                  {displayState.dotState !== "idle" && (
                    <span className="bc-worker-dot" data-state={displayState.dotState} />
                  )}
                </span>
              ) : s.roleIcon || isDispatchedWorker(s) ? (
                <RoleIcon name={s.roleName} icon={s.roleIcon} size={18} />
              ) : origin ? (
                <span className="bc-chat-icon" aria-label={origin}><GitBranchIcon size={14} /></span>
              ) : (
                <svg className="bc-chat-icon" width="14" height="14" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7 19l-4 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4Z" />
                </svg>
              )}
              {parts ? (
                <>
                  <b className="bc-worker-title">{parts[1]}</b>
                  <span className="bc-worker-detail">{parts[2]}</span>
                </>
              ) : (
                <b>{s.title}</b>
              )}
              <span className="bc-row-meta">
                {!s.archived && s.linkedArtifacts && s.linkedArtifacts.length > 0 && (
                  <span
                    className="bc-origin-tag"
                    title={"产物工作区：" + s.linkedArtifacts.map((a) => a.title || a.key).join("、")}
                  >
                    {s.linkedArtifacts[0].key}
                  </span>
                )}
                {showOriginTag && originLabel && !s.archived && (
                  <span className="bc-origin-tag" title={"由 " + originLabel + " 派发"}>
                    {originLabel}
                  </span>
                )}
                {s.archived ? (
                  <em>恢复</em>
                ) : hasStatusPill(displayState) && !(workerStyle && displayState.kind === "running") ? (
                  <StatusPill state={displayState} compact={workerStyle} />
                ) : (
                  <time>{age(s.updatedAt)}</time>
                )}
              </span>
            </span>
          </button>
          {!s.archived && (
            <button
              aria-label={s.title + " 的操作"}
              className="db-icon-btn bc-more"
              aria-expanded={!!menu}
              onClick={(e) => show(menu ? undefined : e.currentTarget)}
            >
              ···
            </button>
          )}
          {menu && (
            <SessionMenu anchor={menu} close={close}>
              <div className="bc-row-actions">
                <button onClick={() => edit(true)}>重命名</button>
                <button
                  disabled={s.status !== "idle"}
                  onClick={() => {
                    menu.closest(".db-topic-nav")?.querySelector<HTMLButtonElement>(".bc-fold")?.focus();
                    archive(s);
                  }}
                >
                  归档
                </button>
              </div>
            </SessionMenu>
          )}
        </>
      )}
    </div>
  );
}

function Results({
  bot,
  rows,
  allRows,
  dispatchers,
  current,
  open,
  archive,
  archiveMany,
  fail,
  search,
  closeSearch,
}: Pick<Navigation, "rows" | "dispatchers" | "current" | "open" | "archive" | "archiveMany" | "fail"> & {
  bot: ChatBot;
  allRows: ChatSession[];
  search: boolean;
  closeSearch: () => void;
}) {
  const [value, filter] = useState("");
  const [shown, reveal] = useState(batch);
  const [doneShown, revealDone] = useState(doneBatch);
  const [restorable, revealArchive] = useState(batch);
  const [dispatchOpen, setDispatchOpen] = useState(true);
  const [doneOpen, setDoneOpen] = useState(() =>
    Boolean(
      current &&
        rows.some(
          (s) => s.sessionId === current && !s.archived && isDispatchedWorker(s) && !isLiveWorker(s),
        ),
    ),
  );
  const [originFilter, setOriginFilter] = useState("all");
  const [resuming, setResuming] = useState(false);
  const [archivingInterrupted, setArchivingInterrupted] = useState(false);
  const query = search ? value.trim() : "";
  const [result, update] = useState<{ query: string; hits: Set<string> }>();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    reveal(batch);
    revealDone(doneBatch);
    revealArchive(batch);
    update(undefined);
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      void window.dashbear.chat.searchSessions({ topicId: bot.topicId, query }).then(
        (ids) => {
          if (live) update({ query, hits: new Set(ids) });
        },
        (err) => {
          if (live) fail(err);
        },
      );
    }, 220);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, bot.topicId]);
  const resolveOrigin = useCallback(
    (s: ChatSession) => dispatcherOf(s, bot, dispatchers, allRows),
    [bot, dispatchers, allRows],
  );
  const visible = filterSubchats(
    rows,
    query,
    result?.query === query ? result.hits : new Set(),
    (s) => (isDispatchedWorker(s) ? resolveOrigin(s).name : ""),
  );
  const active = visible.filter((s) => !s.archived);
  const archived = visible.filter((s) => s.archived);

  // 主人自建会话 & 分支永不被派工淹没；Bot（课题 Bot + 各专业常驻专家）派出的执行子会话独立归入「派工执行」。
  // 已完工子会话即使被点开查看，仍留在「已完成派工」内并自动展开该分组，绝不再误归为活跃动工。
  const personal = active.filter((s) => !isDispatchedWorker(s));
  const dispatched = active.filter((s) => isDispatchedWorker(s));
  const liveWorkers = dispatched
    .filter((s) => isLiveWorker(s) || !!query)
    .sort(compareWorkersStable);
  const doneWorkers = dispatched
    .filter((s) => !isLiveWorker(s) && !query)
    .sort(compareWorkersStable);
  const resumableWorkers = dispatched.filter(
    (s) => s.status === "idle" && (s.workerState === "failed" || s.interruptedByRestart),
  );
  const pluginReloadWorkers = dispatched.filter((s) => Boolean(s.pluginUpdateRequired));
  const showDispatch = liveWorkers.length > 0 || resumableWorkers.length > 0 || pluginReloadWorkers.length > 0;
  const [reloadingPlugins, setReloadingPlugins] = useState(false);
  const handleReloadPlugins = useCallback(async () => {
    if (reloadingPlugins) return;
    setReloadingPlugins(true);
    try {
      await window.dashbear.reloadPlugins?.();
    } catch (err) {
      fail(err);
    } finally {
      setReloadingPlugins(false);
    }
  }, [fail, reloadingPlugins]);
  const currentInDone = Boolean(current && doneWorkers.some((s) => s.sessionId === current));
  useEffect(() => {
    if (currentInDone) {
      setDoneOpen(true);
    }
  }, [current, currentInDone]);

  const replyingWorkers = dispatched.filter((s) => {
    const k = sessionDisplayState(s).kind;
    return k === "running" || k === "asking_bot";
  }).length;
  const waitingWorkers = dispatched.filter((s) => sessionDisplayState(s).needsUserAttention).length;
  const failedWorkers = dispatched.filter((s) => sessionDisplayState(s).kind === "failed").length;
  const handleResumeInterrupted = useCallback(async () => {
    if (resuming || archivingInterrupted) return;
    setResuming(true);
    try {
      await window.dashbear.chat.resumeInterruptedWorkers({ topicId: bot.topicId });
    } catch (err) {
      fail(err);
    } finally {
      setResuming(false);
    }
  }, [archivingInterrupted, bot.topicId, fail, resuming]);
  const handleArchiveInterrupted = useCallback(async () => {
    if (!archiveMany || resuming || archivingInterrupted || !resumableWorkers.length) return;
    setArchivingInterrupted(true);
    try {
      await archiveMany(resumableWorkers);
    } catch (err) {
      fail(err);
    } finally {
      setArchivingInterrupted(false);
    }
  }, [archiveMany, archivingInterrupted, fail, resumableWorkers, resuming]);

  // 若历史派工来自 ≥2 位不同发起者（如课题 Bot + 文献专家），展开时提供轻筛选胶囊。
  const doneOrigins = Array.from(
    new Map(doneWorkers.map((s) => {
      const info = resolveOrigin(s);
      return [info.id, info];
    })).values(),
  );
  const activeOriginFilter =
    originFilter !== "all" && doneOrigins.some((o) => o.id === originFilter) ? originFilter : "all";
  const filteredDone =
    activeOriginFilter === "all"
      ? doneWorkers
      : doneWorkers.filter((s) => resolveOrigin(s).id === activeOriginFilter);

  // 从待答或来源进入旧自建会话时，单独补上选中行，避免为显示一条加载全部历史。
  const selectedDone = filteredDone.find((s, index) => index >= doneShown && s.sessionId === current);
  const selectedPersonal = personal.find((s, index) => index >= shown && s.sessionId === current);

  function row(s: ChatSession, opts?: { workerStyle?: boolean }) {
    const dispatchedItem = isDispatchedWorker(s);
    const originInfo = dispatchedItem ? resolveOrigin(s) : undefined;
    const isForeignDispatcher = Boolean(originInfo && originInfo.id !== bot.homeChatId);
    return (
      <Row
        key={s.sessionId}
        s={s}
        chosen={current === s.sessionId}
        originLabel={originInfo?.name}
        showOriginTag={isForeignDispatcher}
        workerStyle={opts?.workerStyle}
        open={open}
        archive={archive}
        fail={fail}
      />
    );
  }
  return (
    <div className="bc-tree">
      {search && (
        <input
          autoFocus
          className="bc-filter"
          type="search"
          aria-label="搜索子会话"
          placeholder="搜索会话、专家来源与归档"
          value={value}
          maxLength={160}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !isImeKey(e)) {
              e.stopPropagation();
              filter("");
              closeSearch();
            }
          }}
          onChange={(e) => filter(e.target.value)}
        />
      )}
      {!visible.length && query && result?.query === query && (
        <button className="bc-empty" onClick={() => filter("")}>
          无结果 · 清除筛选
        </button>
      )}
      {personal.slice(0, shown).map((s) => row(s))}
      {personal.length > shown + Number(!!selectedPersonal) && (
        <button className="bc-empty" onClick={() => reveal(shown + batch)}>
          显示更早会话
        </button>
      )}
      {selectedPersonal && row(selectedPersonal)}

      {dispatched.length > 0 && (
        <section
          className={"bc-dispatch-section" + (personal.length > 0 ? " has-sep" : "")}
          aria-label="派工执行"
        >
          {showDispatch && (
            <button
              type="button"
              className="bc-dispatch-head"
              aria-expanded={dispatchOpen}
              onClick={() => setDispatchOpen((v) => !v)}
            >
              <span className="bc-dispatch-title">
                {dispatchOpen ? <ChevronDownIcon size={14} /> : <ChevronRightIcon size={14} />}
                <span>{query ? "派工结果" : "当前派工"}</span>
              </span>
              <span className="bc-dispatch-pills">
                {waitingWorkers > 0 && (
                  <span className="bc-dispatch-pill is-warn">{waitingWorkers} 待处理</span>
                )}
                {failedWorkers > 0 && (
                  <span className="bc-dispatch-pill is-failed">{failedWorkers} 出错</span>
                )}
                {replyingWorkers > 0 && (
                  <span className="bc-dispatch-pill is-live">
                    {replyingWorkers} 进行中
                  </span>
                )}
                {waitingWorkers === 0 && failedWorkers === 0 && replyingWorkers === 0 && (
                  <span className="bc-dispatch-count">{liveWorkers.length}</span>
                )}
              </span>
            </button>
          )}

          {showDispatch && dispatchOpen && (
            <div className="bc-dispatch-body">
              {pluginReloadWorkers.length > 0 && (
                <div className="bc-resume-actions">
                  <button
                    type="button"
                    className="bc-resume-bar"
                    disabled={reloadingPlugins}
                    title="检测到已更新的插件入口或清单导致派工被拦截，点击立即重载插件并刷新角色"
                    onClick={() => void handleReloadPlugins()}
                  >
                    <span>
                      {reloadingPlugins ? "正在重载插件…" : `插件已更新被拦截（${pluginReloadWorkers.length}）· 一键重载`}
                    </span>
                  </button>
                </div>
              )}
              {resumableWorkers.length > 0 && (
                <div className="bc-resume-actions">
                  <button
                    type="button"
                    className="bc-resume-bar"
                    disabled={resuming || archivingInterrupted}
                    title="将全部因重启或出错中断的派工子会话恢复推进，完成后仍会自动向父 Bot 回报"
                    onClick={() => void handleResumeInterrupted()}
                  >
                    <span>{resuming ? "正在恢复…" : `恢复中断 · ${resumableWorkers.length}`}</span>
                  </button>
                  {archiveMany && (
                    <button
                      type="button"
                      className="bc-dismiss-bar"
                      disabled={resuming || archivingInterrupted}
                      title={`将全部 ${resumableWorkers.length} 条出错或中断的派工一键收纳进「已归档」，并自动清理其积压的旧回报`}
                      onClick={() => void handleArchiveInterrupted()}
                    >
                      <span>{archivingInterrupted ? "归档中…" : "一键归档"}</span>
                    </button>
                  )}
                </div>
              )}
              {liveWorkers.map((s) => row(s, { workerStyle: true }))}
            </div>
          )}

          {doneWorkers.length > 0 && (
            <div className="bc-done-wrap">
              <div className="bc-done-head">
                <button
                  type="button"
                  className="bc-done-fold"
                  aria-expanded={doneOpen}
                  onClick={() => setDoneOpen((v) => !v)}
                >
                  <ChevronRightIcon size={14} className={doneOpen ? "is-open" : ""} />
                  <span>已完成派工</span>
                  <span className="bc-history-count">{doneWorkers.length}</span>
                </button>
                {archiveMany && (
                  <button
                    type="button"
                    className="bc-done-archive"
                    aria-label={`归档全部 ${doneWorkers.length} 条已完成派工`}
                    title={`将全部 ${doneWorkers.length} 条已完成派工收纳进「已归档」`}
                    onClick={() => void archiveMany(doneWorkers)}
                  >
                    归档
                  </button>
                )}
              </div>
              {doneOpen && (
                <div className="bc-done-list">
                  {doneOrigins.length >= 2 && (
                    <div className="bc-dispatcher-filters" role="group" aria-label="按发起者筛选派工">
                      <button
                        type="button"
                        className={activeOriginFilter === "all" ? "is-active" : ""}
                        onClick={() => setOriginFilter("all")}
                      >
                        全部
                      </button>
                      {doneOrigins.map((o) => (
                        <button
                          key={o.id}
                          type="button"
                          className={activeOriginFilter === o.id ? "is-active" : ""}
                          onClick={() => setOriginFilter(o.id)}
                        >
                          {o.name}
                        </button>
                      ))}
                    </div>
                  )}
                  {filteredDone.slice(0, doneShown).map((s) => row(s, { workerStyle: true }))}
                  {selectedDone && row(selectedDone, { workerStyle: true })}
                  {filteredDone.length > doneShown + Number(!!selectedDone) && (
                    <button
                      type="button"
                      className="bc-empty bc-done-more"
                      onClick={() => revealDone(doneShown + doneBatch)}
                    >
                      显示更多派工（还有 {filteredDone.length - doneShown - Number(!!selectedDone)} 条）
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {!!archived.length && (
        <details key={query ? "matches" : "all"} open={query ? true : undefined}>
          <summary>
            <ChevronRightIcon size={14} />
            已归档 <span className="bc-history-count">{archived.length}</span>
          </summary>
          {archived.slice(0, restorable).map((s) => row(s))}
          {archived.length > restorable && (
            <button className="bc-empty" onClick={() => revealArchive(restorable + batch)}>
              显示更多归档
            </button>
          )}
        </details>
      )}
    </div>
  );
}

export function ChatNavigation({ bot, rows, dispatchers, current, legacy, annotations, hidden, home, create, ...actions }: Navigation) {
  const [collapsed, collapse] = useState(false);
  const [search, toggle] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const main = rows.find((s) => s.topicId === bot?.topicId && s.sessionId === bot?.homeChatId);
  const chosen = !!main && current === main.sessionId;
  const children = rows.filter((s) => s.role === "subchat" && s.topicId === bot?.topicId);
  const hasChildren = !!bot && children.length > 0;
  const mainState = main && !main.archived ? sessionDisplayState(main) : undefined;
  const mainActivity = activityAttr(mainState);
  const mainHasPill = hasStatusPill(mainState);
  const pending = children.reduce(
    (n, s) => n + (sessionDisplayState(s).needsUserAttention ? s.pendingCount || 1 : 0),
    0,
  );
  const workingChildren = children.filter((s) => !s.archived && isWorkingSession(s)).length;
  const completedChildren = children.filter((s) => isCompletedNoticeSession(s)).length;
  useEffect(() => {
    if (current && current !== bot?.homeChatId) {
      collapse(false);
      toggle(false);
    }
  }, [current, bot?.homeChatId]);
  if (hidden) return null;
  const homeTitle = [
    bot?.title || "课题 Bot",
    mainState?.kind === "completed" ? "工作已完成，点击查看" : mainState?.kind === "running" ? "工作中" : undefined,
    annotations ? annotations + " 条待发批注" : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <div className="db-nav-group-head bc-nav-head">
        {hasChildren ? (
          <>
            <button
              className="bc-fold"
              aria-expanded={!collapsed}
              aria-label={collapsed ? "展开子会话" : "收起子会话"}
              onClick={() => collapse(!collapsed)}
            >
              会话 {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
              {collapsed && (pending > 0 || workingChildren > 0 || completedChildren > 0) && (
                <span className="bc-fold-summary">
                  {pending > 0 && <span className="bc-fold-pill is-warn" title={`${pending} 项待处理`}>{pending}</span>}
                  {workingChildren > 0 && (
                    <span className="bc-fold-pill is-working" title={`${workingChildren} 个子会话工作中`}>
                      <i aria-hidden="true" />
                      {workingChildren}
                    </span>
                  )}
                  {completedChildren > 0 && (
                    <span className="bc-fold-pill is-completed" title={`${completedChildren} 个子会话已完成`}>
                      <DoneCheckIcon />
                      {completedChildren}
                    </span>
                  )}
                </span>
              )}
            </button>
            <button
              ref={searchButton}
              className="db-icon-btn"
              title="搜索会话与归档"
              aria-label="搜索会话与归档"
              aria-expanded={search && !collapsed}
              onClick={() => {
                collapse(false);
                toggle(collapsed || !search);
              }}
            >
              {search && !collapsed ? <CloseIcon size={14} /> : <SearchIcon size={14} />}
            </button>
          </>
        ) : (
          <span className="db-nav-group-label">会话</span>
        )}
        {bot && (
          <button type="button" className="db-icon-btn" title="新建子会话" aria-label="新建子会话" onClick={create}>
            <PlusIcon />
          </button>
        )}
      </div>
      <button
        className={"db-nav-item bc-home" + (chosen ? " is-active" : "")}
        data-nav-module="sessions"
        data-activity={mainActivity}
        data-pending-annotations={annotations || undefined}
        data-return-bot={legacy ? "" : undefined}
        aria-current={chosen}
        title={homeTitle}
        onClick={home}
      >
        <span className="db-nav-item-left">
          <span className="db-nav-icon">
            <RoleIcon icon={main?.roleIcon} size={21} />
          </span>
          <strong className="db-nav-item-label">{bot?.title || "课题 Bot"}</strong>
        </span>
        {mainHasPill ? (
          <StatusPill state={mainState} />
        ) : (
          annotations > 0 && <span className="db-nav-badge">{annotations} 条批注</span>
        )}
      </button>
      {hasChildren && !collapsed && (
        <div className="bc-nav">
          <Results
            {...actions}
            key={String(search)}
            bot={bot}
            rows={children}
            allRows={rows}
            dispatchers={dispatchers}
            current={current}
            search={search}
            closeSearch={() => {
              toggle(false);
              searchButton.current?.focus();
            }}
          />
        </div>
      )}
    </>
  );
}
