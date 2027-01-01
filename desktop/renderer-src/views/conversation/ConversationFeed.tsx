import React, { memo, useMemo, useState, type ReactNode } from "react";
import type { ChatScope, ChatSession } from "../../chat-types.js";
import { ActivityIcon, ChevronRightIcon, CloseIcon, SearchIcon, ShieldFileIcon, TerminalIcon, WrenchIcon } from "../../icons.js";
import { Markdown, RequestCard } from "../page-chat/MessageContent.js";
import { InlinePreview } from "../interactive/InlinePreview.js";
import { interactiveBlocks } from "./interactiveBlocks.js";
import {
  category, elapsed, turnTime, toolKind, conversationTurns, dispatchLayout,
  type DispatchBatch, type DispatchDock, type Entry, type Group, type Turn,
} from "./work.js";
import "./conversation.css";

type ParsedReceipt = {
  kind: "report" | "approval" | "question";
  ok: boolean;
  title: string;
  sessionId?: string;
  runId?: string;
  preview: string;
  body: string;
};

function stripMarkdownPreview(raw: string): string {
  for (const line of raw.split(/\r?\n/)) {
    const clean = line
      .replace(/^#+\s*/, "")
      .replace(/^[-*>\d.]+\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[`*_~]/g, "")
      .trim();
    if (clean && !/^[-|:\s]+$/.test(clean)) {
      return clean.length > 76 ? clean.slice(0, 75) + "…" : clean;
    }
  }
  return "";
}

function parseSubsessionReceipt(text: string): ParsedReceipt | null {
  const trimmed = text.trim();
  const batchMatch = /^【子会话批量回报（共\s*(\d+)\s*条）】[^\n]*\s*([\s\S]*)$/.exec(trimmed);
  if (batchMatch) {
    const count = Number(batchMatch[1]) || 0;
    const body = (batchMatch[2] || "").trim();
    const hasApproval = body.includes("【子会话审批请求】");
    const hasQuestion = body.includes("【子会话提问】");
    const errCount = (body.match(/已中断出错。/g) || []).length;
    const okCount = (body.match(/已完成本轮执行。/g) || []).length;
    const summaryParts = [
      okCount ? `${okCount} 条已完成` : "",
      errCount ? `${errCount} 条中断` : "",
      hasApproval ? "含权限代审" : "",
      hasQuestion ? "含派工提问" : "",
    ].filter(Boolean);
    return {
      kind: hasApproval ? "approval" : hasQuestion ? "question" : "report",
      ok: errCount === 0,
      title: `子会话批量回报 · ${count} 条`,
      preview: summaryParts.join(" · ") || "点击展开查看合并回报详情",
      body: body || trimmed,
    };
  }

  const reportMatch = /^【子会话自动回报】执行者「([^」]+)」(?:（([^）]+)）)?已(完成本轮执行|中断出错)。\s*([\s\S]*)$/.exec(trimmed);
  if (reportMatch) {
    const title = reportMatch[1]!.trim();
    const meta = reportMatch[2] || "";
    const ok = reportMatch[3] === "完成本轮执行";
    const sessionId = /sessionId:\s*([^,，\s）]+)/.exec(meta)?.[1];
    const runId = /runId:\s*([^,，\s）]+)/.exec(meta)?.[1];
    const rest = (reportMatch[4] || "")
      .replace(/^以下为对方回报摘录（[^）]*）：\s*/, "")
      .trim();
    return {
      kind: "report",
      ok,
      title,
      sessionId,
      runId,
      preview: stripMarkdownPreview(rest) || (ok ? "已完成执行，点击展开查看完整回执" : "执行中断，点击查看错误详情"),
      body: rest || "（执行者未返回正文，请核对产出文件）",
    };
  }

  const questionMatch = /^【子会话提问】执行者「(.+?)」（sessionId: ([^）]+)）/.exec(trimmed);
  if (questionMatch) {
    try {
      const questions: { text: string }[] = JSON.parse(/^问题清单：(.+)$/m.exec(trimmed)?.[1] || "");
      const body = questions.map((q) => q.text).join("\n\n");
      return {
        kind: "question", ok: true, title: questionMatch[1]!, sessionId: questionMatch[2]!,
        preview: stripMarkdownPreview(body), body,
      };
    } catch {
      return null;
    }
  }
  const approvalMatch = /^【子会话审批请求】执行者「([^」]+)」(?:（([^）]+)）)?在推进任务时触发操作确认：\s*([\s\S]*)$/.exec(trimmed);
  if (approvalMatch) {
    const title = approvalMatch[1]!.trim();
    const meta = approvalMatch[2] || "";
    const sessionId = /sessionId:\s*([^,，\s）]+)/.exec(meta)?.[1];
    const rest = (approvalMatch[3] || "").trim();
    const op = /待确认操作：([^\n]+)/.exec(rest)?.[1]?.trim() || "";
    const cleanBody = rest.replace(/\n请依据你下达的任务边界与安全红线审阅此操作：[\s\S]*$/, "").trim();
    return {
      kind: "approval",
      ok: true,
      title,
      sessionId,
      preview: op ? (op.length > 76 ? op.slice(0, 75) + "…" : op) : "触发操作权限审阅",
      body: cleanBody || rest,
    };
  }
  return null;
}

const SubsessionReceiptCard = memo(function SubsessionReceiptCard({
  receipt,
  origin,
}: {
  receipt: ParsedReceipt;
  origin: { topicId: string; sessionId?: string; messageId?: string };
}) {
  const state = receipt.kind === "approval" ? "approval" : receipt.ok ? "ok" : "error";
  const badgeLabel =
    receipt.kind === "approval" ? "权限代审" : receipt.kind === "question" ? "派工提问" :
    receipt.ok ? "子会话回报" : "执行中断";
  return (
    <details className="ct-receipt" data-state={state}>
      <summary>
        <span className="ct-receipt-badge">
          {receipt.kind === "approval" ? (
            <ShieldFileIcon size={12} />
          ) : (
            <span className="ct-receipt-dot" aria-hidden="true" />
          )}
          {badgeLabel}
        </span>
        <span className="ct-receipt-title" title={receipt.title}>
          {receipt.title}
        </span>
        <span className="ct-receipt-preview" title={receipt.preview}>
          {receipt.preview}
        </span>
        {receipt.runId && <span className="ct-receipt-tag">{receipt.runId.slice(0, 14)}</span>}
        <ChevronRightIcon className="ct-chevron" />
      </summary>
      <div className="ct-receipt-body">
        <div className="ct-receipt-content">
          <Markdown text={receipt.body} origin={origin} />
        </div>
        {(receipt.sessionId || receipt.runId) && (
          <div className="ct-receipt-foot">
            {receipt.sessionId && <span>子会话 {receipt.sessionId.slice(0, 12)}</span>}
            {receipt.runId && <span>Run {receipt.runId}</span>}
          </div>
        )}
      </div>
    </details>
  );
});

const labels = {
  completed: "已完成",
  failed: "失败",
  running: "执行中",
  declined: "已拒绝",
  cancelled: "已取消",
  unknown: "未收到结果",
};

function activityStats(rows: Entry[]) {
  const counts = new Map<keyof typeof labels, number>();
  let total = 0;
  for (const { tool } of rows) {
    if (!tool) continue;
    total++;
    if (tool.status !== "completed") counts.set(tool.status, (counts.get(tool.status) || 0) + 1);
  }
  return total ? [total + " 次调用", ...[...counts].map(([k, n]) => n + " 次" + labels[k])].join(" · ") : "工作过程";
}

function GroupTitle({ rows }: { rows: Entry[] }) {
  const tools = rows.flatMap(m => m.tool ? [m.tool] : []);
  const first = tools[0];
  const common = first && tools.every(t => category(t) === category(first)) ? first : undefined;
  const kind = common && toolKind(common);
  const running = tools.some(t => t.status === "running");
  const count = tools.length;
  const title = !count ? "推理活动"
    : kind === "command" ? (running ? "正在执行 " : "执行了 ") + count + " 条命令"
    : kind === "search" ? (running ? "正在搜索 " : "搜索了 ") + count + " 次"
    : kind === "file" ? count + " 次文件操作"
    : tools.every(t => /^(research_|dashbear_)/.test(t.name)) ? "调用了 " + count + " 次 DashBear 工具"
    : (running ? "正在调用 " : "使用了 ") + count + " 次工具";
  return (
    <>
      <CallIcon tool={common} />
      <span>{title}</span>
    </>
  );
}

function CallIcon({ tool }: { tool: Entry["tool"] }) {
  const kind = tool && toolKind(tool);
  const Icon = !tool
    ? ActivityIcon
    : kind === "command"
      ? TerminalIcon
      : kind === "search"
        ? SearchIcon
        : WrenchIcon;
  return <Icon size={14} />;
}

// 段内工具组单独开合。大组首次展开时再挂载，历史定位也能同步打开。
function Fold({
  anchor,
  title,
  children,
}: {
  anchor: string;
  title: ReactNode;
  children: ReactNode | (() => ReactNode);
}) {
  const [open, set] = useState(false);
  return (
    <details
      className="ct-group"
      open={open}
      onToggle={(e) => {
        if (open !== e.currentTarget.open) set(e.currentTarget.open);
      }}
    >
      <summary data-fold-anchor={anchor}>
        {title}
        <ChevronRightIcon className="ct-chevron" />
      </summary>
      <div className="ct-steps">{typeof children === "function" ? open && children() : children}</div>
    </details>
  );
}

// 整轮控制中间文字与调用。最终答复和需要用户处理的消息留在开关外；
// 工具阶段推送的「待你决策」卡片统一落在对应回答之后（遇轮内插话先结算前段），便于先看结论再拍板。
function TurnRows({ turn, messages, live, title, stats, reveal, row, group, prompt, before }: {
  stats: string;
  prompt: boolean;
  turn: Turn;
  messages: readonly Entry[];
  live: boolean;
  title: ReactNode;
  reveal: { id: string } | undefined;
  row: (index: number) => ReactNode;
  before: Map<number, ReactNode[]>;
  group: (range: Group) => ReactNode;
}) {
  const prefix = React.useId();
  // 每次定位是独立的请求，手动收起优先于旧的定位请求。
  const [choice, set] = useState<{ open: boolean; live: boolean; reveal: typeof reveal }>();
  const open = reveal && choice?.reveal !== reveal ? true : choice?.live === live ? choice.open : live;
  const controls = turn.activities.map((_, i) => prefix + i);
  const output: ReactNode[] = [];
  const deferredDecisions: ReactNode[] = [];
  const flushDecisions = () => {
    if (!deferredDecisions.length) return;
    output.push(...deferredDecisions);
    deferredDecisions.length = 0;
  };
  const emitRow = (idx: number) => {
    const m = messages[idx]!;
    if (m.type === "user") flushDecisions();
    if (before.has(idx)) output.push(before.get(idx));
    if (m.type === "notice" && m.decision) {
      deferredDecisions.push(row(idx));
      return;
    }
    output.push(row(idx));
  };
  let i = prompt ? turn.start + 1 : turn.start;
  for (const [index, part] of turn.activities.entries()) {
    while (i < part.start) emitRow(i++);
    if (before.has(part.start)) output.push(before.get(part.start));
    output.push(
      <div key={part.id} id={controls[index]} hidden={!open}
        className={part.kind === "reply" ? "ct-interim ct-activities" : "ct-work ct-activities"}>
        {part.kind === "reply" ? row(part.start) : group(part)}
      </div>,
    );
    i = part.end;
  }
  while (i < turn.end) emitRow(i++);
  flushDecisions();
  return (
    <>
      {prompt && before.get(turn.start)}
      {prompt && row(turn.start)}
      {!!controls.length && (
        <div className="ct-work">
          <button
            type="button"
            title={stats}
            aria-expanded={open}
            aria-controls={controls.join(" ")}
            data-fold-anchor={turn.activities[0]!.id}
            onClick={() => set({ open: !open, live, reveal })}
          >
            {title}
            <ChevronRightIcon className="ct-chevron" />
          </button>
        </div>
      )}
      {output}
    </>
  );
}

function ToolInfo({ tool }: { tool: NonNullable<Entry["tool"]> }) {
  const { name, server, input, detail, error, diff, exitCode, outputState, status } = tool;
  const kind = toolKind(tool);
  const failed = status === "failed";
  const toolName = !tool.kind && kind !== "other" ? category(tool) : name;
  const inputLabel = kind === "command" ? "命令" : kind === "search" ? "检索内容" : kind === "file" ? "文件" : "参数";
  return (
    <div className="ct-info">
      <div className="ct-info-name">{server && server + " / "}{toolName}</div>
      {input && <><b>{inputLabel}</b><pre>{input}</pre></>}
      {exitCode != null && <div>退出码 {exitCode}</div>}
      {error && <><b>错误</b><pre data-state="failed">{error}</pre></>}
      {detail && detail !== error && (
        <><b>{failed && !error ? "失败回执" : "返回结果"}</b><pre>{detail}</pre></>
      )}
      {diff && <><b>变更摘要</b><pre>{diff}</pre></>}
      {outputState === "truncated" ? "仅显示部分结果"
        : outputState === "hidden" ? "结果已隐藏"
        : !detail && !diff && !error && (
          status === "running" ? "等待结果" :
          status === "unknown" ? "没有收到结束回执" :
          status === "cancelled" ? "调用已取消" :
          status === "declined" ? "调用未获批准" :
          failed ? "回执中没有可显示的失败说明" :
          outputState === "empty" ? "没有输出" : "这条记录没有保存输出"
        )}
    </div>
  );
}

const actionNames: Record<string, string> = {
  research_list_runs: "查询 Run 列表",
  research_get_run: "读取 Run",
  research_get_run_progress: "查看 Run 进展",
  research_get_topic: "查看课题",
  research_get_guidance: "读取课题指导",
  dashbear_propose_expert: "提出专家派工建议",
  dashbear_open_pane: "在右栏打开",
  dashbear_ask_user: "推送待决策选项",
  dashbear_review_worker_approval: "代审子会话权限请求",
  dashbear_answer_worker_question: "回复派工提问",
  literature_get_guidance: "读取文献指导",
};

const Activity = memo(function Activity({ m }: { m: Entry }) {
  const t = m.tool;
  const kind = t && toolKind(t);
  const plainInput = t?.input && (kind === "command" || kind === "search");
  const label = !t
    ? m.type === "thinking" ? "推理活动" : "工具调用"
    : plainInput ? t.input
    : !t.kind && kind !== "other" ? category(t) : Object.hasOwn(actionNames, t.name) ? actionNames[t.name]! : t.name;
  const outcome = t && (t.exitCode != null
    ? "退出码 " + t.exitCode + (t.status === "completed" || t.status === "failed" ? "" : " · " + labels[t.status])
    : labels[t.status]);

  return (
    <details className="bc-activity ct-call" data-history={m.id}>
      <summary>
        <CallIcon tool={t} />
        <span title={t?.kind && label !== t.name ? t.name + " · " + label : label}>{label}</span>
        {t && (
          <small data-state={t.status}>
            {outcome}
            {t.durationMs != null && " · " + elapsed(t.durationMs)}
          </small>
        )}
        <ChevronRightIcon className="ct-chevron" />
      </summary>
      {m.type === "thinking" ? (
        <div>模型报告了推理活动，私有推理内容不保存在会话中。</div>
      ) : !t ? (
        <div>这条记录没有可核对的工具标识。</div>
      ) : (
        <ToolInfo tool={t} />
      )}
    </details>
  );
});

const AssistantBody = memo(function AssistantBody({
  text, topicId, sessionId, messageId, topicLinksOnly, streaming,
}: ChatScope & { text: string; messageId: string; topicLinksOnly: boolean; streaming: boolean }) {
  const origin = topicLinksOnly ? { topicId } : { topicId, sessionId, messageId };
  const parts = interactiveBlocks(text, streaming);
  if (typeof parts[0] === "string" && parts.length === 1) return <Markdown text={text} origin={origin} />;
  return (
    <div data-note-body="">
      {parts.map((part, i) => typeof part === "string" ? (
        <Markdown key={"text:" + i} text={part} origin={origin} />
      ) : (
        <div key={part.index} data-no-annotation="">
          <InlinePreview {...part} topicId={topicId} sessionId={sessionId} messageId={messageId} />
        </div>
      ))}
    </div>
  );
});

type Props<M extends Entry> = {
  messages: M[];
  session?: Pick<ChatSession, "sessionId" | "reportQueue">;
  earlier?: boolean;
  later?: boolean;
  reveal?: { id: string } | undefined;
  scope: (m: M) => ChatScope;
  active: (m: M) => boolean;
  canUpgradePermission?: boolean;
  topicLinksOnly?: boolean;
  dispatchDock?: DispatchDock<M> & {
    locate: (id: string) => void;
    reveal: (() => void) | null;
  };
  dispatchView?: {
    key: string | undefined;
    select: (key?: string) => void;
    scroll: React.RefObject<HTMLDivElement | null>;
    locate: (id: string) => void;
    readOrigin: (id: string) => Promise<M[]>;
  };
  sessionTitle?: (id: string) => string | undefined;
  decorate: (m: M, i: number, body: ReactNode) => ReactNode;
};

// 两种聊天共用消息顺序、正文、审批与工作过程。外层仅补充各自的身份和操作。
export function ConversationFeed<M extends Entry>(props: Props<M>) {
  const { feed, dock, drawer } = useConversationFeed(props);
  return <>{feed}{dock}{drawer}</>;
}

// 详情和主记录是两个滚动区。由会话决定详情的定位范围，不触碰工作台分栏。
export function useConversationFeed<M extends Entry>(props: Props<M>) {
  const { messages, session, later, reveal, dispatchView, dispatchDock } = props;
  const { rows, indices, batches, pinned, byKey } = useMemo(
    () => dispatchLayout(messages, session, later, dispatchDock, dispatchView?.key),
    [messages, session?.sessionId, session?.reportQueue, later, !!dispatchDock, dispatchDock?.anchors, dispatchDock?.tail, dispatchView?.key]);
  const [choice, setChoice] = useState<{ key: string | undefined; reveal: typeof reveal }>();
  const activeKey = dispatchView ? dispatchView.key : choice?.reveal === reveal ? choice?.key :
    reveal && [...byKey.values()].find(b => b.messages.some(m => m.id === reveal.id))?.key;
  const open = dispatchView?.select ?? ((key?: string) => setChoice({ key, reveal }));
  const selected = activeKey ? byKey.get(activeKey) : undefined;
  const inDock = !!selected && pinned.includes(selected);
  const trigger = React.useRef<HTMLButtonElement | null>(null);
  const panelId = React.useId();
  // 翻页或切换批次后，不让已移出窗口的详情阻止主聊天确认已读。
  React.useEffect(() => {
    if (!selected) {
      trigger.current = null;
      if (activeKey) open(undefined);
    }
  }, [activeKey, !!selected]);
  const bar = (batch: DispatchBatch<M>, docked = false) => (
    <DispatchBar key={docked ? "dock" : batch.key} batch={batch} batches={docked ? pinned : [batch]}
      sessionTitle={props.sessionTitle} expanded={docked ? inDock : selected === batch} panelId={panelId}
      choose={button => {
        const closing = (docked ? inDock : selected === batch) && !dispatchDock?.reveal;
        dispatchDock?.reveal?.();
        trigger.current = closing ? null : button;
        open(closing ? undefined : batch.key);
      }} />
  );
  const close = () => {
    open(undefined);
    const panel = dispatchView?.scroll.current?.closest(".bc-conversation, .bc-stream");
    // 按 Esc 时原入口可能已归档或恢复，优先归还到本批现在的位置。
    const target = panel?.querySelector<HTMLButtonElement>(inDock ? ".ct-dispatch-dock button" :
      '.ct-dispatch[data-fold-anchor="' + CSS.escape(selected!.terminalId || selected!.id) + '"]');
    (target ?? trigger.current)?.focus({ preventScroll: true });
    trigger.current = null;
  };
  const feed = <FeedTurns {...props} messages={rows} indices={indices} batches={batches} bar={bar} />;
  const dock = pinned.length ? (
    <section className="ct-dispatch-dock" aria-label="当前派工">
      {bar(pinned.find(b => b.state === "waiting") ?? pinned[0]!, true)}
    </section>
  ) : null;
  const locate = dispatchDock?.locate ?? dispatchView?.locate;
  const drawer = selected && (
    <DispatchDrawer id={panelId} batch={selected} close={close}
      sessionTitle={props.sessionTitle} choices={inDock ? pinned : []} select={open}
      scroll={dispatchView?.scroll} focus={trigger.current?.isConnected === true}>
      {locate && (selected.indices[0] === -1 || selected.messages[0]?.id !== selected.id) && (
        <button className="ct-dispatch-locate" type="button" onClick={() => locate(selected.id)}>
          定位派工起点
        </button>
      )}
      {locate && selected.terminalId && !messages.some(m => m.id === selected.terminalId) && (
        <button className="ct-dispatch-locate" type="button" onClick={() => locate(selected.terminalId!)}>
          {selected.state === "completed" ? "定位最终汇报" : "定位中断处"}
        </button>
      )}
      <DispatchDetails {...props} batch={selected} />
    </DispatchDrawer>
  );
  return { feed, dock, drawer };
}

// 汇报可能独占尾页。仅在展开时补读起点所在页，不改变正文窗口或复用其消息操作下标。
function DispatchDetails<M extends Entry>({ batch, ...props }: Props<M> & { batch: DispatchBatch<M> }) {
  const [origin, setOrigin] = useState<M[]>();
  const read = !batch.messages.length && batch.terminalId && props.dispatchView?.readOrigin;
  React.useEffect(() => {
    if (!read) return;
    let current = true;
    void read(batch.id).then(messages => {
      if (current) setOrigin(dispatchLayout(messages, props.session).byKey.get(batch.key)?.messages ?? []);
    }, () => { if (current) setOrigin([]); });
    return () => { current = false; };
  }, [read, batch.key]);
  const messages = read ? origin : batch.messages;
  if (!messages) return <span role="status">正在读取派工过程…</span>;
  if (!messages.length && !batch.queued.length) return <span>当前未能读取派工过程。</span>;
  const indices = read ? messages.map(() => -1) : batch.indices;
  return <>
    {(props.later || indices.includes(-1) || (props.earlier && messages[0]?.id !== batch.id)) &&
      <span className="ct-dispatch-partial">仅显示已加载的记录</span>}
    <DispatchCounts messages={messages} queued={batch.queued} />
    <FeedTurns {...props} messages={messages} indices={indices}
      earlier={!!props.earlier && indices[0] === 0} />
  </>;
}

const dispatchTitles = {
  running: "正在派工中",
  completed: "派工已完成",
  interrupted: "派工中断",
  waiting: "等你确认",
};

function DispatchBadge({ state, summaryInterrupted, label }: Pick<DispatchBatch<Entry>, "state" | "summaryInterrupted"> & { label?: string | undefined }) {
  return <span className="ct-receipt-badge" data-state={state}>
    <span className="ct-receipt-dot" aria-hidden="true" />
    {label ?? (state === "interrupted" && summaryInterrupted ? "汇报中断" : state ? dispatchTitles[state] : "派工过程")}
  </span>;
}

function DispatchCounts({ messages, queued }: Pick<DispatchBatch<Entry>, "messages" | "queued">) {
  const workers = new Set<string>();
  let reports = 0;
  for (const m of messages) {
    if (m.dispatchedSessionId) workers.add(m.dispatchedSessionId);
    if (m.internalDispatch && m.type === "user") {
      const count = /^【子会话批量回报（共\s*(\d+)\s*条）】/.exec(m.text);
      reports += count ? Number(count[1]) : 1;
    }
  }
  const counts = [
    workers.size && workers.size + " 位执行者",
    reports && reports + " 条回报",
    queued.length && queued.length + " 条待交接",
  ].filter(Boolean).join(" · ");
  return counts ? <span className="ct-dispatch-count">{counts}</span> : null;
}

function batchTitle(batch: DispatchBatch<Entry>, sessionTitle: Props<Entry>["sessionTitle"]) {
  const first = batch.messages.find(m => m.dispatchedSessionId);
  return batch.title || (first?.dispatchedSessionId && sessionTitle?.(first.dispatchedSessionId)) ||
    first?.expertProposal?.task.slice(0, 32) || batch.queued[0]?.title || "派工记录";
}

function DispatchBar({ batch, batches, sessionTitle, expanded, panelId, choose }: {
  batch: DispatchBatch<Entry>;
  batches: DispatchBatch<Entry>[];
  sessionTitle: Props<Entry>["sessionTitle"];
  expanded: boolean;
  panelId: string;
  choose: (button: HTMLButtonElement) => void;
}) {
  const waiting = batches.filter(b => b.state === "waiting").length;
  const label = batches.length < 2 ? undefined :
    waiting ? `${batches.length} 批 · ${waiting} 批等你确认` : `${batches.length} 批派工中`;
  const title = batches.slice(0, 3).map(b => batchTitle(b, sessionTitle)).join("、") + (batches.length > 3 ? " 等" : "");
  return (
    <button className="ct-dispatch" type="button" aria-expanded={expanded}
      data-state={batch.state}
      aria-controls={expanded ? panelId : undefined} data-fold-anchor={batch.terminalId || batch.id}
      onClick={e => choose(e.currentTarget)} title={title + " · 查看派工过程"}>
      <DispatchBadge state={batch.state} summaryInterrupted={batch.summaryInterrupted} label={label} />
      <span className="ct-receipt-title">{title}</span>
      <span className="ct-dispatch-go">查看过程</span>
      <ChevronRightIcon className="ct-chevron" />
    </button>
  );
}

function DispatchDrawer({ id, batch, close, focus, scroll, children, choices, select, sessionTitle }: {
  scroll: React.Ref<HTMLDivElement> | undefined;
  id: string;
  batch: DispatchBatch<Entry>;
  choices: DispatchBatch<Entry>[];
  select: (key: string) => void;
  sessionTitle: Props<Entry>["sessionTitle"];
  close: () => void;
  focus: boolean;
  children: ReactNode;
}) {
  const exit = React.useRef<HTMLButtonElement>(null);
  const lastChoice = React.useRef<HTMLButtonElement | null>(null);
  const activeChoice = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    if (focus) exit.current?.focus({ preventScroll: true });
  }, [focus]);
  React.useLayoutEffect(() => {
    const item = activeChoice.current;
    const list = item?.parentElement;
    if (!item || !list) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [batch.key, choices.length]);
  React.useLayoutEffect(() => {
    // 用户正在切换批次时该批可能恰好交付。只接回消失的按钮焦点，避免影响输入框。
    const button = lastChoice.current;
    if (button && !button.isConnected) {
      if (button.ownerDocument.activeElement === button.ownerDocument.body)
        exit.current?.focus({ preventScroll: true });
      lastChoice.current = null;
    }
  }, [choices.length]);
  return (
    <aside className="ct-dispatch-panel" id={id} aria-label="派工过程"
      onKeyDown={e => {
        if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing ||
            (e.target as Element).closest(".bc-menu,dialog")) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}>
      <div className="ct-dispatch-head">
        <strong>派工过程</strong>
        <DispatchBadge state={batch.state} summaryInterrupted={batch.summaryInterrupted} />
        <span className="ct-receipt-title">{batchTitle(batch, sessionTitle)}</span>
        <button type="button" ref={exit} aria-label="关闭派工过程" title="关闭派工过程 (Esc)" onClick={close}>
          <CloseIcon size={16} />
        </button>
      </div>
      {choices.length > 1 && <div className="ct-dispatch-choices" role="group" aria-label="切换派工批次">
        {choices.map((item, i) => (
          <button type="button" key={item.key} ref={batch === item ? activeChoice : null}
            aria-pressed={batch === item} onClick={() => select(item.key)}
            onFocus={e => { lastChoice.current = e.currentTarget; }} onBlur={() => { lastChoice.current = null; }}>
            {i + 1} · {batchTitle(item, sessionTitle)}{item.state === "waiting" && " · 等你确认"}
          </button>
        ))}
      </div>}
      <div className="ct-dispatch-scroll" key={batch.key} ref={scroll} tabIndex={0} aria-label="派工记录">
        <div className="bc-feed ct-dispatch-body">
          {children}
          {batch.queued.map(item => (
            <div key={item.id} className="ct-dispatch-queued" title={[item.title, item.preview].filter(Boolean).join("\n")}>
              <span>待交接</span>
              <strong>{item.title}</strong>
              {item.preview && <span>{item.preview}</span>}
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}

function FeedTurns<M extends Entry>({
  messages,
  earlier,
  later,
  reveal,
  scope,
  active,
  canUpgradePermission,
  topicLinksOnly,
  decorate,
  indices,
  batches: history = [],
  bar,
}: Props<M> & { indices: number[] | undefined; batches?: DispatchBatch<M>[]; bar?: (batch: DispatchBatch<M>) => ReactNode }) {
  const turns = useMemo(() => conversationTurns(messages, earlier, later), [messages, earlier, later]);
  // 历史条直接插在对应正文之前，即使同一轮内先有一段插话答复。缺少收尾依据的旧条仍沿用原位置。
  const before = new Map<number, ReactNode[]>();
  const batches = history.filter(batch => {
    if (!batch.terminalId) return true;
    const items = before.get(batch.position) ?? [];
    items.push(bar!(batch));
    before.set(batch.position, items);
    return false;
  });
  function row(i: number) {
    const m = messages[i]!;
    const origin = scope(m);
    const stableRowId = m.type === "user" && m.clientOperationId ? "op:" + m.clientOperationId : m.id;
    const key = origin.sessionId + ":" + stableRowId;
    if (m.type === "tool" || m.type === "thinking") return <Activity key={key} m={m} />;
    const receipt = m.type === "user" && !m.request && m.internalDispatch !== false ? parseSubsessionReceipt(m.text) : null;
    const body = m.request ? (
      <RequestCard request={m.request} scope={origin} canUpgradePermission={canUpgradePermission} />
    ) : receipt ? (
      <SubsessionReceiptCard
        receipt={receipt}
        origin={topicLinksOnly ? { topicId: origin.topicId } : { ...origin, messageId: m.id }}
      />
    ) : m.type === "user" && !m.text.includes("](") && !/(?:dashbear|https?):\/\//i.test(m.text) ? (
      <span data-note-body="">{m.text}</span>
    ) : m.type === "assistant" ? (
      <AssistantBody text={m.text} topicId={origin.topicId} sessionId={origin.sessionId}
        messageId={m.id} topicLinksOnly={!!topicLinksOnly} streaming={active(m) && m.settled !== true} />
    ) : m.type === "user" ? (
      <Markdown text={m.text} origin={topicLinksOnly ? { topicId: origin.topicId } : { ...origin, messageId: m.id }} />
    ) : m.type === "notice" || m.type === "error" ? (
      <div className="bc-notice" role={m.type === "error" ? "alert" : "status"}>
        {m.text}
      </div>
    ) : null;
    return <React.Fragment key={key}>{decorate(m, indices?.[i] ?? i, body)}</React.Fragment>;
  }
  function group({ start, end }: Group) {
    if (end === start + 1) return row(start);
    const first = messages[start]!;
    const items = messages.slice(start, end);
    // 大组只在展开或需定位具体一条时创建内容，收起时不批量挂载输出。
    const calls = () => items.map((_, index) => row(start + index));
    const defer = items.length > 12 && !items.some((item) => item.id === reveal?.id);
    return (
      <Fold
        key={first.id}
        anchor={first.id}
        title={<GroupTitle rows={items} />}
      >
        {defer ? calls : calls()}
      </Fold>
    );
  }

  const hit = reveal ? messages.findIndex(item => item.id === reveal.id || item.request?.requestId === reveal.id) : -1;
  const output: ReactNode[] = [];
  let next = 0;
  for (const turn of turns) {
    const first = messages[turn.start]!;
    // 旧记录的首次派发常早于首答到达。两者同轮时让首答先显示。
    while (next < batches.length && batches[next]!.position <= turn.start) {
      const anchor = batches[next]!.messages[0];
      if (anchor?.dispatch?.kind === "assignment" && anchor.turnId && anchor.turnId === first.turnId &&
        anchor.sessionId === first.sessionId && anchor.inherited === first.inherited && !first.dispatch) break;
      output.push(bar!(batches[next++]!));
    }
    const activity = turn.activities[0];
    const m = activity ? messages[activity.start]! : first;
    const live = active(m);
    const target = hit >= 0 && turn.activities.some(part => hit >= part.start && hit < part.end) ? reveal : undefined;
    output.push(
      <TurnRows
        key={turn.key}
        turn={turn}
        messages={messages}
        prompt={first.type === "user"}
        live={live}
        stats={activity ? activityStats(messages.slice(turn.start, turn.end)) : ""}
        reveal={target}
        before={before}
        row={row}
        group={group}
        title={
          <span>
            {m.author && m.author + " · "}
            {live ? "工作中" : turn.duration != null ? "用时 " + turnTime(turn.duration) : "工作过程"}
            {turn.partial && " · 部分记录"}
          </span>
        }
      />
    );
  }
  while (next < batches.length) output.push(bar!(batches[next++]!));
  if (before.has(messages.length)) output.push(before.get(messages.length));
  return output;
}
