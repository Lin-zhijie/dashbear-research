import type { ChatMessage } from "../../chat-types.js";

export type Entry = ChatMessage & { sessionId?: string; author?: string; activityTruncated?: boolean };
type Tool = NonNullable<Entry["tool"]>;
export type Group = { start: number; end: number };
export type Turn = {
  start: number;
  end: number;
  key: string;
  activities: (Group & { id: string; kind: "reply" | "calls" })[];
  duration: number | undefined;
  partial: boolean;
};

// 旧版仅保存事件名，只能据此识别类别，不补造命令或查询词。
export function toolKind(tool: Tool) {
  if (tool.kind) return tool.kind;
  if (tool.name === "commandExecution") return "command";
  if (tool.name === "webSearch") return "search";
  if (tool.name === "fileChange") return "file";
  return "other";
}

export function category(tool: Tool) {
  switch (toolKind(tool)) {
    case "command":
      return "命令";
    case "search":
      return "搜索";
    case "file":
      return "文件操作";
    default:
      return "工具调用";
  }
}

export function elapsed(ms: number) {
  if (ms < 1000) return ms + " 毫秒";
  const seconds = Math.round(ms / 100) / 10;
  return seconds < 60
    ? seconds + "s"
    : Math.floor(seconds / 60) +
        " 分" +
        (Math.floor(seconds % 60) ? " " + Math.floor(seconds % 60) + " 秒" : "");
}

export function turnTime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [
    hours && hours + " 小时",
    minutes && minutes + " 分钟",
    seconds % 60 && seconds % 60 + " 秒",
  ].filter(Boolean).join(" ") || (ms < 1000 ? elapsed(ms) : "0 秒");
}

function identity(m: Entry) {
  return JSON.stringify([m.sessionId, m.turnId || m.id, !!m.inherited]);
}

function isAnswer(m: Entry) {
  return m.type === "assistant" && (m.settled === true || m.phase === "final_answer" || m.turnDurationMs != null);
}

function isActivityRow(m: Entry) {
  return m.type === "tool" || m.type === "thinking";
}

// 只有确认后面还有答复时才折叠中间文字。中断、缺页和无终态的旧消息保留最后可见的答复。
export function conversationTurns(messages: Entry[], earlier = false, later = false) {
  const last = new Map<string, number>();
  const interim = new Set<number>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (!m.turnId) continue;
    const key = identity(m);
    if (m.type === "user" || m.type === "error" || m.request?.state === "pending") {
      last.delete(key);
      continue;
    }
    const final = last.get(key);
    if (
      final !== undefined &&
      (m.agent?.status === "completed" ||
        m.request?.state === "answered" ||
        m.request?.state === "expired" ||
        (m.type === "notice" && !!m.dispatchedSessionId))
    ) {
      interim.add(i);
      continue;
    }
    if (m.type !== "assistant" || !m.text.trim()) continue;
    if (final === undefined) last.set(key, i);
    else if (!isAnswer(m) && !m.expertProposal && (isAnswer(messages[final]!) ||
      (!later && (m.phase === "commentary" || (m.settled == null && messages[final]!.settled == null))))) {
      interim.add(i);
    }
  }

  const turns: Turn[] = [];
  const seen = new Set<string>();
  for (let from = 0, to; from < messages.length; from = to) {
    const first = messages[from]!;
    to = from + 1;
    while (
      first.turnId &&
      to < messages.length &&
      messages[to]!.turnId === first.turnId &&
      messages[to]!.sessionId === first.sessionId &&
      messages[to]!.inherited === first.inherited
    )
      to++;

    let duration: number | undefined;
    let truncated =
      (earlier && !from && (first.type !== "user" || !!first.steer)) || (later && to === messages.length);
    for (let i = from; i < to; i++) {
      duration ??= messages[i]!.turnDurationMs;
      truncated ||= !!messages[i]!.activityTruncated;
    }
    // 兼容历史记录、重启恢复或中断前未显式落盘 turnDurationMs 的轮次：按轮内首尾时间戳与工具耗时兜底推算，统一展示「用时」。
    if (duration == null && !truncated) {
      let minAt = Infinity;
      let maxAt = -Infinity;
      let toolSum = 0;
      for (let i = from; i < to; i++) {
        const m = messages[i]!;
        if (Number.isFinite(m.createdAt) && m.createdAt > 0) {
          if (m.createdAt < minAt) minAt = m.createdAt;
          const toolMs = m.tool?.durationMs;
          const endAt = m.createdAt + (Number.isFinite(toolMs) && toolMs! > 0 ? toolMs! : 0);
          if (endAt > maxAt) maxAt = endAt;
        }
        if (Number.isFinite(m.tool?.durationMs) && m.tool!.durationMs! > 0) {
          toolSum += m.tool!.durationMs!;
        }
      }
      if (maxAt > minAt) {
        duration = Math.max(0, maxAt - minAt);
      } else if (toolSum > 0) {
        duration = toolSum;
      }
    }
    const activities: Turn["activities"] = [];
    for (let i = from; i < to; ) {
      const start = i++;
      const m = messages[start]!;
      if (interim.has(start)) {
        activities.push({ id: m.id, start, end: i, kind: "reply" });
      } else if (isActivityRow(m)) {
        // 同一段可混有命令、检索、内核调用和思考。正文、卡片和插话都断组。
        while (i < to && isActivityRow(messages[i]!)) i++;
        activities.push({ id: m.id, start, end: i, kind: "calls" });
      }
    }

    // 成员交错发言时，同一轮可能分成几段，不能跨成员共用开合状态。
    // 用户开轮消息使用 clientOperationId 稳定键，确保乐观上屏过渡到服务端落库时 DOM 零卸载、零视觉撕裂。
    const id =
      first.type === "user" && first.clientOperationId && !first.steer
        ? JSON.stringify([first.sessionId, "op:" + first.clientOperationId, !!first.inherited])
        : identity(first);
    const key = seen.has(id) ? id + first.id : id;
    seen.add(id);
    turns.push({ start: from, end: to, key, activities, duration, partial: truncated });
  }
  return turns;
}
