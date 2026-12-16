import { globalViewTitles } from "../types.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDownIcon, ChevronRightIcon, CopyIcon, SettingsIcon, TerminalIcon } from "../icons.js";
import { SessionMenu } from "./SessionMenu.js";
import { AgentAlert } from "./AgentAlert.js";
import { messageIssue } from "./agent-issue.js";
import {
  pageIndex,
  readPages,
  reconcilePages,
  selectionAfterRemoval,
  type Session,
  type Page,
} from "./session-pages.js";
import { watchInstallation } from "./tool-install.js";
import { LocalTools, toolName, message, type Tool } from "./LocalTools.js";
import type { TopicRecord } from "../types.js";
import { renderMarkdown } from "../markdown.js";
import "./workbench.css";

type Screen = Session & {
  ready: boolean;
  blocked: boolean;
  choices: string[];
  stamp: string;
  login: boolean;
  question?: string;
  startup?: {
    kind: "trust" | "theme" | "notes";
    folder?: string;
    repository?: string;
    labels: string[];
    original: string;
  };
  messages: { role: string; text: string; partial?: boolean }[];
};
const status: Record<string, string> = {
  shell: "终端",
  terminal: "原始终端",
  idle: "空闲",
  done: "已回复",
  blocked: "等待输入",
  working: "正在工作",
  unknown: "状态未知",
};
const drafts = new Map<string, string>();
const selected = new Map<string, string>();
const Console = React.lazy(() => import("./SessionConsole.js"));

function MessageCopy({ text }: { text: string }) {
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(""), 1600);
    return () => window.clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult("已复制");
    } catch {
      setResult("复制失败");
    }
  }
  return (
    <button
      className="wb-copy"
      data-feedback={!!result}
      title="复制消息"
      aria-label={result || "复制消息"}
      onClick={() => void copy()}
    >
      {result || <CopyIcon size={14} />}
    </button>
  );
}

const Message = React.memo(function Message({
  role,
  text,
  partial,
}: {
  role: string;
  text: string;
  partial: boolean;
}) {
  if (role === "tool") return <div className="wb-message tool">工具 · {text}</div>;
  if (role === "error")
    return (
      <div className="wb-message" role="alert">
        {text}
      </div>
    );
  const user = role === "user";
  return (
    <article className={"wb-message " + role} aria-label={user ? "提问" : "回复"}>
      {partial && <small>仅显示当前窗格中的部分回复</small>}
      {user ? (
        <div className="wb-body">{text}</div>
      ) : (
        <div
          className="wb-body db-prose"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(text, { passive: true }) }}
        />
      )}
      <MessageCopy text={text} />
    </article>
  );
});

function Conversation({
  screen,
  terminal,
  sending,
  choose,
}: {
  screen: Screen;
  terminal: () => void;
  sending: boolean;
  choose: (index: number) => void;
}) {
  const { messages, choices, question, blocked, status: state, ready, login, startup } = screen;
  return (
    <>
      {messages.map((m, i) =>
        i === messages.length - 1 && messageIssue(m) ? null : (
          <Message key={i} role={m.role} text={m.text} partial={!!m.partial} />
        ),
      )}
      {choices.length > 0 ? (
        <div className={startup ? "wb-question wb-startup" : "wb-question"}>
          {question !== messages.at(-1)?.text && <strong>{question}</strong>}
          {startup && (
            <>
              {startup.kind === "trust" ? (
                <>
                  <code>{startup.folder}</code>
                  <div>
                    Claude Code 可以读取、修改和执行这里的文件。文件可能在不再询问的情况下运行代码或更改设置。
                  </div>
                  {startup.repository && (
                    <div>
                      <strong>信任范围包括整个仓库及以后添加的内容，仓库设置可以运行命令。</strong>
                      <code>{startup.repository}</code>
                    </div>
                  )}
                  <div>如果不确定来源，请先退出并检查文件。</div>
                </>
              ) : startup.kind === "notes" ? (
                <div>
                  Claude
                  可能出错，你需要对它的操作负责。请仔细检查每项操作，尤其是执行代码时。为防范提示注入，请只使用你信任的代码。
                </div>
              ) : (
                <div>之后可以用 /theme 更改。</div>
              )}
              <details>
                <summary>查看原文</summary>
                <pre>{startup.original}</pre>
              </details>
            </>
          )}
          <div className={startup ? "wb-row" : "wb-options"}>
            {choices.map((v, i) => (
              <button className="db-btn" disabled={sending} key={v} onClick={() => choose(i)}>
                {startup?.labels[i] ?? v}
              </button>
            ))}
          </div>
        </div>
      ) : messageIssue(messages.at(-1)) ? null : blocked || (!ready && state !== "working") ? (
        <div className="wb-row wb-muted">
          {login
            ? "请在终端完成登录，就绪后自动返回聊天。"
            : blocked
              ? "请在终端处理当前请求，就绪后自动返回聊天。"
              : state === "terminal"
                ? "CLI 未连接或已退出，可在终端查看详情。"
                : "正在等待 CLI 就绪"}
          <button className="db-btn" onClick={terminal}>
            进入终端
          </button>
        </div>
      ) : state === "working" ? (
        <div className="wb-muted">正在处理…</div>
      ) : null}
    </>
  );
}

function Chat({
  topic,
  id,
  onScreen,
  terminal,
  configure,
}: {
  topic: string;
  id: string;
  onScreen: (screen: Screen) => void;
  terminal: (guided?: boolean) => void;
  configure: () => void;
}) {
  const [screen, setScreen] = useState<Screen>(),
    [error, setError] = useState(""),
    [sending, setSending] = useState(false);
  const [text, setText] = useState(drafts.get(id) || ""),
    [last, setLast] = useState("");
  const [rev, setRev] = useState(0);
  const [showJump, setShowJump] = useState(false);
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  useEffect(() => {
    let alive = true,
      timer = 0;
    async function poll() {
      if (!alive) return;
      if (!document.hidden) {
        try {
          const s: Screen = await window.dashbear.desk("view", { topic, id });
          if (alive) {
            setScreen(s);
            onScreen(s);
            setError("");
          }
        } catch (e) {
          if (alive) {
            setScreen(undefined);
            setError(message(e));
          }
          return;
        }
      }
      if (alive) timer = window.setTimeout(poll, 1600);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [topic, id, rev, onScreen]);
  const followLatest = useCallback(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, []);
  React.useLayoutEffect(followLatest, [screen, followLatest]);
  useEffect(() => {
    const observer = new ResizeObserver(followLatest);
    observer.observe(scroll.current!);
    return () => observer.disconnect();
  }, [followLatest]);
  function jumpToLatest() {
    follow.current = true;
    setShowJump(false);
    followLatest();
  }
  async function send(index?: number) {
    if (sending) return;
    setSending(true);
    setLast("");
    try {
      await window.dashbear.desk("send", { topic, id, text, index, stamp: screen?.stamp });
      if (index == null) {
        drafts.delete(id);
        setText("");
      }
      setScreen(
        (s) =>
          s && {
            ...s,
            ready: false,
            blocked: false,
            status: "working",
            choices: [],
            startup: undefined,
            messages: index == null ? [...s.messages, { role: "user", text }] : s.messages,
          },
      );
      setRev((v) => v + 1);
      jumpToLatest();
    } catch (e) {
      setLast(message(e));
    } finally {
      setSending(false);
    }
  }
  const canSend = !!screen?.ready && !screen.blocked && !!text.trim() && !sending;
  const issue = messageIssue(screen?.messages.at(-1));
  return (
    <>
      {issue && screen && (
        <AgentAlert kind={screen.kind} issue={issue} configure={configure} terminal={() => terminal()} />
      )}
      <div
        className="wb-history"
        ref={scroll}
        onScroll={(e) => {
          const n = e.currentTarget;
          const atBottom = n.scrollHeight - n.scrollTop - n.clientHeight < 48;
          if (atBottom !== follow.current) {
            follow.current = atBottom;
            setShowJump(!atBottom);
          }
        }}
      >
        <div className="wb-thread">
          {error && (
            <div role="alert">
              {error}{" "}
              <button className="db-btn" onClick={() => setRev((x) => x + 1)}>
                重试
              </button>
            </div>
          )}
          {screen && (
            <Conversation
              screen={screen}
              terminal={() => terminal(true)}
              sending={sending}
              choose={send}
            />
          )}
        </div>
      </div>
      {last && <p role="alert">{last}</p>}
      <div className="wb-composer">
        {showJump && (
          <button className="wb-jump" aria-label="回到最新消息" title="回到最新消息" onClick={jumpToLatest}>
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3v17m-8-8 8 8 8-8" />
            </svg>
          </button>
        )}
        <textarea
          value={text}
          readOnly={sending}
          aria-label="输入消息"
          rows={1}
          maxLength={12000}
          placeholder={
            screen?.choices.length
              ? "请在上方选择回答"
              : screen?.blocked
                ? "请在终端完成当前交互"
                : "输入消息"
          }
          onChange={(e) => {
            setText(e.target.value);
            if (drafts.size >= 60) drafts.delete(drafts.keys().next().value!);
            drafts.set(id, e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) void send();
            }
          }}
        />
        <div className="wb-row">
          <span className="wb-grow wb-muted">
            {sending
              ? "正在发送…"
              : !screen
                ? "正在连接…"
                : text && !screen.blocked
                  ? "Shift + Enter 换行"
                  : ""}
          </span>
          <button
            className="wb-send"
            aria-label="发送消息"
            title="发送消息 (Enter)"
            disabled={!canSend}
            onClick={() => void send()}
          >
            <svg
              aria-hidden="true"
              width="17"
              height="17"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 20V4M5 11l7-7 7 7" />
            </svg>
          </button>
        </div>
      </div>
    </>
  );
}
type SessionProps = {
  configure: (agent: string) => void;
  topic: TopicRecord;
  active: boolean;
  stage: HTMLDivElement | null;
  refreshToken: number;
  activate: () => void;
  notify: (message: string, error?: boolean) => void;
};

export default function Sessions({
  topic,
  active,
  stage,
  refreshToken,
  activate,
  notify,
  configure,
}: SessionProps) {
  const storageKey = "dashbear.sessionPages." + topic.id;
  const [rows, setRows] = useState<Page[]>(() => readPages(localStorage.getItem(storageKey)));
  const pages = useRef(rows);
  const [tools, setTools] = useState<Tool[]>([]);
  const [manage, setManage] = useState("");
  const missingRuntime = tools.find((t) => t.id === "herdr" && !t.selected);
  const [id, setId] = useState(selected.get(topic.id) || "");
  const [mode, setMode] = useState<"chat" | "terminal" | "guided">("chat");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState<Page>();
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; page?: Page }>();
  const dismiss = useCallback(() => setMenu(undefined), []);
  const seq = useRef(0);
  const current = rows.find((p) => p.id === id && !p.archived);
  const archived = rows.filter((p) => p.archived);
  const chosenRow = useRef<HTMLDivElement>(null);
  const reveal = useRef(false);
  const updateStatus = useCallback((screen: Screen) => {
    const value = screen.blocked ? "blocked" : screen.status;
    const page = pages.current.find((p) => p.id === screen.id && p.label === screen.label);
    if (!page || page.status === value) return;
    pages.current = pages.current.map((p) => (p === page ? { ...page, status: value } : p));
    setRows(pages.current);
  }, []);
  // A terminal opened to resolve a prompt is temporary. A manual tab choice wins.
  useEffect(() => {
    if (!active || mode !== "guided" || !id) return;
    let alive = true;
    async function check() {
      if (!document.hidden) {
        try {
          const s: Screen = await window.dashbear.desk("view", { topic: topic.id, id });
          if (alive && (s.startup || (s.ready && !s.blocked))) {
            setMode((m) => (m === "guided" ? "chat" : m));
            return;
          }
        } catch {
          // A transient read failure should not cancel the return to chat.
        }
      }
      if (alive) timer = window.setTimeout(check, 1600);
    }
    let timer = window.setTimeout(check, 1600);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [active, mode, id, topic.id]);
  useEffect(() => {
    if (reveal.current) chosenRow.current?.scrollIntoView({ block: "nearest" });
    reveal.current = false;
  }, [rows, id]);

  function save(next: Page[]) {
    pages.current = next;
    setRows(next);
    try {
      const serialized = pageIndex(next);
      if (localStorage.getItem(storageKey) !== serialized) localStorage.setItem(storageKey, serialized);
    } catch {
      notify("无法保存会话名称和归档信息，重启后可能丢失。", true);
    }
  }
  function pick(page?: Page) {
    const next = page?.id ?? "";
    setId(next);
    selected.set(topic.id, next);
    setMode(page && !["codex", "claude"].includes(page.kind) ? "terminal" : "chat");
  }
  function select(page: Page) {
    if (!active) activate();
    if (page.id !== id || !active) pick(page);
  }

  async function load(prefer?: string) {
    const ticket = ++seq.current;
    setLoading(true);
    setNotice("");
    try {
      const all: Tool[] = await window.dashbear.desk("tools");
      if (ticket !== seq.current) return;
      setTools(all);
      if (!all.some((t) => t.id === "herdr" && t.selected)) {
        setLoaded(false);
        return;
      }
      const result: Session[] = await window.dashbear.desk("list", { topic: topic.id });
      if (ticket !== seq.current) return;
      const next = reconcilePages(pages.current, result);
      if (prefer) reveal.current = true;
      save(next);
      const want = prefer || selected.get(topic.id);
      const page = next.find((p) => p.id === want && !p.archived) ?? next.filter((p) => !p.archived).at(-1);
      if (!loaded || page?.id !== selected.get(topic.id)) pick(page);
      setLoaded(true);
    } catch (e) {
      if (ticket === seq.current) setNotice(message(e));
    } finally {
      if (ticket === seq.current) setLoading(false);
    }
  }
  // Outside the session module, the sidebar only needs the local page index.
  useEffect(() => {
    if (active) void load();
    else setLoading(false);
    return () => {
      seq.current++;
    };
  }, [active, refreshToken]);

  useEffect(() => {
    if (!active || manage) return;
    return watchInstallation((job) => {
      if (job.result) void load();
    });
  }, [active, manage, topic.id]);

  async function open(k: string) {
    if (busy) return;
    if (!active) activate();
    setBusy(true);
    setNotice("");
    try {
      const all: Tool[] = await window.dashbear.desk("tools");
      if (
        !all.some((t) => t.id === "herdr" && t.selected) ||
        (k !== "shell" && !all.some((t) => t.id === k && t.selected))
      ) {
        setManage(k);
        return;
      }
      const data = await window.dashbear.desk("create", { topic: topic.id, kind: k });
      await load(data.id);
      if (data.note && !(["claude", "codex"].includes(k) && data.note.includes("agent_not_ready")))
        notify(data.note, true);
    } catch (e) {
      setNotice(message(e));
    } finally {
      setBusy(false);
    }
  }
  function change(page: Page, patch: Partial<Pick<Page, "archived" | "title">>) {
    const latest = pages.current.find((p) => p.id === page.id && p.label === page.label);
    if (!latest) return;
    const updated = { ...latest, ...patch };
    save(pages.current.map((p) => (p.id === page.id ? updated : p)));
    if (patch.archived === true) {
      if (page.id === id) pick(selectionAfterRemoval(pages.current, page.id));
      notify("已归档，后台进程继续运行。可在「已归档」中恢复。");
    } else if (patch.archived === false) {
      reveal.current = true;
      select(updated);
    }
  }
  async function remove(page: Page) {
    if (
      !window.confirm(
        "删除「" +
          page.title +
          "」？将关闭该窗格及其中的进程，未保存的工作可能丢失。CLI 自身的历史记录会保留。",
      )
    )
      return;
    setBusy(true);
    try {
      await window.dashbear.desk("close", { topic: topic.id, id: page.id, label: page.label });
      const next = selectionAfterRemoval(pages.current, page.id);
      save(pages.current.filter((p) => p.id !== page.id));
      drafts.delete(page.id);
      if (page.id === id) pick(next);
    } catch (e) {
      notify(message(e), true);
    } finally {
      setBusy(false);
    }
  }
  function toggleMenu(anchor: HTMLButtonElement, page?: Page) {
    setMenu((m) => (m?.anchor === anchor ? undefined : { anchor, page }));
  }
  function row(page: Page) {
    const chosen = active && page.id === id && !page.archived;
    return (
      <div
        key={page.id}
        ref={chosen ? chosenRow : undefined}
        className={"wb-page-row" + (chosen ? " is-selected" : "")}
        data-archived={page.archived}
      >
        <button
          className="wb-chat"
          aria-current={chosen ? "page" : undefined}
          disabled={busy}
          title={page.archived ? "恢复「" + page.title + "」" : page.title}
          onClick={() => (page.archived ? change(page, { archived: false }) : select(page))}
        >
          <span>{page.title}</span>
          <small>
            {toolName(page.kind)}
            {page.archived
              ? " · 点击恢复"
              : active && page.status
                ? " · " + (status[page.status] || page.status)
                : ""}
          </small>
        </button>
        <button
          className="db-icon-btn wb-more"
          aria-label={page.title + " 的更多操作"}
          title="更多操作"
          aria-expanded={menu?.page?.id === page.id}
          disabled={busy || loading}
          onClick={(e) => toggleMenu(e.currentTarget, page)}
        >
          •••
        </button>
      </div>
    );
  }
  const target = menu?.page;
  return (
    <>
      <div className="wb wb-nav">
        <div className="wb-nav-head">
          <button
            type="button"
            className={"db-nav-item" + (active && !current ? " is-active" : "")}
            data-nav-module="sessions"
            onClick={() => (active ? void load() : activate())}
          >
            <span className="db-nav-item-left">
              <span className="db-nav-icon">
                <TerminalIcon size={15} />
              </span>
              会话
            </span>
          </button>
          <button
            className="db-icon-btn wb-add"
            title="新建会话"
            aria-label="新建会话"
            aria-expanded={!!menu && !target}
            disabled={busy}
            onClick={(e) => {
              if (!active) activate();
              toggleMenu(e.currentTarget);
            }}
          >
            +
          </button>
        </div>
        {rows.filter((p) => !p.archived).map(row)}
        {!!archived.length && (
          <>
            <button className="wb-archived" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}已归档 · {archived.length}
            </button>
            {expanded && archived.map(row)}
          </>
        )}
      </div>
      {menu && (
        <SessionMenu anchor={menu.anchor} close={dismiss}>
          {target ? (
            <>
              <button onClick={() => setEditing(target)}>重命名</button>
              <button onClick={() => change(target, { archived: !target.archived })}>
                {target.archived ? "恢复" : "归档"}
              </button>
              <hr />
              <button className="wb-destructive" onClick={() => void remove(target)}>
                删除
              </button>
            </>
          ) : (
            <>
              <small>新建会话</small>
              {[
                "codex",
                "claude",
                ...tools
                  .filter((t) => t.selected && !["herdr", "codex", "claude"].includes(t.id))
                  .map((t) => t.id),
              ].map((k) => (
                <button key={k} onClick={() => void open(k)}>
                  {toolName(k)}
                </button>
              ))}
              <button onClick={() => void open("shell")}>Shell</button>
              <hr />
              <button onClick={() => setManage("all")}>{globalViewTitles.agents}</button>
            </>
          )}
        </SessionMenu>
      )}
      {editing && (
        <Rename
          page={editing}
          close={() => setEditing(undefined)}
          save={(title) => change(editing, { title })}
        />
      )}
      {active &&
        stage?.dataset.sessionTopic === topic.id &&
        createPortal(
          <section className="db-topic-slot wb wb-page" aria-busy={busy || loading}>
            <div className="wb-layout">
              {current && (
                <div className="wb-row wb-toolbar">
                  <div className="wb-grow wb-title">
                    <strong title={current.title}>{current.title}</strong>
                  </div>
                  {["codex", "claude"].includes(current.kind) && (
                    <div className="wb-tabs">
                      <button aria-pressed={mode === "chat"} onClick={() => setMode("chat")}>
                        聊天
                      </button>
                      <button aria-pressed={mode !== "chat"} onClick={() => setMode("terminal")}>
                        终端
                      </button>
                    </div>
                  )}
                  <button
                    className="db-icon-btn"
                    title={globalViewTitles.agents}
                    aria-label={globalViewTitles.agents}
                    onClick={() => setManage("all")}
                  >
                    <SettingsIcon />
                  </button>
                </div>
              )}
              {notice && <div role="status">{notice}</div>}
              {!current || !loaded ? (
                <div className="wb-empty">
                  <h2>{busy ? "正在启动…" : loading ? "正在连接…" :
                    missingRuntime ? "内置会话需要 Herdr" : "在这个课题里开始工作"}</h2>
                  {missingRuntime ? (
                    <>
                      <p>Herdr 负责运行和保留 CLI 与 Shell 会话。{missingRuntime.package
                        ? "安装后即可在这里创建会话。"
                        : "请先在系统中安装 Herdr，再打开本机工具重新检测。"}</p>
                      <button className="db-btn primary wb-get-runtime" disabled={busy || loading}
                        onClick={() => setManage("herdr")}>
                        {missingRuntime.package ? "去安装 Herdr" : "查看会话运行环境"}
                      </button>
                    </>
                  ) : <p>{topic.title}</p>}
                  <button
                    className={missingRuntime ? "db-btn ghost" : "db-btn primary"}
                    disabled={busy || loading}
                    onClick={(e) => toggleMenu(e.currentTarget)}
                  >
                    ＋ 新建会话
                  </button>
                  {!current && !missingRuntime && (
                    <button
                      className="db-btn ghost"
                      aria-label={globalViewTitles.agents}
                      onClick={() => setManage("all")}
                    >
                      {globalViewTitles.agents}
                    </button>
                  )}
                </div>
              ) : mode !== "chat" ? (
                <React.Suspense fallback={<small>正在连接终端…</small>}>
                  <Console
                    key={id}
                    id={id}
                    topic={topic.id}
                    kind={current.kind}
                    configure={() => configure(current.kind)}
                  />
                </React.Suspense>
              ) : (
                <Chat
                  key={id}
                  id={id}
                  onScreen={updateStatus}
                  topic={topic.id}
                  terminal={(guided) => setMode(guided ? "guided" : "terminal")}
                  configure={() => configure(current.kind)}
                />
              )}
            </div>
          </section>,
          stage,
        )}
      {manage && (
        <LocalTools
          need={manage}
          onClose={() => {
            setManage("");
            if (active) void load();
          }}
        />
      )}
    </>
  );
}

function Rename({ page, close, save }: { page: Page; close: () => void; save: (title: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(page.title);
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector("input")?.select();
  }, []);
  return (
    <dialog ref={dialog} className="wb wb-dialog wb-confirm" onCancel={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) {
            save(value.trim());
            close();
          }
        }}
      >
        <h2>重命名会话</h2>
        <input
          aria-label="会话名称"
          maxLength={80}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="wb-row">
          <span className="wb-grow" />
          <button className="db-btn" type="button" onClick={close}>
            取消
          </button>
          <button className="db-btn primary" disabled={!value.trim()}>
            保存
          </button>
        </div>
      </form>
    </dialog>
  );
}
