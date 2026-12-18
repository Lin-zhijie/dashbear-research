import { Batch, CommentIcon, Flag, LeaderOverlay, useLeader, type LeaderState } from "../leader/Leader.js";
import { canLead, composeMessage, parseAnnotations, identity, type Note } from "../leader/model.js";
import { resolveDocumentPath } from "@dashbear/document-kit";
import { topicImageUrl } from "./TopicMarkdown.js";
import { FileButton, SessionFilePane } from "./SessionFiles.js";
import { ChoicePanel, EffortPicker, MenuCheck, SessionModels, type Dialog, type ModelTarget } from "./SessionModels.js";
import { ResumeSession, type Resumed } from "./ResumeSession.js";
import { moveSessionFiles, pruneSessionFiles, sessionFilesFor } from "./file-editors.js";
import { globalViewTitles } from "../types.js";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ToolIcon } from "./ToolIcon.js";
import { BrandMark, BookOpenIcon, FileIcon, GridIcon, SearchIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, SettingsIcon, ShieldFileIcon, TerminalIcon, WrenchIcon } from "../icons.js";
import { SessionMenu } from "./SessionMenu.js";
import SessionConsole from "./SessionConsole.js";
import { AgentAlert } from "./AgentAlert.js";
import { messageIssue } from "./agent-issue.js";
import {
  byTool,
  latestOpen,
  visitPage,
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

type Step = { hook?: "approval" | "failed"; role: string; text: string; partial?: boolean; summary?: string; detail?: string; imagePath?: string };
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
const permissionHint:Record<string,string> = {
  "Ask for approval":"需要额外权限时先询问",
  "Approve for me":"由 CLI 代为评估审批请求",
  "Read Only":"仅查看文件，不写入更改",
  "Full Access":"可联网、执行命令及改动课题外文件",
  next:"按 Shift + Tab 顺序切换，可能跳过审批",
};
type PermissionResult = { current: string; modes: string[]; terminal?: boolean };
type Approval = { key: string } & (
  | { interactive: false }
  | { interactive: true; server: string; tool: string; parameters: string[]; original: string }
);
type Screen = Session & {
  locked?: boolean;
  model?: string;
  provider?: string;
  effort?: string;
  dialog?: Dialog;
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
  rate?: { labels: string[]; original: string };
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
  cursor?: string;
  native?: string;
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
  const batch = user ? parseAnnotations(text) : undefined;
  const body = batch?.body ?? text;
  return (
    <article className={"wb-message " + role} aria-label={user ? "提问" : "回复"}>
      {partial && <small>仅显示当前窗格中的部分回复</small>}
      {user ? (
        <>
          {batch && <details className="ld-sent">
            <summary><CommentIcon/>{batch.notes.length} 条批注</summary>
            <div className="ld-sent-list">
              {batch.notes.map((n,i) => <div key={i} className="ld-note">
                <small>{n.source}</small>
                <blockquote>{n.quote}</blockquote>
                {n.comment && <p>{n.comment}</p>}
              </div>)}
            </div>
          </details>}
          {body && <div className="wb-body">{body}</div>}
        </>
      ) : (
        <div
          data-annotation-reply=""
          className="wb-body db-prose"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(text, { passive: true }) }}
        />
      )}
      <MessageCopy text={body || text} />
    </article>
  );
});

function elapsed(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `用时 ${seconds} 秒` : `用时 ${Math.floor(seconds / 60)} 分钟 ${seconds % 60} 秒`;
}

const ActivityTopic = React.createContext<TopicRecord | null>(null);
const actionNames: Record<string,string> = {
  ctx_execute:"运行脚本", ctx_execute_file:"处理文件", ctx_batch_execute:"批量执行",
  ctx_search:"检索上下文", ctx_resume:"恢复上下文", ctx_index:"索引内容",
  research_get_guidance:"读取科研指引", literature_get_guidance:"读取文献台指引",
  research_list_topics:"查看课题列表", research_list_runs:"查看任务列表",
  research_get_run:"查看任务", research_update_run_progress:"更新任务进展",
  research_get_topic:"查看课题", research_get_run_progress:"读取任务进展", research_resume_run:"接续任务",
  research_create_run:"新建任务", research_prepare_run_workspace:"准备工作区", research_create_patch:"创建补丁",
  research_validate_patch:"校验补丁", research_apply_patch:"应用补丁", research_reverse_patch:"回退补丁",
};

function ActionRow({ step }: { step: Step }) {
  const [, tool] = step.text.split(" · ");
  const hint = step.text.startsWith("查找工具") && step.summary && Object.hasOwn(actionNames,step.summary)
    ? actionNames[step.summary] : step.summary;
  const label = tool && Object.hasOwn(actionNames,tool) ? actionNames[tool] : step.text.replace(/ · (执行中|失败)$/, "");
  const busy = step.text.endsWith(" · 执行中");
  const failed = step.text.endsWith(" · 失败");
  const topic = React.useContext(ActivityTopic);
  const image = step.imagePath && topic ? resolveDocumentPath("", step.imagePath, topic.workspaceRoot) : null;
  const Icon = /命令|脚本/.test(label) ? TerminalIcon : /检索|搜索|查找/.test(label) ? SearchIcon :
    /读取|查看课题|查看任务/.test(label) ? BookOpenIcon : /文件|图像/.test(label) ? FileIcon : WrenchIcon;
  const content = <>
      <Icon size={14}/>
      <span className="wb-action-name">{label}</span>
      {hint && <span className="wb-action-hint">{hint}</span>}
      {busy && <span className="wb-running">执行中</span>}
      {failed && <span className="wb-failed">失败</span>}
    </>;
  if (!image && !step.detail && label === step.text)
    return <div className="wb-action-static">{content}</div>;
  return <details className="wb-action">
    <summary>
      {content}
      <ChevronRightIcon size={13}/>
    </summary>
    <div className="wb-action-detail">
      {label !== step.text && <small>{step.text}</small>}
      {image && topic && <img className="wb-viewed" src={topicImageUrl(topic.id,image)} loading="lazy" alt={image}
        onError={event => {event.currentTarget.hidden = true;}}/>}
      {step.detail && <pre>{step.detail}</pre>}
    </div>
  </details>;
}

function ActionGroup({ actions, followed }: { actions: Step[]; followed: boolean }) {
  const [override, setOverride] = useState<boolean>();
  const count = actions.length;
  const failed = actions.filter(a => a.text.endsWith(" · 失败")).length;
  // Only the latest uninterrupted block stays open. Explicit user toggles win.
  const open = override ?? !followed;
  if (count === 1) return <ActionRow step={actions[0]!}/>;
  return <div className="wb-actions">
    <button type="button" className="wb-action-toggle" aria-expanded={open} onClick={() => setOverride(!open)}>
      <GridIcon size={14}/>
      {actions.every(a => a.text.startsWith("运行命令")) ? "运行了 " + count + " 条命令" : count + " 项操作"}
      {!!failed && <span className="wb-failed">{failed} 项失败</span>}
      {open ? <ChevronDownIcon size={13}/> : <ChevronRightIcon size={13}/>}
    </button>
    {open && <div className="wb-action-rows">
      {actions.map((s,i) => <ActionRow key={i} step={s}/>)}
    </div>}
  </div>;
}

function Timeline({ steps, finished }: {steps: Step[]; finished: boolean}) {
  const rows: React.ReactNode[] = [];
  for (let i=0; i<steps.length;) {
    const first = i, step = steps[i++]!;
    if (step.role !== "tool") {
      rows.push(<Message key={first} role={step.role} text={step.text} partial={!!step.partial}/>);
      continue;
    }
    if (step.hook) {
      rows.push(<ActionRow key={first} step={step}/>);
      continue;
    }
    while (steps[i]?.role === "tool" && !steps[i]?.hook) i++;
    rows.push(<ActionGroup key={first} actions={steps.slice(first,i)} followed={finished || i < steps.length}/>);
  }
  return <div className="wb-steps">{rows}</div>;
}

function Activity({ item, awaitingApproval }: { item: ChatMessage; awaitingApproval: boolean }) {
  const live = !item.finished || awaitingApproval;
  const notice = item.steps?.find(step => step.hook === "approval") ?? item.steps?.find(step => step.hook);
  const [expanded, setExpanded] = useState<{ live: boolean; open: boolean }>();
  const open = expanded?.live === live ? expanded.open : live;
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
    <div className="wb-activity" data-live={live}>
      <button type="button" aria-expanded={open} onClick={() => setExpanded({live,open:!open})}>
        {label}{awaitingApproval && " · 等待授权"}{!open && notice && " · " + notice.text}
        {open ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
      </button>
      {open && <Timeline steps={item.steps ?? []} finished={!live || !!item.continues}/>}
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
  choose: (index: number, confirmed?: boolean) => void;
  decide: (decision: ToolDecision) => void;
  submitted: boolean;
}) {
  const { messages, choices, question, blocked, status: state, ready, login, startup, rate, approval } = screen;
  return (
    <>
      <MessageRows messages={messages} approval={!!approval}/>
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
      ) : screen.dialog?.levels ? null : screen.dialog ? (
        <ChoicePanel key={screen.stamp} dialog={screen.dialog} question={question || "请选择"}
          pending={sending} choose={choose} terminal={terminal} />
      ) : choices.length > 0 ? (
        <div className={startup ? "wb-question wb-startup" : "wb-question"}>
          {question !== messages.at(-1)?.text && <strong>{question}</strong>}
          {rate && <details><summary>查看原文</summary><pre>{rate.original}</pre></details>}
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
          <div className={startup ? "wb-row" : rate ? "wb-rate-options" : "wb-options"}>
            {choices.map((v, i) => (
              <button className="db-btn" disabled={sending} key={v} onClick={() => choose(i)}>
                {rate?.labels[i] ?? startup?.labels[i] ?? v}
              </button>
            ))}
          </div>
        </div>
      ) : messageIssue(messages.at(-1)) ? null : blocked || (!ready && state !== "working") ? (
        <div className="wb-row wb-muted">
          {screen.locked ? "此会话还在另一窗口中打开。可在终端按 F 从原记录继续，或关闭原窗口后按 R 重试。" : login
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

type HistoryPage = Pick<Screen, "messages" | "cursor"> & { incomplete?: boolean };
type Past = {
  messages: ChatMessage[];
  cursor?: string;
  buffered?: ChatMessage[];
  restored?: { partial: string; messages: ChatMessage[] };
};

// A Claude JSONL block may start in the middle of a tool sequence. Join
// only adjacent unfinished segments, never across a user, answer or error.
function joinSteps(older: ChatMessage[], newer: ChatMessage[]) {
  const left = older.at(-1);
  const right = newer[0];
  if (!left?.steps || left.finished || left.turnId || !right || right.turnId) return;
  if (right.steps) return [{ ...right, steps:[...left.steps, ...right.steps] }, ...newer.slice(1)];
  if (right.role === "assistant" && right.durationMs != null)
    return [{ ...left, finished:true, durationMs:right.durationMs }, {...right,durationMs:undefined}, ...newer.slice(1)];
}

function prependClaude(older: ChatMessage[], newer: ChatMessage[]) {
  const joined = joinSteps(older, newer);
  return joined ? [...older.slice(0,-1), ...joined] : [...older, ...newer];
}

const nearTop = 320;
const MessageRows = React.memo(function MessageRows({ messages, history, approval }:
    Pick<Screen, "messages"> & { history?: boolean; approval?: boolean }) {
  return <>{messages.map((m, i) => {
    const key = history ? i - messages.length : i;
    const latest = !history && i === messages.length - 1;
    if (m.steps) return <Activity key={m.turnId ?? key} item={m} awaitingApproval={!!approval && latest}/>;
    if (latest && messageIssue(m)) return null;
    return <React.Fragment key={key}>
      {m.durationMs != null && <div className="wb-activity wb-muted">{elapsed(m.durationMs)}</div>}
      <Message role={m.role} text={m.text} partial={!!m.partial}/>
    </React.Fragment>;
  })}</>;
});

// Keep the live tail in the normal poll path. Only prepend older messages,
// never replace the running conversation with a snapshot from the past.
function useChatHistory(topic: string, id: string, screen: Screen | undefined,
    scroll: React.RefObject<HTMLDivElement | null>, follow: React.MutableRefObject<boolean>) {
  const [past, setPast] = useState<Past>();
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const ticket = useRef(0);
  const anchor = useRef<number | null>(null);
  const live = useRef<Screen | undefined>(undefined);
  const cursor = past ? past.cursor : screen?.cursor;
  const more = past ? !!cursor || !!past.buffered?.length : !!screen?.more;

  React.useLayoutEffect(() => {
    const old = live.current;
    live.current = screen;
    if (!screen) {
      ticket.current++;
      pending.current = false;
      setPast(undefined);
      return;
    }
    if (!old) return;
    if (old.native === screen.native && old.cursor === screen.cursor) return;
    ticket.current++;
    pending.current = false;
    setFailed(false);
    if (screen.native !== old.native) {
      setPast(undefined);
    } else if (past && old.messages.length && screen.messages.length) {
      // The bounded live window advanced. Preserve messages that just fell
      // off its leading edge instead of leaving a gap above the new tail.
      const lost = old.messages.findIndex((m,i) => m.text === screen.messages[0].text &&
        m.role === screen.messages[0].role && old.messages.slice(i,i+3).every((x,k) =>
          x.role === screen.messages[k]?.role && x.text === screen.messages[k]?.text));
      if (lost > 0) setPast(p => p && ({ ...p, messages: [...p.messages, ...old.messages.slice(0,lost)] }));
      if (lost < 0) setPast(undefined);
    }
  }, [screen]);
  React.useLayoutEffect(() => {
    const node = scroll.current;
    if (node && anchor.current !== null && !follow.current)
      node.scrollTop = Math.max(0, node.scrollHeight - anchor.current);
    anchor.current = null;
    pending.current = false;
  }, [past, failed]);
  useEffect(() => () => { ticket.current++; }, []);

  async function earlier(retry = false) {
    const node = scroll.current;
    if (!screen || !more || !node?.clientHeight || document.hidden || pending.current || (failed && !retry)) return;
    const seq = ++ticket.current;
    pending.current = true;
    try {
      let next: Past;
      if (past?.buffered?.length) {
        next = { ...past, buffered: past.buffered.slice(0,-40),
          messages: [...past.buffered.slice(-40), ...past.messages] };
      } else {
        const page: HistoryPage = await window.dashbear.desk("history", { topic, id, cursor });
        if (!scroll.current || seq !== ticket.current) return;
        if (page.incomplete) throw Error();
        if (cursor) {
          const older = past?.messages ?? [];
          next = { cursor:page.cursor, messages:screen.kind === "claude"
            ? prependClaude(page.messages,older) : [...page.messages, ...older] };
        } else {
          // Terminal-only fallbacks return a complete, bounded snapshot.
          // Keep its older prefix, and restore a clipped answer only while
          // that same partial response is still on screen.
          const tail = live.current?.messages ?? [];
          const prefix = page.messages.slice(0, Math.max(0, page.messages.length - tail.length));
          const partial = tail.find(m => m.partial);
          const restored = partial && page.messages.length >= tail.length && !page.messages.some(m => m.partial)
            ? { partial:partial.text, messages:page.messages.slice(prefix.length) } : undefined;
          next = { buffered:prefix.slice(0,-40), messages:prefix.slice(-40), restored };
        }
      }
      anchor.current = node.scrollHeight - node.scrollTop;
      setFailed(false);
      setPast(next);
    } catch {
      if (seq === ticket.current) {
        pending.current = false;
        setFailed(true);
      }
    }
  }

  // Give the first paint priority. Fast switches cancel the request before
  // it begins. Large live windows already fill the viewport.
  useEffect(() => {
    if (!more || failed) return;
    const node = scroll.current;
    if (!node) return;
    const check = () => {
      if ((!past && cursor && (live.current?.messages.length ?? 0) < 8) ||
          (node.scrollTop <= nearTop && (node.scrollHeight <= node.clientHeight + nearTop || !follow.current)))
        void earlier();
    };
    const timer = window.setTimeout(check, 90);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [more, cursor, past, failed]);

  const restored = past?.restored;
  const tail = screen && restored && screen.messages.some(m => m.partial && m.text === restored.partial)
    ? restored.messages : screen?.messages;
  const joined = screen?.kind === "claude" && past && tail ? joinSteps(past.messages,tail) : undefined;
  const prefix = React.useMemo(() => joined ? past!.messages.slice(0,-1) : past?.messages, [past, !!joined]);
  return { prefix, current:joined ?? tail, failed, earlier };
}

function Chat({
  topic, label, annotations, title, resume, opening,
  id,
  onScreen,
  terminal,
  configure,
}: {
  topic: string;
  label: string;
  resume: (target?: ModelTarget) => void;
  title: string;
  annotations?: LeaderState;
  opening?: string | undefined;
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
  const [submitted, setSubmitted] = useState("");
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
  const scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  useEffect(() => {
    let alive = true,
      timer = 0;
    async function poll() {
      if (!alive || permissionBusy || restarting || opening) return;
      let delay = 1600;
      if (!document.hidden) {
        try {
          const s: Screen = await window.dashbear.desk("view", { topic, id });
          if (s.label !== label) throw Error("会话已更换，请重新标记 Bear。");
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
  }, [topic, id, label, rev, onScreen, permissionBusy, restarting, restartCodex, opening]);
  const followLatest = useCallback(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, []);
  const { prefix, current, failed, earlier } = useChatHistory(topic, id, screen, scroll, follow);
  React.useLayoutEffect(followLatest, [screen, prefix, failed, followLatest]);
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
  async function nativeModels() {
    setLast("");
    setPermissionBusy("打开模型选项…");
    try {
      await window.dashbear.desk("modelMenu",{ topic,id,label });
      setRev(n=>n+1);
      jumpToLatest();
    } catch (e) { setLast(message(e)); }
    finally { setPermissionBusy(""); }
  }
  async function send(index?: number, decision?: ToolDecision, confirmed = false) {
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
      await window.dashbear.desk("send", { topic, id, label, text: index == null ? payload : "", index, confirmed, stamp: screen?.stamp });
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
            rate: undefined,
            dialog: undefined,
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
  const emptyChat = screen?.ready && !screen.blocked && !prefix?.length && !screen.messages.length;
  const issue = !screen?.blocked && messageIssue(screen?.messages.at(-1));
  return (
    <>
      {issue && screen && (
        <AgentAlert resume={() => resume()} kind={screen.kind} issue={issue} configure={configure} terminal={() => terminal()} />
      )}
      <div
        className="wb-history"
        data-reply-source={title + " · AI 回复"}
        ref={scroll}
        tabIndex={0}
        aria-label="会话记录"
        onKeyDown={(e) => {
          if ((e.key === "PageUp" || e.key === "Home") && e.currentTarget.scrollTop <= nearTop) void earlier();
          if (e.key === "End") jumpToLatest();
        }}
        onClickCapture={e => {
          if (!(e.target as Element).closest(".wb-activity button, .wb-action summary, .ld-sent summary")) return;
          const scroller = e.currentTarget;
          follow.current = false;
          requestAnimationFrame(() => {
            if (!scroller.isConnected) return;
            follow.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4;
            setShowJump(!follow.current);
          });
        }}
        onWheel={(e) => {
          if (e.deltaY < 0 && e.currentTarget.scrollTop <= nearTop) void earlier();
        }}
        onScroll={(e) => {
          const n = e.currentTarget;
          const atBottom = n.scrollHeight - n.scrollTop - n.clientHeight < 4;
          if (atBottom && !follow.current) {
            jumpToLatest();
            return;
          }
          if (!atBottom && n.scrollTop <= nearTop) void earlier();
          if (atBottom !== follow.current) {
            follow.current = atBottom;
            setShowJump(!atBottom);
          }
        }}
      >
        <div className={emptyChat || opening ? "wb-thread wb-thread-empty" : "wb-thread"}>
          {opening && <div className="wb-launch" role="status">
            <ToolIcon kind={opening} />正在启动 {toolName(opening)}<span className="wb-spinner" />
          </div>}
          {emptyChat && (
            <div className="wb-chat-brand">
              <BrandMark size={64} />
              DashBear
            </div>
          )}
          {failed && <div className="wb-earlier">
            暂时无法读取更早的消息
            <button className="db-btn ghost" onClick={() => void earlier(true)}>重试</button>
          </div>}
          {prefix && <MessageRows history messages={prefix}/>}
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
              screen={current && current !== screen.messages ? { ...screen, messages:current } : screen}
              terminal={() => terminal(true)}
              sending={sending}
              choose={(index,confirmed) => void send(index,undefined,confirmed)}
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
          autoFocus={!!opening}
          rows={1}
          maxLength={12000}
          placeholder={
            opening ? "可以先写草稿，启动后再发送" : screen?.update
              ? "Codex 尚未就绪，可先编写草稿"
              : screen?.approval?.interactive
                ? "请在上方核对工具调用"
                : screen?.dialog?.levels ? "请在下方选择推理强度"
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
            <SessionMenu anchor={permissionButton.current} close={dismissPermissions} alignStart variant="permission">
              <small>会话权限{screen?.kind === "claude" && " · " + (permissionLabels[permissionMenu.current] ?? permissionMenu.current)}</small>
              <div role="menu" aria-label="会话权限">
              {permissionMenu.modes.map((mode) => (
                <button
                  key={mode}
                  role="menuitemradio" aria-checked={mode === permissionMenu.current}
                  title={mode === "next" ? "Shift + Tab" : mode}
                  onClick={() => {
                    if (mode !== permissionMenu.current) void permissions(mode);
                  }}
                >
                  <span className="wb-mode-info">
                    <span>{permissionLabels[mode] ?? mode}</span>
                    {permissionHint[mode] && <span>{permissionHint[mode]}</span>}
                  </span>
                  {mode === permissionMenu.current && <MenuCheck/>}
                </button>
              ))}
              </div>
            </SessionMenu>
          )}
          <span className="wb-grow wb-muted">
            {sending
              ? "正在发送…"
              : opening ? "" : !screen
                ? "正在连接…"
                : text && !screen.blocked
                  ? "Shift + Enter 换行"
                  : ""}
          </span>
          {screen?.dialog?.levels ? <EffortPicker key={screen.stamp} dialog={screen.dialog}
            choose={index => void send(index)} pending={sending}/> :
            screen && <SessionModels topic={topic} kind={screen.kind} model={screen.model}
            provider={screen.provider} effort={screen.effort}
            disabled={!canChange || !!permissionBusy || !!annotations?.pending}
            native={() => void nativeModels()} select={target => resume(target)} />}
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
  const [id, setId] = useState(selected.get(topic.id) || "");
  const current = rows.find((p) => p.id === id && !p.archived);
  const state = useLeader(topic.id, rows, active, active && current ? current.title : source, jump);
  const {leader, shown} = state;
  const leaderRef = useRef(leader);
  leaderRef.current = leader;
  const [tools, setTools] = useState<Tool[]>([]);
  const [manage, setManage] = useState("");
  const missingRuntime = tools.find((t) => t.id === "herdr" && !t.selected);
  const [mode, setMode] = useState<"chat" | "terminal" | "guided">("chat");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [launch, setLaunch] = useState<{kind:string; session?:Session}>();
  const starting = useRef<{focus:boolean; unsubscribe:()=>void} | null>(null);
  const opening = (page:Page) => launch?.session?.id === page.id && launch.session.label === page.label
    ? launch.kind : undefined;
  React.useLayoutEffect(() => {
    if (!active && starting.current) starting.current.focus = false;
  }, [active]);
  React.useLayoutEffect(() => () => {
    starting.current?.unsubscribe();
    starting.current = null;
  }, []);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [resuming, setResuming] = useState<{page?: Page; target?: ModelTarget}>();
  const [editing, setEditing] = useState<Page>();
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; page?: Page; archive?: boolean }>();
  const dismiss = useCallback(() => setMenu(undefined), []);
  const seq = useRef(0);
  const owner = active ? current : undefined;
  const files = owner && sessionFilesFor(topic.id, identity(owner));
  const fileButton = files && <FileButton files={files} />;
  const side = files && owner && <SessionFilePane key={identity(owner)} files={files}
    topic={topic} refreshToken={refreshToken} notify={notify} />;
  const archived = rows.filter((p) => p.archived);
  const chosenRow = useRef<HTMLDivElement>(null);
  const reveal = useRef(false);
  const updateStatus = useCallback((screen: Screen) => {
    const value = screen.update ?? (screen.blocked ? "blocked" : screen.status);
    const page = pages.current.find((p) => p.id === screen.id && p.label === screen.label);
    if (!page) return;
    const title = !page.localTitle && screen.nativeTitle ? screen.nativeTitle : page.title;
    if (page.status === value && page.title === title && page.nativeTitle === screen.nativeTitle) return;
    pages.current = pages.current.map(p => p === page ? { ...page, title, localTitle: page.localTitle ?? false, nativeTitle:screen.nativeTitle, status:value } : p);
    setRows(pages.current);
    if (page.title !== title) {
      try { localStorage.setItem(storageKey, pageIndex(pages.current)); } catch { /* Recover from Herdr next time. */ }
    }
  }, [storageKey]);
  // A terminal opened to resolve a prompt is temporary. A manual tab choice wins.
  useEffect(() => {
    if (!active || mode !== "guided" || !id) return;
    let alive = true;
    async function check() {
      if (!document.hidden) {
        try {
          const s: Screen = await window.dashbear.desk("view", { topic: topic.id, id });
          if (alive && (s.startup || s.rate || (s.dialog && s.dialog.kind !== "readonly") || (s.ready && !s.blocked))) {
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
    pruneSessionFiles(topic.id, new Set(next.map(identity)));
    setRows(next);
    try {
      const serialized = pageIndex(next);
      if (localStorage.getItem(storageKey) !== serialized) localStorage.setItem(storageKey, serialized);
    } catch {
      notify("无法保存会话名称和归档信息，重启后可能丢失。", true);
    }
  }
  // Track foreground visits by identity, independently of Herdr ordering,
  // title refreshes and status polling. Never reorder the routing array.
  const visiting = loaded ? active ? current : shown ? leader : undefined : undefined;
  useEffect(() => {
    if (!visiting) return;
    const next = visitPage(pages.current, visiting.id, visiting.label);
    if (next !== pages.current) {
      reveal.current = active;
      save(next);
    }
  }, [topic.id, visiting?.id, visiting?.label, active]);

  function pick(page?: Page) {
    const next = page?.id ?? "";
    setId(next);
    selected.set(topic.id, next);
    setMode(page && !["codex", "claude"].includes(page.kind) ? "terminal" : "chat");
  }
  function select(page: Page) {
    if (starting.current) starting.current.focus = false;
    if (!active) activate();
    if (page.id !== id || !active) pick(page);
  }

  function transfer(before: Page, after: Page) {
    const key = draftKey(topic.id, before.id, before.label);
    const dest = draftKey(topic.id, after.id, after.label);
    if (drafts.has(key) && !drafts.has(dest)) {
      drafts.set(dest, drafts.get(key)!);
      drafts.delete(key);
    }
    moveSessionFiles(topic.id, identity(before), identity(after));
    if (leaderRef.current && identity(leaderRef.current) === identity(before)) state.choose(after);
  }
  // Repair pre-upgrade failed forks only after the list is interactive.
  // Matching titles alone never prove ancestry. An explicit restore wins.
  async function repairForks(rows: Page[], ticket:number) {
    const candidates = rows.filter(p=>p.kind==="codex" && !p.archived && p.nativeTitle);
    const counts = new Map<string,number>();
    for (const p of candidates) counts.set(p.nativeTitle!, (counts.get(p.nativeTitle!)||0)+1);
    const ids = candidates.filter(p=>counts.get(p.nativeTitle!)!>1).map(({id,label})=>({id,label}));
    if (!ids.length) return;
    const pairs: {before:string;after:string}[] = await window.dashbear.desk("predecessors",{topic:topic.id,ids})
      .catch(()=>[]);
    if (seq.current !== ticket || !pairs?.length) return;
    let next = pages.current;
    for (const pair of pairs) {
      const old = next.find(p=>p.label===pair.before);
      const child = next.find(p=>p.label===pair.after);
      if (!old || !child || old.archived || child.archived || old.successor===child.label ||
          old.localTitle || child.localTitle || ["working","blocked"].includes(old.status) ||
          ["working","blocked"].includes(child.status)) continue;
      transfer(old,child);
      next = next.map(p => p===old ? {...p,archived:true,successor:child.label} : p);
      if (selected.get(topic.id)===old.id) pick(child);
    }
    if (next!==pages.current) save(next);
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
      const page = next.find((p) => p.id === want && !p.archived) ?? latestOpen(next);
      if (!loaded || page?.id !== selected.get(topic.id)) pick(page);
      setLoaded(true);
      void repairForks(next,ticket);
    } catch (e) {
      if (ticket === seq.current) setNotice(message(e));
    } finally {
      if (ticket === seq.current) setLoading(false);
    }
  }
  // Opening chat validates the cached index; the collapsed bubble never polls.
  useEffect(() => {
    let timer: number | undefined;
    if (active || shown) void load();
    else {
      setLoading(false);
      // Refresh cached sidebar names once, off the topic's critical path.
      // A hidden or disconnected CLI must not erase the local index.
      if (!loaded && pages.current.some(p => !p.archived && !p.localTitle)) {
        const ticket = ++seq.current;
        timer = window.setTimeout(async () => {
          if (ticket !== seq.current || document.hidden) return;
          try {
            const live: Session[] = await window.dashbear.desk("list", { topic: topic.id });
            if (ticket !== seq.current) return;
            const names = new Map(live.map(s => [identity(s), s.nativeTitle]));
            const next = pages.current.map(p => {
              const nativeTitle = names.get(identity(p));
              return nativeTitle && !p.localTitle ? { ...p, title: nativeTitle, nativeTitle } : p;
            });
            if (next.some((p, i) => p.title !== pages.current[i]?.title)) save(next);
          } catch { /* Opening chat retries with diagnostics. */ }
        }, 250);
      }
    }
    return () => {
      window.clearTimeout(timer);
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
    if (busy || starting.current) return;
    if (!active) activate();
    const token = crypto.randomUUID();
    const job = { focus: true, unsubscribe: () => {} };
    starting.current = job;
    setLaunch({kind:k});
    setNotice("");
    let opened = false;
    function accept(session: Session) {
      if (opened || starting.current !== job || session.kind !== k) return;
      opened = true;
      // A list started before workspace creation may still be in flight.
      ++seq.current;
      setLoading(false);
      const prior = pages.current;
      const next = reconcilePages(prior, [...prior.filter(p => p.id !== session.id), session]);
      save(next);
      setLoaded(true);
      setLaunch({kind:k, session});
      if (job.focus) {
        reveal.current = true;
        pick(next.at(-1));
      }
      if (!loaded) void load();
    }
    try {
      job.unsubscribe = window.dashbear.onSessionOpened?.(token, accept) ?? job.unsubscribe;
      const data = await window.dashbear.desk("create", { topic: topic.id, kind: k, token });
      if (starting.current !== job) return;
      if (data.need) {
        if (job.focus) setManage(data.need);
        else notify("请先安装 " + toolName(data.need), true);
        return;
      }
      if (data.session) accept(data.session);
      else if (!opened) await load(job.focus ? data.id : undefined);
      if (data.note && !(["claude", "codex"].includes(k) && data.note.includes("agent_not_ready")))
        notify(data.note, true);
    } catch (e) {
      if (starting.current === job) {
        if (job.focus) setNotice(message(e));
        else notify(message(e), true);
      }
    } finally {
      if (starting.current === job) {
        job.unsubscribe();
        starting.current = null;
        setLaunch(undefined);
      }
    }
  }
  async function resumed(result: Resumed, origin?: Page) {
    const ticket = ++seq.current;
    const live: Session[] = await window.dashbear.desk("list", { topic: topic.id }).catch(() => []);
    if (ticket !== seq.current || !live.some(s => s.id === result.id)) {
      notify("已启动恢复窗口，请重新打开会话列表查看。");
      return;
    }
    setLoading(false);
    let next = reconcilePages(pages.current, live);
    const before = origin && next.find(p => identity(p) === identity(origin));
    const after = next.find(p => p.id === result.id)!;
    if (before && result.linked && before.kind === after.kind) {
      transfer(before,after);
      const replacement = { ...after, title: before.title, localTitle: before.localTitle ?? false };
      next = next.map(p => p === before ? replacement : p === after ? { ...before, archived: true, successor:after.label } : p);
      notify("已接续，原窗口保留在「已归档」。");
    } else if (!result.ready) {
      notify("新窗口尚未就绪，请查看启动提示。原会话已保留。");
    }
    reveal.current = true;
    save(next);
    setLoaded(true);
    if (!active && !shown) activate();
    pick(after);
    if (!result.ready && result.note && !result.note.includes("agent_not_ready")) setMode("terminal");
  }

  function change(page: Page, patch: Partial<Pick<Page, "archived" | "title">>) {
    const latest = pages.current.find((p) => p.id === page.id && p.label === page.label);
    if (!latest) return;
    const updated = { ...latest, ...patch };
    if (patch.title !== undefined) updated.localTitle = true;
    save(pages.current.map((p) => (p.id === page.id ? updated : p)));
    if (patch.archived === true) {
      if (page.id === id) pick(selectionAfterRemoval(pages.current, page.id));
      notify("已归档，后台进程继续运行。可在「已归档」中恢复。");
    } else if (patch.archived === false) {
      reveal.current = true;
      select(updated);
    }
  }
  async function rename(page: Page, title: string) {
    if (title === page.title) return;
    change(page, { title });
    if (page.kind !== "codex") return;
    // Don't block the UI on the CLI. The local alias survives unsupported versions.
    const ok = await window.dashbear.desk("rename", { topic:topic.id, id:page.id, label:page.label, title })
      .catch(() => false);
    const latest = pages.current.find(p => p.id === page.id && p.label === page.label);
    if (!latest || latest.title !== title) return;
    notify(ok ? "已同步到 Codex。" : "名称已保存在 DashBear，未能同步到 Codex。");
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
  function groups(list: Page[]) {
    return byTool(list).map(([kind, items]) => (
      <section key={kind} className="wb-tool-group" aria-label={toolName(kind)}>
        <div className="wb-tool-label"><ToolIcon kind={kind} />{toolName(kind)}</div>
        {items.map(row)}
      </section>
    ));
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
          {active && !page.archived && ["working","blocked","installing","starting","failed"].includes(page.status) &&
            <small data-state={page.status}>{status[page.status]}</small>}
        </button>
        {canLead(page) && <button className="db-icon-btn ld-flag"
          aria-label={page.title + (leader === page ? "，已标记为 Bear" : "，标记为 Bear")} aria-pressed={leader === page}
          title={leader === page ? "已标记为 Bear" : "标记为 Bear"} disabled={busy || state.pending}
          onClick={() => state.choose(page)}><Flag filled={leader === page}/></button>}
        <button
          className="db-icon-btn wb-more"
          aria-label={page.title + " 的更多操作"}
          title="更多操作"
          aria-expanded={menu?.page?.id === page.id}
          disabled={busy || loading || !!opening(page)}
          onClick={(e) => toggleMenu(e.currentTarget, page)}
        >
          •••
        </button>
      </div>
    );
  }
  const target = menu?.page;
  const archiveOpen = menu?.archive && !target;
  return (
    <ActivityTopic.Provider value={topic}>
      <LeaderOverlay state={state} active={active} topicName={topic.title}
        status={leader ? status[leader.status] || toolName(leader.kind) : ""}
        saved={() => { if (leader !== current || mode !== "chat") notify("已保存到本课题的待发批注。"); }}
        visit={() => { state.show(false); if (leader) pick(leader); if (!active) activate(); }}>
        {leader && (notice || missingRuntime ? <div className="ld-empty">
          {notice || "未检测到 Herdr，请进入会话检查运行环境。"}
          <button className="db-btn" onClick={() => void load()}>重新连接</button>
        </div> : !loaded ? <div className="ld-empty">正在连接会话…</div> : <Chat opening={opening(leader)} key={identity(leader)} title={leader.title} topic={topic.id} id={leader.id} label={leader.label}
          resume={target => setResuming({ page: leader, target })} annotations={state} onScreen={updateStatus}
          terminal={(guided) => { state.show(false); pick(leader); setMode(guided ? "guided" : "terminal"); activate(); }}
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
          {archived.length > 0 && (
            <button type="button" className="db-icon-btn wb-archive-button"
              title={`已归档会话 · ${archived.length}`} aria-label="已归档会话"
              aria-expanded={!!menu?.archive} disabled={busy}
              onClick={e=>{
                const anchor=e.currentTarget;
                setMenu(m=>m?.archive ? undefined : {anchor,archive:true});
              }}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="4.5" rx="1.4"/>
                <path d="M5 8.5v10A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-10M10 12.5h4"/>
              </svg>
            </button>
          )}
          <button
            className="db-icon-btn wb-add"
            title="新建会话"
            aria-label="新建会话"
            aria-expanded={!!menu && !target && !menu.archive}
            disabled={busy || !!launch}
            onClick={(e) => {
              if (!active) activate();
              toggleMenu(e.currentTarget);
            }}
          >
            {launch ? <span className="wb-spinner" /> : "+"}
          </button>
        </div>
        {launch && (!active || !current || !opening(current)) &&
          <div className="wb-launch" role="status"><ToolIcon kind={launch.kind} />正在启动 {toolName(launch.kind)}…</div>}
        {groups(rows.filter(p => !p.archived))}
      </div>
      {menu && (
        <SessionMenu key={archiveOpen ? "archive" : "actions"} anchor={menu.anchor} close={dismiss}
          variant={archiveOpen ? "archive" : undefined}>
          {archiveOpen ? (
            <>
              <div className="wb-archive-head">已归档会话<span>{archived.length}</span></div>
              {byTool(archived).map(([kind,items])=>(
                <section key={kind} aria-label={toolName(kind)}>
                  <div className="wb-tool-label"><ToolIcon kind={kind}/>{toolName(kind)}</div>
                  {items.map(page=>(
                    <div className="wb-archive-entry" key={identity(page)}>
                      <button type="button" title={"恢复「"+page.title+"」"} disabled={busy}
                        onClick={()=>change(page,{archived:false})}>
                        <span>{page.title}</span><span>恢复</span>
                      </button>
                      <button type="button" data-keep="" aria-label={page.title+" 的更多操作"} disabled={busy || loading}
                        onClick={()=>setMenu({...menu,page})}>•••</button>
                    </div>
                  ))}
                </section>
              ))}
            </>
          ) : target ? (
            <>
              {menu.archive && <button type="button" data-keep="" onClick={()=>setMenu({...menu,page:undefined})}>‹ 已归档会话</button>}
              <button onClick={() => setEditing(target)}>重命名</button>
              {target.kind !== "shell" && <button onClick={() => setResuming({page: target})}>
                {["codex","claude"].includes(target.kind) ? "恢复或切换模型" : "按原生 ID 恢复"}
              </button>}
              {target.localTitle && target.nativeTitle && <button onClick={() => save(pages.current.map(p =>
                p.id === target.id && p.label === target.label && p.nativeTitle ?
                  { ...p, title:p.nativeTitle, localTitle:false } : p))}>跟随原会话名称</button>}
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
                <button key={k} data-create={k} onClick={() => void open(k)}>
                  <ToolIcon kind={k} /> {toolName(k)}
                </button>
              ))}
              <button onClick={() => void open("shell")}>Shell</button>
              <hr />
              {tools.some(t => t.selected && t.id !== "herdr") &&
                <button onClick={() => setResuming({})}>恢复已有会话</button>}
              <button onClick={() => setManage("all")}>{globalViewTitles.agents}</button>
            </>
          )}
        </SessionMenu>
      )}
      {resuming && <ResumeSession topic={topic.id} page={resuming.page} target={resuming.target}
        tools={tools.filter(t => t.selected && t.id !== "herdr").map(t => t.id)}
        done={resumed} close={() => setResuming(undefined)} />}
      {editing && (
        <Rename
          page={editing}
          close={() => setEditing(undefined)}
          save={(title) => void rename(editing, title)}
        />
      )}
      {active &&
        stage?.dataset.sessionTopic === topic.id &&
        createPortal(
          <div className="db-topic-slot wb-split">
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
                  {current.kind !== "shell" && <button className="db-btn ghost wb-resume-button" disabled={!!launch}
                    onClick={() => setResuming({page: current})}>
                    {["codex","claude"].includes(current.kind) ? "恢复 / 切换模型" : "恢复会话"}
                  </button>}
                  {fileButton}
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
                  <h2>{launch ? "正在启动 " + toolName(launch.kind) + "…" : loading ? "正在连接…" :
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
                    disabled={busy || loading || !!launch}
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
                  showChat={() => setMode("chat")}
                  configure={() => configure(current.kind)}
                />
              ) : (
                <Chat
                  key={identity(current)}
                  opening={opening(current)}
                  resume={target => setResuming({page: current, target})}
                  label={current.label}
                  title={current.title}
                  annotations={leader === current ? state : undefined}
                  id={id}
                  onScreen={updateStatus}
                  topic={topic.id}
                  terminal={(guided) => setMode(guided ? "guided" : "terminal")}
                  configure={() => configure(current.kind)}
                />
              )}
            </div>
          </section>
          {side}
          </div>,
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
    </ActivityTopic.Provider>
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
        <small className="wb-muted">{page.kind === "codex"
          ? "核对到原线程时同步到 Codex，否则仅在 DashBear 生效。"
          : "仅更改 DashBear 中的显示名称。"}</small>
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
