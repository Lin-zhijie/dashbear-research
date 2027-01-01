// 交互参考 Orca native-chat / bots，MIT © 2026 Lovecast Inc.，详见 THIRD_PARTY_NOTICES.md。
// 通用列表按活动排序，左栏的身份分组与本人发言顺序由 sessionInbox 投影。
import type {
  ChatMessage,
  ChatSession,
  ChatBot,
  ChatFrame,
  ChatSnapshot,
  ChatCommand,
  ChatUsage,
  ChatProvider,
} from "../../chat-types.js";
import { isActiveDispatch, isDispatchDetail } from "../conversation/work.js";
export function deliveryError(error: string) {
  const detail = error.replace(/^(?:Error:\s*)?(?:Error invoking remote method 'chat:request':\s*)?(?:Error:\s*)?/, "");
  if (/^session [\da-f-]{36} is archived\b/i.test(detail))
    return "Codex 会话已归档。原消息未发送，请先在 Codex 中恢复该会话。";
  if (/^no rollout found for thread id [\da-f-]{36}$/i.test(detail))
    return "找不到原 Codex 会话。请核对账号和工作目录，草稿已保留。";
  return detail || "上次投递未确认";
}

export function scopeOf(s: ChatSession) {
  return { topicId: s.topicId, sessionId: s.sessionId };
}
// 旧专家会话保留原身份，统一在导航中找回。
export function globalSession(s: ChatSession) {
  return s.role !== "worker";
}
export const providers: Record<ChatProvider, string> = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
  mcode: "MiniMax Code",
  dsh: "DSH",
  opencode: "OpenCode",
};
// 展示名跟随 Bot 配置；保留历史标题和会话 ID，不改写引用、分支或批注记录。
export function displaySession(s: ChatSession, bot: ChatBot): ChatSession {
  if (s.topicId !== bot.topicId) return s;
  if (s.sessionId === bot.homeChatId) return { ...s, title: bot.title };
  if (s.source && s.parentSessionId === bot.homeChatId)
    return { ...s, source: { ...s.source, title: bot.title } };
  return s;
}
export function sortedSessions(items: ChatSession[], home: string) {
  return [...items].sort(
    (a, b) =>
      Number(b.sessionId === home) - Number(a.sessionId === home) ||
      Number(a.archived) - Number(b.archived) ||
      b.updatedAt - a.updatedAt ||
      a.sessionId.localeCompare(b.sessionId),
  );
}
/** 派工/动工会话固定排序：不随每秒工具调用刷新 updatedAt 而跳动，两侧面板保持完全一致。 */
export function compareWorkersStable(a: ChatSession, b: ChatSession) {
  const ca = typeof a.createdAt === "number" ? a.createdAt : 0;
  const cb = typeof b.createdAt === "number" ? b.createdAt : 0;
  if (ca && cb && ca !== cb) return ca - cb;
  if (ca !== cb) return ca ? -1 : 1;
  return a.title.localeCompare(b.title, "zh-CN") || a.sessionId.localeCompare(b.sessionId);
}
// 初始列表请求期间可能已收到较新的摘要。按水位合并，避免逐行扫描整张列表。
export function mergeSessions(initial: ChatSession[], updates: ChatSession[]) {
  const rows = new Map(initial.map((row) => [row.sessionId, row]));
  for (const row of updates) {
    const saved = rows.get(row.sessionId);
    if (!saved || saved.seq < row.seq) rows.set(row.sessionId, row);
  }
  return [...rows.values()];
}

export function isDispatchedWorker(s: ChatSession) {
  return s.role === "subchat" && !s.residentPage && Boolean(s.reportToParent || s.assignment || s.proposalId);
}
/** 任意 AI（课题 Bot、自建子会话、派工子 Agent、插件常驻专家）是否正处于工作中。 */
export function isWorkingSession(s: ChatSession) {
  if (s.archived || s.role === "worker") return false;
  // 若当前会话正挂着「待用户决策」，状态应是待决策而非进行中。
  if (s.pendingDecision) return false;
  return s.status === "replying" || (s.status === "needs_you" && s.workerState === "asking_bot");
}
/** 只有主聊天与自建会话的未读结果需要提示，失败不能显示成已完成。 */
export function unreadOutcome(s: ChatSession) {
  if (s.archived || s.role === "worker" || s.residentPage || isDispatchedWorker(s)) return;
  if (s.status !== "idle" || s.pendingCount || s.pendingDecision || s.workerState === "failed" || s.interruptedByRestart)
    return;
  if (s.unread > 0) return s.lastTurnFailed ? "failed" : "completed";
}
export function isCompletedNoticeSession(s: ChatSession) {
  return unreadOutcome(s) === "completed";
}
export type SessionDisplayKind =
  | "archived"
  | "needs_you"
  | "asking_bot"
  | "running"
  | "failed"
  | "queued"
  | "completed"
  | "idle";
export type SessionDisplayState = {
  kind: SessionDisplayKind;
  label: string;
  dotState: "needs_you" | "asking_bot" | "replying" | "failed" | "completed" | "idle";
  cls: "is-warn" | "is-asking" | "is-live" | "is-failed" | "is-done" | "is-idle";
  /** 是否真正需要研究者亲自介入（排除正在由上级 Bot 代审的 asking_bot） */
  needsUserAttention: boolean;
  /** 派工子会话是否应保留在「派工执行」活跃区，而不折叠进「已完成派工」 */
  isActiveWorker: boolean;
};
/** 全站单一真源状态投影：左侧导航、顶栏角标与右侧任务看板统一口径。 */
export function sessionDisplayState(s: ChatSession): SessionDisplayState {
  if (s.archived) {
    return {
      kind: "archived",
      label: "已归档",
      dotState: "idle",
      cls: "is-idle",
      needsUserAttention: false,
      isActiveWorker: false,
    };
  }
  const dispatched = isDispatchedWorker(s);
  if (s.status === "needs_you" && s.workerState === "asking_bot") {
    return {
      kind: "asking_bot",
      label: "请示中",
      dotState: "asking_bot",
      cls: "is-asking",
      needsUserAttention: false,
      isActiveWorker: true,
    };
  }
  if (s.pendingDecision) {
    return {
      kind: "needs_you",
      label: "待决策",
      dotState: "needs_you",
      cls: "is-warn",
      needsUserAttention: true,
      isActiveWorker: true,
    };
  }
  if (s.workerState === "needs_you" || s.status === "needs_you" || !!s.pendingCount) {
    return {
      kind: "needs_you",
      label: "待确认",
      dotState: "needs_you",
      cls: "is-warn",
      needsUserAttention: true,
      isActiveWorker: true,
    };
  }
  if (s.status === "replying") {
    return {
      kind: "running",
      label: dispatched ? "动工中" : "工作中",
      dotState: "replying",
      cls: "is-live",
      needsUserAttention: false,
      isActiveWorker: true,
    };
  }
  if (s.workerState === "failed" || unreadOutcome(s) === "failed") {
    return {
      kind: "failed",
      label: s.interruptedByRestart ? "已中断" : "出错",
      dotState: "failed",
      cls: "is-failed",
      needsUserAttention: false,
      isActiveWorker: dispatched,
    };
  }
  if ((s.role === "home" || s.role === "parallel") && s.status === "idle" && s.interruptedByRestart) {
    return {
      kind: "failed",
      label: "已中断",
      dotState: "failed",
      cls: "is-failed",
      needsUserAttention: false,
      isActiveWorker: false,
    };
  }
  if (s.queuedCount) {
    return {
      kind: "queued",
      label: s.queuedCount + " 待发",
      dotState: "idle",
      cls: "is-idle",
      needsUserAttention: false,
      isActiveWorker: true,
    };
  }
  // 派工子 Agent 不做工作完成提示；普通会话（课题主聊天与主人自建子会话）工作完成后展示醒目的完成态提示。
  if (isCompletedNoticeSession(s)) {
    return {
      kind: "completed",
      label: "已完成",
      dotState: "completed",
      cls: "is-done",
      needsUserAttention: false,
      isActiveWorker: false,
    };
  }
  return {
    kind: "idle",
    label: dispatched ? "已完成" : "待命",
    dotState: "idle",
    cls: "is-idle",
    needsUserAttention: false,
    isActiveWorker: false,
  };
}
export function isLiveWorker(s: ChatSession) {
  return sessionDisplayState(s).isActiveWorker;
}
export type DispatcherInfo = { id: string; name: string; icon?: string };
export function dispatcherOf(
  s: ChatSession,
  bot?: ChatBot,
  dispatchers?: Record<string, { name: string; icon?: string }>,
  allRows?: ChatSession[] | ReadonlyMap<string, ChatSession>,
): DispatcherInfo {
  const pid = s.parentSessionId;
  if (pid) {
    if (bot && pid === bot.homeChatId) return { id: bot.homeChatId, name: bot.title || "课题 Bot" };
    if (dispatchers?.[pid]) return { id: pid, ...dispatchers[pid]! };
    const parent = Array.isArray(allRows) ? allRows.find((row) => row.sessionId === pid) : allRows?.get(pid);
    if (parent) {
      return {
        id: parent.sessionId,
        name: parent.role === "home" ? bot?.title || "课题 Bot" : parent.role === "parallel" ? parent.title : parent.roleName || parent.title || "专家助手",
        icon: parent.roleIcon,
      };
    }
  }
  return { id: "__other__", name: s.roleName || "任务派工" };
}
export function filterSubchats(
  rows: ChatSession[],
  query: string,
  hits: Set<string>,
  dispatcherName?: (s: ChatSession) => string,
) {
  const key = query.trim().toLowerCase();
  return rows.filter(
    (s) => (s.role === "parallel" || s.role === "subchat") && (!key || hits.has(s.sessionId) ||
      [s.title, s.roleName, s.preview, s.pendingDecision?.title, status(s), s.source?.title, dispatcherName?.(s)]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(key)),
  );
}

export function upsert(items: ChatSession[], row: ChatSession) {
  const old = items.find((s) => s.sessionId === row.sessionId);
  if (old && old.seq > row.seq) return items;
  return old ? items.map((s) => (s === old ? row : s)) : [row, ...items];
}
export function status(s: ChatSession) {
  return s.archived
    ? "已归档"
    : s.status === "replying"
      ? "生成中"
      : s.status === "needs_you"
        ? "待处理"
        : "空闲";
}
// 阅读页与实时尾页各自裁剪。首条派工通知已在窗外时，同步仍可见的批次片段。
export function syncDispatchState(messages: ChatMessage[], message: ChatMessage) {
  const d = message.dispatch;
  if (message.inherited || d?.kind !== "assignment" || d.id !== message.id || !d.state) return;
  const { state, terminalId, summaryInterrupted, title } = d;
  for (const [i, m] of messages.entries()) {
    const old = m.dispatch;
    if (!m.inherited && old?.id === d.id && (old.state !== state || old.terminalId !== terminalId ||
      old.summaryInterrupted !== summaryInterrupted || old.title !== title))
      messages[i] = { ...m, dispatch: { ...d, kind: old.kind } };
  }
}

// replacement 是整条消息，不能拼接；序号不连续时要求重新订阅。
export function project(state: ChatSnapshot | undefined, frame: ChatFrame): ChatSnapshot | undefined {
  if (
    state &&
    (frame.sessionId !== state.session.sessionId ||
      frame.topicId !== state.session.topicId ||
      frame.seq <= state.session.seq)
  )
    return state;
  if (frame.type === "snapshot")
    return {
      ...(frame.earlier === undefined ? {} : { earlier: frame.earlier }),
      ...(frame.pendingAnchor ? { pendingAnchor: frame.pendingAnchor } : {}),
      messages: frame.messages,
      session: frame.session,
      draft: frame.draft,
      usage: frame.usage,
    };
  if (!state || state.session.seq + 1 !== frame.seq) return undefined;
  if (frame.type === "updated")
    return { ...state, session: frame.session, draft: frame.draft, usage: frame.usage };
  const session = { ...state.session, seq: frame.seq };
  const { message } = frame;
  if (session.activeDispatches && !message.inherited && message.dispatch?.kind === "assignment" &&
      message.id === message.dispatch.id && message.dispatch.state) {
    const items = session.activeDispatches.slice();
    const i = items.findIndex(m => m.id === message.id);
    if (isActiveDispatch(message.dispatch.state)) items[i < 0 ? items.length : i] = message;
    else if (i >= 0) items.splice(i, 1);
    session.activeDispatches = items;
  }
  const index = state.messages.findIndex((m) => m.id === message.id);
  const outside = index < 0 && frame.type === "replacement";
  if (outside) {
    // 旧页仍可能接到工具或请求终态。推进水位并通知阅读窗口，不能误判为断帧。
    if (!state.earlier) return undefined;
    if (message.dispatch?.kind !== "assignment") return { ...state, session };
  }
  const messages = state.messages.slice();
  if (!outside) messages[index < 0 ? messages.length : index] = message;
  if (frame.type === "replacement") syncDispatchState(messages, message);
  return {
    ...state,
    session,
    earlier: state.earlier || messages.length > 120,
    messages: messages.slice(-120),
  };
}
export const builtin: ChatCommand[] = Object.entries({
  new: "新建子会话",
  delegate: "请子 Agent 执行任务并回报，需当前助手支持",
  clear: "清空模型上下文，保留聊天记录",
  btw:"在最近完成的回答旁另问",
  fork: "从最近一次回答分支",
  compact: "压缩上下文",
  model: "切换模型",
  effort: "选择推理强度",
  context: "查看上下文占用",
  help: "查看命令",
}).map(([name, description]) => ({ name: "/" + name, description, source: "builtin" }));
export function matches(text: string, items = builtin) {
  if (!/^\/[^\s/]*$/u.test(text)) return [];
  const q = text.slice(1).toLowerCase();
  return items
    .filter((x) => (x.name + " " + x.description).toLowerCase().includes(q))
    .sort(
      (a, b) =>
        Number(b.name.toLowerCase().startsWith("/" + q)) - Number(a.name.toLowerCase().startsWith("/" + q)),
    );
}
export function usageInfo(usage: ChatUsage | null) {
  const ratio = usage?.limit ? Math.min(1, Math.max(0, usage.used / usage.limit)) : null;
  const number = (x: number) => x.toLocaleString("en-US");
  return {
    percent: ratio === null ? "—" : Math.round(ratio * 100) + "%",
    ratio,
    high: ratio !== null && ratio >= 0.9,
    label: usage
      ? (usage.estimated ? "约 " : "") +
        number(usage.used) +
        " / " +
        (usage.limit ? number(usage.limit) : "未知") +
        " tokens"
      : "暂无上下文数据",
  };
}

// 只有同一轮最后一段助手正文承载轮次操作。原文不包含时间、按钮或工具状态。
// 同一轮的内部核验与公开答复分开复制、引用和定位。
export function replyGroup(m: ChatMessage) {
  return isDispatchDetail(m) ? JSON.stringify([m.dispatch!.id, m.turnId]) : m.turnId;
}
export function turns(messages: ChatSnapshot["messages"]) {
  const byTurn = new Map<string, { first: string; last: string; text: string }>();
  for (const m of messages) {
    if (m.type !== "assistant") continue;
    const key = replyGroup(m);
    const prev = byTurn.get(key);
    byTurn.set(key, {
      first: prev?.first || m.id,
      last: m.id,
      text: prev ? prev.text + "\n\n" + m.text : m.text,
    });
  }
  return byTurn;
}
export const branchName = { native: "原生分支", tip: "原生分支 · 仅最近轮", public: "公开文本副本" };
