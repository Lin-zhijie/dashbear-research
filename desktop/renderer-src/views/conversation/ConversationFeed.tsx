import React, { memo, useMemo, useState, type ReactNode } from "react";
import type { ChatScope } from "../../chat-types.js";
import { ActivityIcon, ChevronRightIcon, SearchIcon, TerminalIcon, WrenchIcon } from "../../icons.js";
import { Markdown, RequestCard } from "../page-chat/MessageContent.js";
import { category, elapsed, turnTime, toolKind, conversationTurns, type Entry, type Group, type Turn } from "./work.js";
import "./conversation.css";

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

// 整轮控制中间文字与调用。最终答复和需要用户处理的消息留在开关外。
function TurnRows({ turn, live, title, stats, reveal, row, group, prompt }: {
  stats: string;
  prompt: boolean;
  turn: Turn;
  live: boolean;
  title: ReactNode;
  reveal: { id: string } | undefined;
  row: (index: number) => ReactNode;
  group: (range: Group) => ReactNode;
}) {
  const prefix = React.useId();
  // 每次定位是独立的请求，手动收起优先于旧的定位请求。
  const [choice, set] = useState<{ open: boolean; live: boolean; reveal: typeof reveal }>();
  const open = reveal && choice?.reveal !== reveal ? true : choice?.live === live ? choice.open : live;
  const controls = turn.activities.map((_, i) => prefix + i);
  const output: ReactNode[] = [];
  let i = prompt ? turn.start + 1 : turn.start;
  for (const [index, part] of turn.activities.entries()) {
    while (i < part.start) output.push(row(i++));
    output.push(
      <div key={part.id} id={controls[index]} hidden={!open}
        className={part.kind === "reply" ? "ct-interim ct-activities" : "ct-work ct-activities"}>
        {part.kind === "reply" ? row(part.start) : group(part)}
      </div>,
    );
    i = part.end;
  }
  while (i < turn.end) output.push(row(i++));
  return (
    <>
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
  dashbear_review_worker_approval: "代审子会话权限请求",
  literature_get_guidance: "读取文献台指导",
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

type Props<M extends Entry> = {
  messages: M[];
  earlier?: boolean;
  later?: boolean;
  reveal?: { id: string } | undefined;
  scope: (m: M) => ChatScope;
  active: (m: M) => boolean;
  canUpgradePermission?: boolean;
  topicLinksOnly?: boolean;
  decorate: (m: M, i: number, body: ReactNode) => ReactNode;
};

// 两种聊天共用消息顺序、正文、审批与工作过程。外层仅补充各自的身份和操作。
export function ConversationFeed<M extends Entry>({
  messages,
  earlier,
  later,
  reveal,
  scope,
  active,
  canUpgradePermission,
  topicLinksOnly,
  decorate,
}: Props<M>) {
  const turns = useMemo(() => conversationTurns(messages, earlier, later), [messages, earlier, later]);
  function row(i: number) {
    const m = messages[i]!;
    const origin = scope(m);
    const key = origin.sessionId + ":" + m.id;
    if (m.type === "tool" || m.type === "thinking") return <Activity key={key} m={m} />;
    const body = m.request ? (
      <RequestCard request={m.request} scope={origin} canUpgradePermission={canUpgradePermission} />
    ) : m.type === "user" && !m.text.includes("](") && !/^(?:dashbear|https?):\/\//i.test(m.text.trim()) ? (
      <span data-note-body="">{m.text}</span>
    ) : m.type === "assistant" || m.type === "user" ? (
      <Markdown text={m.text} origin={topicLinksOnly ? { topicId: origin.topicId } : { ...origin, messageId: m.id }} />
    ) : m.type === "notice" || m.type === "error" ? (
      <div className="bc-notice" role={m.type === "error" ? "alert" : "status"}>
        {m.text}
      </div>
    ) : null;
    return <React.Fragment key={key}>{decorate(m, i, body)}</React.Fragment>;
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
  return turns.map(turn => {
    const first = messages[turn.start]!;
    const activity = turn.activities[0];
    const m = activity ? messages[activity.start]! : first;
    const live = active(m);
    const target = hit >= 0 && turn.activities.some(part => hit >= part.start && hit < part.end) ? reveal : undefined;
    return (
      <TurnRows
        key={turn.key}
        turn={turn}
        prompt={first.type === "user"}
        live={live}
        stats={activity ? activityStats(messages.slice(turn.start, turn.end)) : ""}
        reveal={target}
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
  });
}
