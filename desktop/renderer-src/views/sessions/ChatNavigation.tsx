import React, { useCallback, useEffect, useRef, useState } from "react";
import type { ChatBot, ChatSession } from "../../chat-types.js";
import { RoleIcon } from "../RoleUI.js";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon, CloseIcon, GitBranchIcon } from "../../icons.js";
import { SessionMenu } from "../SessionMenu.js";
import { filterSubchats, scopeOf } from "./logic.js";

const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" });
const weekday = new Intl.DateTimeFormat("zh-CN", { weekday: "short" });
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
const batch = 40;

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

function badge(s?: ChatSession) {
  if (!s || s.archived) return "";
  if (s.pendingCount || s.status === "needs_you") return "待处理";
  if (s.queuedCount) return s.queuedCount + " 待发";
  if (s.status === "replying") return "生成中";
  if (s.unread) return (s.unread > 99 ? "99+" : s.unread) + " 未读";
  return "";
}

type Navigation = {
  bot?: ChatBot;
  rows: ChatSession[];
  current: string | undefined;
  legacy: boolean;
  annotations: number;
  hidden?: boolean;
  home: () => void;
  create: () => void;
  open: (s: ChatSession) => void;
  archive: (s: ChatSession) => void;
  fail: (e: unknown) => void;
};

function Row({
  s,
  chosen,
  open,
  archive,
  fail,
}: { s: ChatSession; chosen: boolean } & Pick<Navigation, "open" | "archive" | "fail">) {
  const [editing, edit] = useState(false);
  const [menu, show] = useState<HTMLButtonElement>();
  const close = useCallback(() => show(undefined), []);
  const notice = badge(s);
  const origin = s.source && (s.source.aside ? "旁问来自 " : "分支来自 ") + s.source.title;
  const label = [s.title, s.roleName, origin, dateTime.format(s.updatedAt)].filter(Boolean).join(" · ");
  return (
    <div className="bc-entry">
      {editing ? (
        <input
          autoFocus
          aria-label="会话名称"
          maxLength={160}
          defaultValue={s.title}
          onFocus={(e) => e.target.select()}
          onBlur={() => edit(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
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
            className="bc-row"
            data-role={s.role}
            aria-current={chosen}
            title={label}
            onClick={() => open(s)}
          >
            <span className="bc-row-top">
              {s.roleIcon ? (
                <RoleIcon name={s.roleName} icon={s.roleIcon} size={19} />
              ) : origin ? (
                <span className="bc-chat-icon" aria-label={origin}><GitBranchIcon size={14} /></span>
              ) : (
                <svg className="bc-chat-icon" width="14" height="14" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7 19l-4 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4Z" />
                </svg>
              )}
              <b>{s.title}</b>
              {s.archived ? (
                <em>恢复</em>
              ) : notice ? (
                <em data-state={s.status}>{notice}</em>
              ) : (
                <time>{age(s.updatedAt)}</time>
              )}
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
  current,
  open,
  archive,
  fail,
  search,
  closeSearch,
}: Pick<Navigation, "rows" | "current" | "open" | "archive" | "fail"> & {
  bot: ChatBot;
  search: boolean;
  closeSearch: () => void;
}) {
  const [value, filter] = useState("");
  const [shown, reveal] = useState(batch);
  const [restorable, revealArchive] = useState(batch);
  const query = search ? value.trim() : "";
  const [result, update] = useState<{ query: string; hits: Set<string> }>();
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    reveal(batch);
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
  const visible = filterSubchats(rows, query, result?.query === query ? result.hits : new Set());
  const active = visible.filter((s) => !s.archived);
  const archived = visible.filter((s) => s.archived);
  // 从待答或来源进入旧会话时，单独补上选中行，避免为显示一条加载全部历史。
  const selected = active.find((s, index) => index >= shown && s.sessionId === current);
  function row(s: ChatSession) {
    return (
      <Row
        key={s.sessionId}
        s={s}
        chosen={current === s.sessionId}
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
          placeholder="搜索会话与归档"
          value={value}
          maxLength={160}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.nativeEvent.isComposing) {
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
      {active.slice(0, shown).map(row)}
      {active.length > shown + Number(!!selected) && (
        <button className="bc-empty" onClick={() => reveal(shown + batch)}>
          显示更早会话
        </button>
      )}
      {selected && row(selected)}
      {!!archived.length && (
        <details key={query ? "matches" : "all"} open={query ? true : undefined}>
          <summary>
            <ChevronRightIcon />
            已归档 · {archived.length}
          </summary>
          {archived.slice(0, restorable).map(row)}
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

export function ChatNavigation({ bot, rows, current, legacy, annotations, hidden, home, create, ...actions }: Navigation) {
  const [collapsed, collapse] = useState(false);
  const [search, toggle] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const main = rows.find((s) => s.topicId === bot?.topicId && s.sessionId === bot?.homeChatId);
  const chosen = !!main && current === main.sessionId;
  const children = rows.filter((s) => s.role === "subchat" && s.topicId === bot?.topicId);
  const hasChildren = !!bot && children.length > 0;
  const notice = badge(main);
  const pending = children.reduce((n, s) => n + (s.pendingCount || 0), 0);
  useEffect(() => {
    if (current && current !== bot?.homeChatId) {
      collapse(false);
      toggle(false);
    }
  }, [current, bot?.homeChatId]);
  if (hidden) return null;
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
              会话 {collapsed ? <ChevronRightIcon size={11} /> : <ChevronDownIcon size={11} />}
              {collapsed && pending > 0 && <span className="db-nav-badge">{pending}</span>}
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
            <button className="db-icon-btn" title="新建子会话" aria-label="新建子会话" onClick={create}>
              <PlusIcon />
            </button>
          </>
        ) : (
          <span className="db-nav-group-label">会话</span>
        )}
      </div>
      <button
        className={"db-nav-item bc-home" + (chosen ? " is-active" : "")}
        data-nav-module="sessions"
        data-pending-annotations={annotations || undefined}
        data-return-bot={legacy ? "" : undefined}
        aria-current={chosen}
        title={(bot?.title || "课题 Bot") + (annotations ? " · " + annotations + " 条待发批注" : "")}
        onClick={home}
      >
        <span className="db-nav-item-left">
          <span className="db-nav-icon">
            <RoleIcon icon={main?.roleIcon} size={21} />
          </span>
          <strong className="db-nav-item-label">{bot?.title || "课题 Bot"}</strong>
        </span>
        {(notice || annotations > 0) && <span className="db-nav-badge">{notice || annotations + " 条批注"}</span>}
      </button>
      {bot && (
        <div className="bc-nav">
          {!hasChildren ? (
            <button className="db-nav-item bc-first" aria-label="新建子会话" onClick={create}>
              <span className="db-nav-item-left">
                <span className="db-nav-icon"><PlusIcon /></span>新建子会话
              </span>
            </button>
          ) : !collapsed && (
            <Results
              {...actions}
              key={String(search)}
              bot={bot}
              rows={children}
              current={current}
              search={search}
              closeSearch={() => {
                toggle(false);
                searchButton.current?.focus();
              }}
            />
          )}
        </div>
      )}
    </>
  );
}
