import { windows, winItem, useWindows } from "../../windows/manager.js";
import { WindowGrip, startWindowDrag } from "../../windows/controls.js";
import { isImeKey } from "../../ime.js";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatBot, ChatSession } from "../../chat-types.js";
import { RoleIcon } from "../RoleUI.js";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, CloseIcon, GitBranchIcon, PlusIcon, ArrowLeftIcon } from "../../icons.js";
import { SessionMenu } from "../SessionMenu.js";
import {
  dispatcherOf,
  filterSubchats,
  isCompletedNoticeSession,
  isDispatchedWorker,
  isWorkingSession,
  scopeOf,
  sessionDisplayState,
  type SessionDisplayState,
} from "./logic.js";
import { inboxSections, personalTime, reviewTargets, sessionInbox, workerTitle, type InboxRow } from "./sessionInbox.js";
import "./sessionInbox.css";

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short" });
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const batch = 40;
const recentLimit = 4;
const noHits = new Set<string>();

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

function hasStatusPill(state?: SessionDisplayState) {
  return !!state && state.kind !== "idle" && state.kind !== "archived";
}

function StatusPill({ state, dispatched }: { state: SessionDisplayState | undefined; dispatched?: boolean }) {
  if (!state || !hasStatusPill(state)) return null;
  const text = state.kind === "running" && dispatched ? "进行中" : state.label;
  const tone = state.kind === "running" ? "working" : state.kind === "completed" ? "completed" :
    state.kind === "needs_you" ? "warn" : state.kind === "asking_bot" ? "asking" : state.kind;
  return (
    <span className={"bc-status-pill is-" + tone} data-state={state.kind}>
      {state.kind === "running" && <i aria-hidden="true" />}
      {state.kind === "completed" && <DoneCheckIcon />}
      {text}
    </span>
  );
}

type Topic = { id: string; title: string };
const NavigationTopic = React.createContext<Topic | undefined>(undefined);
type Navigation = {
  topic?: Topic;
  bot?: ChatBot;
  rows: ChatSession[];
  dispatchers?: Record<string, { name: string; icon?: string }> | undefined;
  current: string | undefined;
  legacy: boolean;
  annotations: number;
  hidden?: boolean;
  archiveSlot?: HTMLDivElement | null;
  home: () => void;
  create: () => void;
  open: (s: ChatSession) => void;
  archive: (s: ChatSession) => void;
  restore?: ((s: ChatSession) => void) | undefined;
  onLeaveArchive?: () => void;
  archiveMany?: ((targets: ChatSession[]) => void | Promise<void>) | undefined;
  fail: (e: unknown) => void;
};

function ReviewLinks({ targets, open }: { targets: ChatSession[] | undefined; open: Navigation["open"] }) {
  if (!targets?.length) return null;
  return (
    <div className="bc-reviews">
      {targets.map((s) => (
        <button type="button" key={s.sessionId} title={"查看原请求 · " + s.title} onClick={() => open(s)}>
          <span>待确认</span><b>{s.title}</b><ChevronRightIcon size={13} />
        </button>
      ))}
    </div>
  );
}

function Row({
  entry: { session: s, state, dispatched },
  targets,
  chosen,
  originLabel,
  showOriginTag,
  compact,
  restore,
  open,
  archive,
  fail,
}: {
  entry: InboxRow;
  targets: ChatSession[] | undefined;
  chosen: boolean;
  originLabel: string | undefined;
  showOriginTag?: boolean;
  compact: boolean;
} & Pick<Navigation, "open" | "archive" | "restore" | "fail">) {
  const topic = React.useContext(NavigationTopic);
  const item = windows.available && topic && !s.archived && !s.residentPage && s.role !== "worker"
    ? winItem(topic, "session", s) : undefined;
  useWindows();
  const [editing, edit] = useState(false);
  const [menu, show] = useState<HTMLButtonElement>();
  const close = useCallback(() => show(undefined), []);
  const origin = s.source && (s.source.aside ? "旁问来自 " : "分支来自 ") + s.source.title;
  const parts = dispatched && !compact ? workerTitle(s.title) : undefined;
  const recent = dispatched && state.kind === "idle" && !compact;
  const personal = !s.archived && !dispatched && !s.residentPage;
  const decision = personal && state.needsUserAttention ? s.pendingDecision?.title.trim() : undefined;
  const time = personal ? personalTime(s) : s.updatedAt;
  const forwarded = !personal && state.needsUserAttention;
  const stateNote = forwarded ? "已转交发起人" : state.kind === "running" ? "工作中" : state.kind === "idle" && !dispatched ? undefined : state.label;
  const artifact = s.linkedArtifacts?.[0];
  const showStatus = hasStatusPill(state) && !forwarded;
  const context = [
    parts?.context ?? (recent ? parts?.detail : undefined),
    showOriginTag ? originLabel : undefined,
    forwarded ? "已转交发起人" : undefined,
    artifact?.key,
  ].filter(Boolean).join(" · ");
  const label = [
    s.title,
    stateNote,
    decision,
    s.linkedArtifacts?.map((item) => item.title || item.key).join("、"),
    originLabel ? "由 " + originLabel + " 派发" : undefined,
    s.roleName,
    origin,
    s.archived ? "只读查看" : undefined,
    time && (personal && s.lastUserMessageAt ? "最近发言 " : "") + dateTime.format(time),
  ].filter(Boolean).join(" · ");
  return (
    <div className="bc-entry" data-window-drop="session" data-drop-topic={s.topicId} data-drop-session={s.sessionId}
      data-detached={!!item && !!windows.get(item.key) || undefined} data-personal={personal || undefined} data-compact={compact || undefined}>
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
            type="button"
            className="bc-row"
            data-role={s.role}
            aria-current={chosen}
            data-activity={forwarded ? undefined : activityAttr(state)}
            data-session={s.sessionId}
            onPointerDown={e => item && startWindowDrag(e, item)}
            title={label}
            aria-label={label}
            onClick={() => open(s)}
          >
            <span className="bc-worker-avatar" aria-hidden="true">
              {s.roleIcon || dispatched || s.role === "parallel" ? (
                <RoleIcon name={s.roleName} icon={s.roleIcon} size={18} />
              ) : origin ? (
                <GitBranchIcon size={15} />
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
                  <path d="M7 19l-4 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4Z" />
                </svg>
              )}
              {dispatched && !forwarded && state.dotState !== "idle" && <span className="bc-worker-dot" data-state={state.dotState} />}
            </span>
            <span className="bc-row-content">
              {parts ? (
                <>
                  <b className="bc-worker-title">{parts.title}</b>
                  {!recent && parts.detail && <span className="bc-worker-detail">{parts.detail}</span>}
                </>
              ) : (
                <b>{s.title}</b>
              )}
              {decision && decision !== s.title && <span className="bc-worker-detail">{decision}</span>}
              {!compact && ((!personal && showStatus) || context) && (
                <span className="bc-row-meta">
                  {!personal && showStatus && <StatusPill state={state} dispatched={dispatched} />}
                  {context && <span className="bc-origin-tag" title={context}>{context}</span>}
                </span>
              )}
            </span>
            {personal && showStatus && <StatusPill state={state} />}
            {!s.archived && !showStatus && !forwarded && !!time && <time>{age(time)}</time>}
          </button>
          {item && <WindowGrip compact item={item} />}
          {s.archived && restore && (
            <button type="button" className="bc-restore" aria-label={"恢复会话 · " + s.title}
              onClick={() => restore(s)}>恢复</button>
          )}
          <ReviewLinks targets={targets} open={open} />
          {!s.archived && !s.residentPage && (
            <button
              type="button"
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
                  disabled={s.status !== "idle" || !!s.queuedCount || state.needsUserAttention || !!targets?.length}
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

type RenderRow = (row: InboxRow) => React.ReactNode;

type Directory = "main" | "done" | "archived";

// 列表摘要已在本地。接近当前批次的末尾时再挂载下一批，长目录不需要额外一次点击。
function Page({ entries, current, render }: {
  entries: InboxRow[];
  current?: string | undefined;
  render: RenderRow;
}) {
  const [limit, setLimit] = useState(batch);
  const tail = useRef<HTMLDivElement>(null);
  const more = entries.length > limit;
  useEffect(() => {
    const node = tail.current;
    if (!node || !more) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) setLimit(limit + batch);
    }, { root: node.closest(".db-sidebar-scroll"), rootMargin: "0px 0px 480px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [more, limit]);
  const selected = more && current && entries.find((row, i) => i >= limit && row.session.sessionId === current);
  return (
    <>
      {entries.slice(0, limit).map(render)}
      {selected && render(selected)}
      {more && <div ref={tail} className="bc-list-tail" aria-hidden="true" />}
    </>
  );
}

function Recent({
  entries, current, render, searching, showAll,
}: {
  entries: InboxRow[];
  current?: string | undefined;
  render: RenderRow;
  searching: boolean;
  showAll: () => void;
}) {
  const older = current && entries.find(({ session }, i) => i >= recentLimit && session.sessionId === current);
  return (
    <section className="bc-inbox-group bc-done" aria-label="已完成派工">
      <div className="bc-group-head">
        <span>{searching ? "已完成派工" : "最近完成"}</span>
        {searching ? <span>{entries.length}</span> : (
          <button type="button" className="bc-done-fold" onClick={showAll}
            aria-label={"查看全部 " + entries.length + " 条已完成派工"}>
            全部 {entries.length}<ChevronRightIcon />
          </button>
        )}
      </div>
      {searching ? <Page entries={entries} current={current} render={render} /> : (
        <>
          {entries.slice(0, recentLimit).map(render)}
          {older && render(older)}
        </>
      )}
    </section>
  );
}

function CompletedDirectory({
  entries, render, origin, archiveMany, fail, query, hits, empty,
}: Pick<Navigation, "archiveMany" | "fail"> & {
  entries: InboxRow[];
  render: RenderRow;
  origin: (s: ChatSession) => ReturnType<typeof dispatcherOf>;
  query: string;
  hits: Set<string>;
  empty: React.ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const [archiving, setArchiving] = useState(false);
  const origins = useMemo(() => {
    const sources = new Map<string, string>();
    for (const { session } of entries) {
      const info = origin(session);
      sources.set(info.id, info.name);
    }
    return sources;
  }, [entries, origin]);
  const active = origins.size > 1 && origins.has(filter) ? filter : "";
  const filtered = useMemo(() => {
    const source = active ? entries.filter(({ session }) => origin(session).id === active) : entries;
    if (!query) return source;
    const matches = new Set(filterSubchats(source.map((row) => row.session), query, hits, (s) => origin(s).name));
    return source.filter(({ session }) => matches.has(session));
  }, [entries, active, origin, query, hits]);
  const archiveFiltered = async () => {
    if (!archiveMany || archiving || query || !filtered.length) return;
    const scope = active ? "由「" + origins.get(active) + "」派发的" : "全部";
    if (!window.confirm("归档" + scope + " " + filtered.length + " 条已完成派工？可从「已归档」逐条恢复。")) return;
    setArchiving(true);
    try {
      await archiveMany(filtered.map(({ session }) => session));
    } catch (e) {
      fail(e);
    } finally {
      setArchiving(false);
    }
  };
  return (
    <section className="bc-done bc-directory" aria-label="已完成派工">
      {entries.length > 0 && (
        <div className="bc-done-tools">
          {origins.size > 1 && (
            <select aria-label="按发起人筛选" value={active} onChange={(e) => {
              setFilter(e.target.value);
              e.currentTarget.closest(".db-sidebar-scroll")?.scrollTo(0, 0);
            }}>
              <option value="">全部发起人</option>
              {Array.from(origins, ([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          )}
          {archiveMany && !query ? (
            <button type="button" className="bc-done-archive" disabled={archiving} onClick={archiveFiltered}>
              {archiving ? "正在归档…" : "归档这 " + filtered.length + " 条"}
            </button>
          ) : <span>{filtered.length} 条</span>}
        </div>
      )}
      {filtered.length ? <Page key={active + "\n" + query} entries={filtered} render={render} /> : empty}
    </section>
  );
}

function Results({
  bot, rows, allRows, dispatchers, current, open, archive, restore, archiveMany, fail, query, clear, reviews, directory, showAll,
}: Pick<Navigation, "rows" | "dispatchers" | "current" | "open" | "archive" | "restore" | "archiveMany" | "fail"> & {
  bot: ChatBot;
  allRows: ChatSession[];
  reviews: Map<string, ChatSession[]>;
  directory: Directory;
  showAll: () => void;
  query: string;
  clear: () => void;
}) {
  const [result, update] = useState<{ query: string; hits: Set<string> }>();
  const [reloading, setReloading] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!query) return;
    let live = true;
    const timer = setTimeout(() => {
      void window.dashbear.chat.searchSessions({ topicId: bot.topicId, query }).then(
        (ids) => {
          if (live) update({ query, hits: new Set(ids) });
        },
        (err) => {
          if (live) {
            update({ query, hits: noHits });
            fail(err);
          }
        },
      );
    }, 220);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, bot.topicId]);

  const origin = useMemo(() => {
    const byId = new Map(allRows.map((s) => [s.sessionId, s]));
    return (s: ChatSession) => dispatcherOf(s, bot, dispatchers, byId);
  }, [bot, dispatchers, allRows]);
  const hits = result?.query === query ? result.hits : noHits;
  const { groups, reloadCount } = useMemo(() => {
    // 已完成目录先从全部派工收集发起人，再在目录内组合筛选与正文检索。
    if (directory === "done") return sessionInbox(rows);
    const scope = directory === "archived" ? rows.filter((s) => s.archived)
      : query ? rows : rows.filter((s) => !s.archived && (!s.residentPage || s.sessionId === current));
    return sessionInbox(query ? filterSubchats(scope, query, hits, (s) => isDispatchedWorker(s) ? origin(s).name : "") : scope);
  }, [rows, query, hits, origin, directory, current]);

  const render = (entry: InboxRow) => {
    const info = entry.dispatched ? origin(entry.session) : undefined;
    return (
      <Row
        key={entry.session.sessionId}
        entry={entry}
        compact={entry.session.archived || directory === "done"}
        restore={restore}
        targets={reviews.get(entry.session.sessionId)}
        chosen={current === entry.session.sessionId}
        originLabel={info?.name}
        showOriginTag={!!info && info.id !== bot.homeChatId}
        open={open}
        archive={archive}
        fail={fail}
      />
    );
  };
  const reloadPlugins = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      await window.dashbear.reloadPlugins?.();
    } catch (err) {
      fail(err);
    } finally {
      setReloading(false);
    }
  };

  const empty = query
    ? result?.query === query
      ? <button className="bc-empty" onClick={clear}>无结果 · 清除筛选</button>
      : <span className="bc-empty" role="status">正在搜索正文…</span>
    : <span className="bc-empty">{directory === "archived" ? "暂无归档会话" : "暂无已完成派工"}</span>;
  if (directory === "done") return (
    <div className="bc-nav"><div className="bc-tree">
      <CompletedDirectory entries={groups.done} render={render} origin={origin} query={query} hits={hits}
        archiveMany={archiveMany} fail={fail} empty={empty} />
    </div></div>
  );
  return (
    <div className="bc-nav">
      <div className="bc-tree" key={query}>
        {(query || directory === "archived") && !Object.values(groups).some((group) => group.length) && empty}
        {groups.parallel.length > 0 && (
          <div className="bc-parallel" role="group" aria-label="副课题 Bot">
            <Page entries={groups.parallel} current={current} render={render} />
          </div>
        )}
        {reloadCount > 0 && (
          <button type="button" className="bc-resume-bar" disabled={reloading} onClick={reloadPlugins}>
            {reloading ? "正在重载插件…" : "插件更新阻止了 " + reloadCount + " 项派工 · 重新加载"}
          </button>
        )}
        {inboxSections.map(([key, title]) => {
          const entries = groups[key];
          if (!entries.length) return null;
          return (
            <section key={key} className="bc-inbox-group" data-group={key} aria-label={title}>
              <div className="bc-group-head" title={key === "personal" ? "按你最后发言的时间排序" : "派工任务"}>
                <span>{title}</span><span>{entries.length}</span>
              </div>
              <Page entries={entries} current={current} render={render} />
            </section>
          );
        })}
        {groups.done.length > 0 && (
          <Recent entries={groups.done} current={current} render={render} searching={!!query} showAll={showAll} />
        )}
        {groups.legacy.length > 0 && <Page entries={groups.legacy} current={current} render={render} />}
        {groups.archived.length > 0 && (
          <section className="bc-archived" aria-label="已归档">
            {directory === "main" && <div className="bc-group-head"><span>已归档</span><span>{groups.archived.length}</span></div>}
            <Page entries={groups.archived} render={render} />
          </section>
        )}
      </div>
    </div>
  );
}

export function ChatNavigation({ topic, bot, rows, dispatchers, current, legacy, annotations, hidden, home, create, archiveSlot, onLeaveArchive, ...actions }: Navigation) {
  const [collapsed, collapse] = useState(false);
  const [directory, setDirectory] = useState<Directory>("main");
  const archived = directory === "archived";
  const mainView = directory === "main";
  const mainScroll = useRef(0);
  const [value, filter] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const nav = useRef<HTMLDivElement>(null);
  const main = rows.find((s) => s.topicId === bot?.topicId && s.sessionId === bot?.homeChatId);
  useWindows();
  const homeItem = windows.available && topic && main && winItem(topic, "session", main);
  const chosen = !!main && current === main.sessionId;
  const children = useMemo(() => rows.filter((s) =>
    (s.role === "subchat" || s.role === "parallel") && s.topicId === bot?.topicId,
  ), [rows, bot?.topicId]);
  const reviews = useMemo(() => reviewTargets(children, bot?.homeChatId ?? ""), [children, bot?.homeChatId]);
  const archivedCount = children.filter((s) => s.archived).length;
  const hasChildren = !!bot && (children.length > 0 || !mainView);
  const mainState = main && !main.archived ? sessionDisplayState(main) : undefined;
  const pending = collapsed && children.filter((s) => sessionDisplayState(s).needsUserAttention).length;
  const working = collapsed && children.filter(isWorkingSession).length;
  const completed = collapsed && children.filter(isCompletedNoticeSession).length;
  const query = value.trim();
  const selectedArchive = children.some((s) => s.archived && s.sessionId === current);
  useEffect(() => {
    if (!current) return;
    if (current !== bot?.homeChatId) collapse(false);
    if (mainView && !selectedArchive) filter("");
  }, [current, bot?.homeChatId]);
  useEffect(() => {
    filter("");
    setDirectory("main");
    mainScroll.current = 0;
  }, [bot?.topicId]);
  const switchDirectory = (next: Directory) => {
    if (mainView) mainScroll.current = nav.current?.closest(".db-sidebar-scroll")?.scrollTop ?? 0;
    if (archived || selectedArchive) onLeaveArchive?.();
    filter("");
    collapse(false);
    setDirectory(next);
  };
  // 仅在进出目录时调整滚动位置，切换所读会话不会重建列表或清空搜索。
  const previous = useRef(directory);
  useLayoutEffect(() => {
    if (previous.current === directory) return;
    previous.current = directory;
    nav.current?.closest(".db-sidebar-scroll")?.scrollTo(0, mainView ? mainScroll.current : 0);
    input.current?.focus({ preventScroll: true });
  }, [directory, mainView]);
  const search = (next: string) => {
    if (mainView && selectedArchive) onLeaveArchive?.();
    filter(next);
    nav.current?.closest(".db-sidebar-scroll")?.scrollTo(0, 0);
  };
  const clear = () => {
    search("");
    input.current?.focus({ preventScroll: true });
  };
  if (hidden) return null;
  const openSession = (s: ChatSession) => {
    if (mainView && !s.archived) filter("");
    actions.open(s);
  };
  const searchLabel = mainView ? "搜索会话与归档" : archived ? "搜索已归档会话" : "搜索已完成派工";
  const homeTitle = [
    bot?.title || "课题 Bot",
    hasStatusPill(mainState) && mainState?.label,
    main?.pendingDecision?.title,
    annotations ? annotations + " 条待发批注" : undefined,
  ].filter(Boolean).join(" · ");

  return (
    <div className="bc-navigation" data-directory={directory} ref={nav} onKeyDown={(e) => {
      if (e.defaultPrevented || isImeKey(e) || !nav.current?.contains(e.target as Node)) return;
      if (e.key === "Escape" && value) {
        e.preventDefault();
        e.stopPropagation();
        clear();
      } else if (e.key === "Escape" && !mainView) {
        e.preventDefault();
        e.stopPropagation();
        switchDirectory("main");
      } else if (e.key === "/" && !e.metaKey && !e.altKey && !e.ctrlKey &&
          !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        input.current?.focus();
      }
    }}>
      <div className="bc-nav-top">
        <div className="db-nav-group-head bc-nav-head">
          {!mainView ? (
            <button type="button" className="bc-fold" aria-label="返回会话" onClick={() => switchDirectory("main")}>
              <ArrowLeftIcon />{archived ? "已归档" : "已完成派工"}
            </button>
          ) : hasChildren ? (
            <button
              className="bc-fold"
              aria-expanded={!collapsed}
              aria-label={collapsed ? "展开子会话" : "收起子会话"}
              onClick={() => { collapse(!collapsed); filter(""); }}
            >
              会话 {collapsed ? <ChevronRightIcon /> : <ChevronDownIcon />}
              {collapsed && (
                <span className="bc-fold-summary">
                  {!!pending && <span className="bc-fold-pill is-warn" title={pending + " 个会话待确认"}>{pending}</span>}
                  {!!working && <span className="bc-fold-pill is-working" title={working + " 个工作中"}>{working}</span>}
                  {!!completed && <span className="bc-fold-pill is-completed" title={completed + " 个已完成会话"}>{completed}</span>}
                </span>
              )}
            </button>
          ) : <span>会话</span>}
          {bot && mainView && (
            <button type="button" className="bc-create" title="新建会话或副课题 Bot" aria-label="新建子会话" onClick={create}>
              <PlusIcon />新建
            </button>
          )}
        </div>
        {hasChildren && !collapsed && (
          <div className="bc-inbox-search">
            <SearchIcon size={15} />
            <input
              ref={input}
              className="bc-filter"
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={value}
              maxLength={160}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e)) return;
                const first = nav.current?.querySelector<HTMLButtonElement>(".bc-row");
                if (e.key === "ArrowDown" && first) {
                  e.preventDefault();
                  first.focus();
                } else if (e.key === "Enter" && query && first) {
                  e.preventDefault();
                  first.click();
                }
              }}
            />
            {value ? <button type="button" onClick={clear} aria-label="清除搜索"><CloseIcon size={14} /></button> : <kbd>/</kbd>}
          </div>
        )}
        {mainView && <div className="db-home-entry" data-window-drop="session" data-drop-topic={topic?.id}
          data-drop-session={main?.sessionId} data-detached={!!homeItem && !!windows.get(homeItem.key) || undefined}>
          <button onPointerDown={e => homeItem && startWindowDrag(e, homeItem)}
          className={"db-nav-item bc-home" + (chosen ? " is-active" : "")}
          data-nav-module="sessions"
          data-activity={activityAttr(mainState)}
          data-pending-annotations={annotations || undefined}
          data-return-bot={legacy ? "" : undefined}
          aria-current={chosen}
          title={homeTitle}
          onClick={() => { filter(""); home(); }}
        >
          <span className="db-nav-item-left">
            <span className="db-nav-icon"><RoleIcon icon={main?.roleIcon} size={22} /></span>
            <strong className="db-nav-item-label">{bot?.title || "课题 Bot"}</strong>
          </span>
          {hasStatusPill(mainState) ? <StatusPill state={mainState} /> : (
            annotations > 0 && <span className="db-nav-badge">{annotations} 条批注</span>
          )}
        </button>
        {homeItem && <WindowGrip compact item={homeItem} />}
        </div>}
        {mainView && bot && <ReviewLinks targets={reviews.get(bot.homeChatId)} open={openSession} />}
      </div>
      {bot && hasChildren && !collapsed && (
        <NavigationTopic.Provider value={topic}>
        <Results key={bot.topicId + directory} directory={directory} showAll={() => switchDirectory("done")}
          reviews={reviews} bot={bot} rows={children} allRows={rows} dispatchers={dispatchers}
          current={current} query={query} clear={clear} {...actions}
          open={openSession}
        />
        </NavigationTopic.Provider>
      )}
      {bot && archiveSlot && createPortal(
        <button type="button" className="db-sidebar-settings-btn" data-testid="session-archive-open"
          aria-pressed={archived} onClick={() => switchDirectory(archived ? "main" : "archived")}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4" />
          </svg>
          已归档{archivedCount > 0 && <span>{archivedCount}</span>}
        </button>, archiveSlot,
      )}
    </div>
  );
}
