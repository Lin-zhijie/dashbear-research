import { Batch, Flag, LeaderOverlay, useLeader, type LeaderState } from "../leader/Leader.js";
import { canLead, composeMessage, identity, type Note } from "../leader/model.js";
import { globalViewTitles } from "../types.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BrandMark, ChevronDownIcon, ChevronRightIcon, CopyIcon, SettingsIcon, ShieldFileIcon, TerminalIcon, WrenchIcon } from "../icons.js";
import { SessionMenu } from "./SessionMenu.js";
import SessionConsole from "./SessionConsole.js";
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
const draftKey = (topic: string, id: string, label: string) => JSON.stringify([topic, id, label]);

type Step = { role: string; text: string; partial?: boolean };
type ChatMessage = Step & {
  steps?: Step[];
  turnId?: string;
  startedAt?: number;
  durationMs?: number;
  finished?: boolean;
  continues?: boolean;
};
type ToolDecision = "allowOnce" | "cancel";
const permissionLabels: Record<string, string> = {
  "Ask for approval": "按需审批",
  "Approve for me": "自动审批",
  "Full Access": "完全访问",
  "Read Only": "只读",
  "bypass permissions": "跳过审批",
  "auto mode": "自动模式",
  "manual mode": "手动审批",
  "accept edits": "自动接受编辑",
  "plan mode": "计划模式",
  next: "切换到下一模式",
};
type PermissionResult = { current: string; modes: string[]; terminal?: boolean };
type Approval = { key: string } & (
  | { interactive: false }
  | { interactive: true; server: string; tool: string; parameters: string[]; original: string }
);
type Screen = Session & {
  update?: "installing" | "starting" | "restart" | "failed";
  autoRestart?: boolean;
  ready: boolean;
  blocked: boolean;
  choices: string[];
  stamp: string;
  login: boolean;
  question?: string;
  approval?: Approval;
  permission?: string;
  startup?: {
    kind: "trust" | "theme" | "notes" | "update";
    version?: string;
    folder?: string;
    repository?: string;
    labels: string[];
    original: string;
  };
  messages: ChatMessage[];
  more?: boolean;
};
const status: Record<string, string> = {
  installing: "更新中",
  starting: "正在重启",
  restart: "等待重启",
  failed: "更新未完成",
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
  if (role === "tool") return (
    <div className="wb-message tool">
      {text.startsWith("运行命令") ? <TerminalIcon size={15} /> : <WrenchIcon size={14} />}
      {text}
    </div>
  );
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

function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `用时 ${Math.floor(seconds / 60)} 分钟 ${seconds % 60} 秒`;
}

function Activity({ item, awaitingApproval }: { item: ChatMessage; awaitingApproval: boolean }) {
  const live = !item.finished || awaitingApproval;
  const [expanded, setExpanded] = useState(false);
  const open = live || expanded;
  React.useLayoutEffect(() => setExpanded(false), [live]);
  const [now, setNow] = useState(Date.now);
  const ticking = live && !item.continues && item.startedAt != null && item.durationMs == null;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  const duration = item.durationMs ?? (live && !item.continues && item.startedAt ? now - item.startedAt : undefined);
  const label = duration != null ? elapsed(duration) : item.continues ? "此前步骤" : "执行步骤";
  return (
    <div className="wb-activity">
      <button type="button" disabled={live} aria-expanded={open} onClick={() => setExpanded(!expanded)}>
        {label}{awaitingApproval && " · 等待授权"}
        {!live && (open ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />)}
      </button>
      {open && <div className="wb-steps">
        {item.steps?.map((step, i) => (
          <Message key={i} role={step.role} text={step.text} partial={!!step.partial} />
        ))}
      </div>}
    </div>
  );
}

function Conversation({
  screen,
  terminal,
  sending,
  choose,
  decide,
  submitted,
}: {
  screen: Screen;
  terminal: () => void;
  sending: boolean;
  choose: (index: number) => void;
  decide: (decision: ToolDecision) => void;
  submitted: boolean;
}) {
  const { messages, choices, question, blocked, status: state, ready, login, startup, approval } = screen;
  return (
    <>
      {messages.map((m, i) =>
        m.steps ? (
          <Activity key={m.turnId ?? i} item={m} awaitingApproval={!!approval && i === messages.length - 1} />
        ) : i === messages.length - 1 && messageIssue(m) ? null : (
          <React.Fragment key={i}>
            {m.durationMs != null && <div className="wb-activity wb-muted">{elapsed(m.durationMs)}</div>}
            <Message role={m.role} text={m.text} partial={!!m.partial} />
          </React.Fragment>
        ),
      )}
      {approval ? (
        <section className="wb-question wb-approval" aria-label="工具调用授权">
          {approval.interactive ? (
            <>
              <strong>允许 <code>{approval.server}</code> 调用 <code>{approval.tool}</code> 吗？</strong>
              {!!approval.parameters.length && <pre>{approval.parameters.join("\n")}</pre>}
              <details>
                <summary>查看原始请求</summary>
                <pre>{approval.original}</pre>
              </details>
            </>
          ) : (
            <div>此工具调用需要授权。无法完整核对请求和选项，请在终端确认。</div>
          )}
          <div className="wb-row">
            {approval.interactive && !submitted && (
              <>
                <button className="db-btn primary" disabled={sending} onClick={() => decide("allowOnce")}>
                  允许本次调用
                </button>
                <button className="db-btn" disabled={sending} onClick={() => decide("cancel")}>
                  取消调用
                </button>
              </>
            )}
            {submitted && <small>等待 Codex 更新请求…</small>}
            <button className="db-btn ghost" disabled={sending} onClick={terminal}>在终端查看</button>
          </div>
        </section>
      ) : choices.length > 0 ? (
        <div className={startup ? "wb-question wb-startup" : "wb-question"}>
          {question !== messages.at(-1)?.text && <strong>{question}</strong>}
          {startup && (
            <>
              {startup.kind === "update" ? (
                <>
                  <div className="wb-row">
                    <code>{startup.version}</code>
                    <a
                      href="https://github.com/openai/codex/releases/latest"
                      onClick={(e) => {
                        e.preventDefault();
                        void window.dashbear.openExternalUrl(e.currentTarget.href).catch(() => undefined);
                      }}
                    >
                      查看更新说明
                    </a>
                  </div>
                  <div>更新会全局安装新版 Codex CLI，成功后在当前会话自动重启。</div>
                  <code>npm install -g @openai/codex</code>
                  <small>本次跳过只影响这次启动。跳过此版本后，下一版本发布时再提醒。</small>
                </>
              ) : startup.kind === "trust" ? (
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
      ) : state === "working" && !messages.at(-1)?.steps ? (
        <div className="wb-muted">正在处理…</div>
      ) : null}
    </>
  );
}

function Chat({
  topic, label, annotations,
  id,
  onScreen,
  terminal,
  configure,
}: {
  topic: string;
  label: string;
  annotations?: LeaderState;
  id: string;
  onScreen: (screen: Screen) => void;
  terminal: (guided?: boolean) => void;
  configure: () => void;
}) {
  const [screen, setScreen] = useState<Screen>(),
    [error, setError] = useState(""),
    [sending, setSending] = useState(false);
  const key = draftKey(topic, id, label);
  const attached = annotations?.notes.filter(n => n.included) ?? [];
  const [text, setText] = useState(drafts.get(key) || ""),
    [last, setLast] = useState("");
  const [rev, setRev] = useState(0);
  const [showJump, setShowJump] = useState(false);
  const [history, setHistory] = useState<Screen["messages"]>();
  const [submitted, setSubmitted] = useState("");
  const [offset, setOffset] = useState(0);
  const [historyHint, setHistoryHint] = useState("");
  const [permissionBusy, setPermissionBusy] = useState("");
  const [restarting, setRestarting] = useState(false);
  const attempted = useRef("");
  const restartCodex = useCallback(async (stamp: string, automatic: boolean) => {
    if (automatic && attempted.current === stamp) return;
    attempted.current = stamp;
    setLast("");
    setRestarting(true);
    try {
      await window.dashbear.desk("restartCodex", { topic, id, stamp, automatic });
    } catch (e) {
      setLast(message(e));
    } finally {
      setRestarting(false);
    }
  }, [topic, id]);
  const [permissionMenu, setPermissionMenu] = useState<PermissionResult>();
  const permissionButton = useRef<HTMLButtonElement>(null);
  const dismissPermissions = useCallback(() => setPermissionMenu(undefined), []);
  async function permissions(mode?: string) {
    if (permissionBusy || sending || !screen?.ready || screen.blocked) return;
    setLast("");
    setPermissionBusy(mode ? "切换中…" : "读取中…");
    try {
      const result: PermissionResult = await window.dashbear.desk("permission", {
        topic, id, mode, expected: permissionMenu?.current,
      });
      if (!permissionButton.current) return;
      if (result.terminal) {
        terminal(true);
        return;
      }
      setScreen((s) => s && { ...s, permission: result.current });
      if (!mode && document.activeElement === permissionButton.current) setPermissionMenu(result);
    } catch (e) {
      setLast(message(e));
    } finally {
      setPermissionBusy("");
    }
  }
  const request = useRef(0);
  const anchor = useRef<number | null>(null);
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  useEffect(() => {
    let alive = true,
      timer = 0;
    async function poll() {
      if (!alive || permissionBusy || restarting) return;
      let delay = 1600;
      if (!document.hidden) {
        try {
          const s: Screen = await window.dashbear.desk("view", { topic, id });
          if (s.label !== label) throw Error("会话已更换，请重新选择 Leader。");
          if (s.status === "working") delay = 650;
          if (alive) {
            setScreen(s);
            onScreen(s);
            setError("");
            if (s.autoRestart && !document.hidden) void restartCodex(s.stamp, true);
          }
        } catch (e) {
          if (alive) {
            setScreen(undefined);
            setError(message(e));
          }
          return;
        }
      }
      if (alive) timer = window.setTimeout(poll, delay);
    }
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [topic, id, label, rev, onScreen, permissionBusy, restarting, restartCodex]);
  const followLatest = useCallback(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, []);
  React.useLayoutEffect(followLatest, [screen, history, followLatest]);
  React.useLayoutEffect(() => {
    const node = scroll.current;
    if (node && history && anchor.current !== null) {
      node.scrollTop = Math.max(0, node.scrollHeight - anchor.current);
      anchor.current = null;
    }
  }, [history, offset]);
  const canReadEarlier = !!screen?.more && screen.messages.length > 0;
  async function earlier() {
    if (history && offset > 0 && scroll.current) {
      anchor.current = scroll.current.scrollHeight - scroll.current.scrollTop;
      setOffset(Math.max(0, offset - 60));
      return;
    }
    if (!canReadEarlier || history || historyHint) return;
    const ticket = ++request.current;
    setHistoryHint("正在读取更早的消息…");
    try {
      const { messages }: Pick<Screen, "messages"> = await window.dashbear.desk("history", { topic, id });
      const node = scroll.current;
      if (!node || ticket !== request.current) return;
      const recovered = screen.messages.some((m) => m.partial) && messages.length && !messages.some((m) => m.partial);
      if (messages.length <= screen.messages.length && !recovered) {
        setHistoryHint("没有找到更早的消息");
        return;
      }
      // A short thread may not scroll at all. Reveal some of the newly
      // fetched page instead of landing on the live edge and closing it.
      anchor.current = Math.max(node.scrollHeight - node.scrollTop, node.clientHeight * 1.5);
      follow.current = false;
      setShowJump(true);
      setOffset(Math.max(0, messages.length - screen.messages.length - 60));
      setHistory(messages);
      setHistoryHint("");
    } catch (e) {
      if (ticket === request.current) setHistoryHint(message(e));
    }
  }
  useEffect(() => {
    const observer = new ResizeObserver(followLatest);
    observer.observe(scroll.current!);
    return () => observer.disconnect();
  }, [followLatest]);
  function jumpToLatest() {
    request.current++;
    setHistory(undefined);
    setHistoryHint("");
    follow.current = true;
    setShowJump(false);
    followLatest();
  }
  async function send(index?: number, decision?: ToolDecision) {
    if (sending || permissionBusy || annotations?.pending || annotations?.editor) return;
    const batch = index == null && !decision ? attached : [];
    const payload = composeMessage(text, batch);
    if (batch.length && payload.length > 12000) {
      setLast("合并消息共 " + payload.length + " 个字符，超过 CLI 单条 12000 字符限制。请展开批注分批勾选，或缩短选文。");
      return;
    }
    let locked = false;
    setSending(true);
    setLast("");
    try {
      if (decision) {
        if (!screen?.approval?.interactive) return;
        await window.dashbear.desk("decideTool", { topic, id, stamp: screen.stamp, decision });
        setSubmitted(screen.approval.key);
        setRev((v) => v + 1);
        return;
      }
      if (batch.length && annotations) {
        annotations.shelf.start();
        locked = true;
      }
      await window.dashbear.desk("send", { topic, id, label, text: payload, index, stamp: screen?.stamp });
      if (locked) {
        annotations!.shelf.finish(batch);
        locked = false;
      }
      const updating = screen?.startup?.kind === "update" && index === 0;
      if (updating) attempted.current = "";
      if (index == null) {
        if (drafts.get(key) === text) drafts.delete(key);
        setText("");
      }
      setScreen(
        (s) =>
          s && {
            ...s,
            ready: false,
            blocked: updating,
            update: updating ? "installing" : undefined,
            status: "working",
            choices: [],
            startup: undefined,
            messages: index == null ? [...s.messages, { role: "user", text: payload }] : s.messages,
          },
      );
      setRev((v) => v + 1);
      jumpToLatest();
    } catch (e) {
      setLast(message(e));
    } finally {
      if (locked) annotations!.shelf.finish([]);
      setSending(false);
    }
  }
  const canSend = !!screen?.ready && !screen.blocked && (!!text.trim() || !!attached.length) && !sending && !permissionBusy && !annotations?.pending && !annotations?.editor;
  const canChange = screen?.ready && !screen.blocked && !sending;
  const emptyChat = screen?.ready && !screen.blocked && !history && !screen.messages.length;
  const issue = messageIssue(screen?.messages.at(-1));
  return (
    <>
      {issue && screen && (
        <AgentAlert kind={screen.kind} issue={issue} configure={configure} terminal={() => terminal()} />
      )}
      <div
        className="wb-history"
        ref={scroll}
        tabIndex={0}
        aria-label="会话记录"
        onKeyDown={(e) => {
          if (e.key === "PageUp" && e.currentTarget.scrollTop <= 1) void earlier();
          if (e.key === "End" && history) jumpToLatest();
        }}
        onWheel={(e) => {
          if (e.deltaY < 0 && e.currentTarget.scrollTop <= 1) void earlier();
        }}
        onScroll={(e) => {
          const n = e.currentTarget;
          const atBottom = n.scrollHeight - n.scrollTop - n.clientHeight < 4;
          if (atBottom && !follow.current) {
            jumpToLatest();
            return;
          }
          if (!atBottom && n.scrollTop <= 24) void earlier();
          if (atBottom !== follow.current) {
            follow.current = atBottom;
            setShowJump(!atBottom);
          }
        }}
      >
        <div className={emptyChat ? "wb-thread wb-thread-empty" : "wb-thread"}>
          {emptyChat && (
            <div className="wb-chat-brand">
              <BrandMark size={64} />
              DashBear
            </div>
          )}
          {(history ? offset > 0 : canReadEarlier) && (
            <div className="wb-earlier">
              {historyHint || <button className="db-btn ghost" onClick={earlier}>查看更早的消息</button>}
            </div>
          )}
          {error && (
            <div role="alert">
              {error}{" "}
              <button className="db-btn" onClick={() => setRev((x) => x + 1)}>
                重试
              </button>
            </div>
          )}
          {screen?.update ? (
            <section className="wb-question wb-startup" role="status">
              <strong>
                {restarting || screen.update === "starting" ? "正在重启 Codex CLI…"
                  : screen.update === "restart" ? "Codex CLI 已更新，请重新启动"
                  : screen.update === "failed" ? "未能确认 Codex CLI 更新成功"
                  : "正在更新 Codex CLI…"}
              </strong>
              <div className="wb-muted">
                {screen.update === "failed" ? "请查看终端中的更新结果。"
                  : "草稿会保留，Codex 就绪后即可发送。"}
              </div>
              <div className="wb-row">
                {screen.update === "restart" && !restarting && (
                  <button className="db-btn primary" onClick={() => void restartCodex(screen.stamp, false)}>
                    在此会话启动 Codex
                  </button>
                )}
                <button className="db-btn ghost" disabled={restarting} onClick={() => terminal()}>查看终端</button>
              </div>
            </section>
          ) : screen && (
            <Conversation
              screen={history ? { ...screen, messages: history.slice(offset) } : screen}
              terminal={() => terminal(true)}
              sending={sending}
              choose={send}
              decide={(decision) => void send(undefined, decision)}
              submitted={submitted === screen.approval?.key}
            />
          )}
        </div>
      </div>
      {last && <p role="alert">{last}</p>}
      {annotations && <Batch state={annotations} />}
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
            screen?.update
              ? "Codex 尚未就绪，可先编写草稿"
              : screen?.approval?.interactive
                ? "请在上方核对工具调用"
                : screen?.choices.length
                  ? "请在上方选择回答"
                  : screen?.blocked
                    ? "请在终端完成当前交互"
                    : attached.length ? "补充要求（可选）" : "输入消息"
          }
          onChange={(e) => {
            setText(e.target.value);
            if (drafts.size >= 60) drafts.delete(drafts.keys().next().value!);
            drafts.set(key, e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) void send();
            }
          }}
        />
        <div className="wb-row">
          <button
            className="wb-permission"
            ref={permissionButton}
            disabled={!canChange}
            aria-busy={!!permissionBusy}
            aria-expanded={!!permissionMenu}
            title={canChange ? "查看或切换本会话权限" : "会话空闲后可切换权限"}
            onClick={(e) => {
              e.currentTarget.focus();
              if (permissionMenu) dismissPermissions();
              else void permissions();
            }}
          >
            <ShieldFileIcon size={14} />
            {permissionBusy || (screen?.permission && permissionLabels[screen.permission]) || "查看权限"}
            <ChevronDownIcon size={12} />
          </button>
          {permissionMenu && permissionButton.current && canChange && (
            <SessionMenu anchor={permissionButton.current} close={dismissPermissions} alignStart>
              <small>本会话权限</small>
              {permissionMenu.modes.map((mode) => (
                <button
                  key={mode}
                  aria-pressed={mode === permissionMenu.current}
                  title={mode === "next" ? "Shift + Tab" : mode}
                  onClick={() => {
                    if (mode !== permissionMenu.current) void permissions(mode);
                  }}
                >
                  {permissionLabels[mode]}
                  {mode === permissionMenu.current && <span className="wb-selected-mode">✓</span>}
                </button>
              ))}
              <hr />
              <small>
                {screen?.kind === "claude"
                  ? "按 Shift + Tab 顺序切换，可能进入跳过审批模式。"
                  : "完全访问允许直接执行命令、联网和修改课题外文件。"}
              </small>
            </SessionMenu>
          )}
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
            title={attached.length ? "发送消息及 " + attached.length + " 条批注 (Enter)" : "发送消息 (Enter)"}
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
  source: string;
  jump: (note: Note) => void;
  refreshToken: number;
  activate: () => void;
  notify: (message: string, error?: boolean) => void;
};

export default function Sessions({
  topic,
  active,
  stage, source, jump,
  refreshToken,
  activate,
  notify,
  configure,
}: SessionProps) {
  const storageKey = "dashbear.sessionPages." + topic.id;
  const [rows, setRows] = useState<Page[]>(() => readPages(localStorage.getItem(storageKey)));
  const pages = useRef(rows);
  const state = useLeader(topic.id, rows, active, source, jump);
  const {leader, shown} = state;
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
    const value = screen.update ?? (screen.blocked ? "blocked" : screen.status);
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
  // Opening chat validates the cached index; the collapsed bubble never polls.
  useEffect(() => {
    if (active || shown) void load();
    else setLoading(false);
    return () => {
      seq.current++;
    };
  }, [active, shown, refreshToken]);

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
      drafts.delete(draftKey(topic.id, page.id, page.label));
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
        {canLead(page) && <button className="db-icon-btn ld-flag"
          aria-label={"将" + page.title + "设为 Leader"} aria-pressed={leader === page}
          title={leader === page ? "本课题 Leader" : "设为本课题 Leader"} disabled={busy || state.pending}
          onClick={() => state.choose(page)}><Flag filled={leader === page}/></button>}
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
      <LeaderOverlay state={state} active={active} topicName={topic.title}
        status={leader ? status[leader.status] || toolName(leader.kind) : ""}
        visit={() => { state.show(false); if (leader) pick(leader); activate(); }}>
        {leader && (notice || missingRuntime ? <div className="ld-empty">
          {notice || "未检测到 Herdr，请进入会话检查运行环境。"}
          <button className="db-btn" onClick={() => void load()}>重新连接</button>
        </div> : !loaded ? <div className="ld-empty">正在连接会话…</div> : <Chat key={identity(leader)} topic={topic.id} id={leader.id} label={leader.label}
          annotations={state} onScreen={updateStatus}
          terminal={() => { state.show(false); pick(leader); setMode("terminal"); activate(); }}
          configure={() => configure(leader.kind)} />)}
      </LeaderOverlay>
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
              <small>新建 AI 会话默认请求最高权限</small>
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
                <SessionConsole
                  key={id}
                  id={id}
                  topic={topic.id}
                  kind={current.kind}
                  configure={() => configure(current.kind)}
                />
              ) : (
                <Chat
                  key={identity(current)}
                  label={current.label}
                  annotations={leader === current ? state : undefined}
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
