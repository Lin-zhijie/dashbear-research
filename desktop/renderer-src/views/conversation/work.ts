import type { ChatMessage, ChatSession, QueuedReport } from "../../chat-types.js";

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

type Dispatch = NonNullable<Entry["dispatch"]>;
export type DispatchBatch<M extends Entry> = {
  key: string;
  id: string;
  state?: Dispatch["state"];
  title?: Dispatch["title"];
  summaryInterrupted?: Dispatch["summaryInterrupted"];
  terminalId?: Dispatch["terminalId"];
  queued: QueuedReport[];
  messages: M[];
  indices: number[];
  position: number;
};

export function isDispatchDetail(m: Entry) {
  if (!m.dispatch?.id || m.steer || m.request || m.decision || m.recovery || m.switchDivider ||
    m.type === "request" || m.type === "error" || m.agent?.status === "failed") return false;
  switch (m.dispatch.kind) {
    case "assignment": return m.type === "notice" && (!m.expertProposal || !!m.dispatchedSessionId);
    case "report":
    case "question":
    case "approval": return m.type === "user" && m.internalDispatch === true;
    case "work": return m.type !== "user" && !m.expertProposal;
    default: return false;
  }
}

// 保留原下标供消息操作使用。分批只认宿主来源，插话、续派和历史分页都不重开一批。
export function dispatchKey(id: string, m?: Entry, sessionId?: string) {
  return JSON.stringify(["dispatch", m?.sessionId ?? sessionId, !!m?.inherited, id]);
}

export function isActiveDispatch(state: Dispatch["state"]) {
  return state === "running" || state === "waiting";
}

// 只有可输入的实时会话才补齐跨页派工。归档、继承记录和页面会话沿用原来的历史位置。
export type DispatchDock<M extends Entry> = { anchors: M[] | undefined; tail: M[] };

export function dispatchLayout<M extends Entry>(
  messages: M[], session?: Pick<ChatSession, "sessionId" | "reportQueue">, later = false,
  dock?: DispatchDock<M>, selectedKey?: string,
) {
  const queue = session?.reportQueue;
  const pinned: DispatchBatch<M>[] = [];
  const byKey = new Map<string, DispatchBatch<M>>();
  if (!queue?.length && !dock?.anchors?.length && !selectedKey && !messages.some(m => m.dispatch?.id))
    return { rows: messages, batches: [], indices: undefined, pinned, byKey };
  const rows: M[] = [];
  const indices: number[] = [];
  const anchors = new Map<string, Dispatch>();
  const terminals = new Map<string, { id: string; position: number; kind: Dispatch["kind"] }>();
  function getBatch(id: string, m?: M) {
    const key = dispatchKey(id, m, session?.sessionId);
    let batch = byKey.get(key);
    if (!batch) {
      batch = { key, id, messages: [], indices: [], queued: [], position: rows.length };
      byKey.set(key, batch);
    }
    return batch;
  }
  for (const [index, m] of messages.entries()) {
    const d = m.dispatch;
    if (d?.id) {
      const batch = getBatch(d.id, m);
      if (d.kind === "assignment" && m.id === d.id && d.state) anchors.set(batch.key, d);
      const source = anchors.get(batch.key) ?? d;
      batch.state = source.state ?? batch.state;
      batch.title ??= source.title ?? d.title;
      batch.summaryInterrupted = source.summaryInterrupted ?? batch.summaryInterrupted;
      batch.terminalId = source.terminalId ?? d.terminalId ?? batch.terminalId;
      // 新记录只认宿主指定的收尾行。旧记录需要同批、明确完成且有正文的对外答复。
      const answer = m.type === "assistant" && (d.kind === "final" || d.kind === "attention") && m.text.trim();
      const previous = terminals.get(batch.key);
      if (batch.terminalId ? batch.terminalId === m.id && (answer || m.type === "notice") :
        answer && d.state === "completed" && (!previous || (previous.kind === "attention" && d.kind === "final"))) {
        terminals.set(batch.key, { id: m.id, position: rows.length, kind: d.kind });
      }
      if (isDispatchDetail(m)) {
        if (!batch.messages.length) batch.position = rows.length;
        batch.messages.push(m);
        batch.indices.push(index);
        continue;
      }
    }
    rows.push(m);
    indices.push(index);
  }
  for (const item of queue ?? []) {
    if (!item.dispatchId) continue;
    const batch = getBatch(item.dispatchId);
    if (!batch.messages.length && !batch.queued.length) {
      if (later && !dock) continue;
      batch.position = rows.length;
      batch.state ??= "running";
    }
    batch.queued.push(item);
  }
  // 首条通知可能在阅读窗口和尾页之外。保留原页下标，额外记录不参与正文的回退/定位计算。
  const live = new Map<string, DispatchBatch<M>>();
  for (const m of dock?.anchors ?? []) {
    if (m.inherited || m.dispatch?.kind !== "assignment" || m.dispatch.id !== m.id || !isActiveDispatch(m.dispatch.state))
      continue;
    const batch = getBatch(m.id, m);
    batch.state = m.dispatch.state;
    batch.title = m.dispatch.title ?? batch.title;
    batch.terminalId = undefined;
    batch.summaryInterrupted = undefined;
    if (batch.messages[0]?.id !== m.id) {
      batch.messages.unshift(m);
      batch.indices.unshift(-1);
    }
    live.set(batch.key, batch);
  }
  const batches: DispatchBatch<M>[] = [];
  for (const batch of byKey.values()) {
    if (live.has(batch.key)) continue;
    const terminal = terminals.get(batch.key);
    if (batch.state === "completed" || batch.state === "interrupted") {
      // 搜索页只含过程、尾页只含汇报时，前者仍能打开详情，横条只跟随后者。
      if (batch.terminalId && terminal?.id !== batch.terminalId) continue;
      if (terminal) {
        batch.terminalId = terminal.id;
        batch.position = terminal.position;
        batches.push(batch);
        continue;
      }
      if (batch.state === "completed" && !anchors.has(batch.key)) continue;
    }
    if (!batch.messages.length && !batch.queued.length) continue;
    if (dock && !batch.messages[0]?.inherited && isActiveDispatch(batch.state)) {
      if (!dock.anchors) {
        live.set(batch.key, batch);
        continue;
      }
      batch.state = undefined;
      if (later && !batch.messages.length) continue;
    }
    batches.push(batch);
  }
  if (dock && later && (live.size || selectedKey)) {
    const seen = new Set(messages.map(m => m.id));
    for (const m of dock.tail) {
      if (m.inherited || !m.dispatch || seen.has(m.id)) continue;
      const key = dispatchKey(m.dispatch.id, m, session?.sessionId);
      const batch = live.get(key) ?? (key === selectedKey ? getBatch(m.dispatch.id, m) : undefined);
      if (!batch) continue;
      if (!live.has(key) && m.dispatch.terminalId) {
        batch.state = m.dispatch.state;
        batch.terminalId = m.dispatch.terminalId;
        batch.summaryInterrupted = m.dispatch.summaryInterrupted;
        batch.title ??= m.dispatch.title;
      }
      if (isDispatchDetail(m) && batch.messages[0]?.id !== m.id) {
        batch.messages.push(m);
        batch.indices.push(-1);
      }
    }
  }
  pinned.push(...live.values());
  batches.sort((a, b) => a.position - b.position);
  return { rows, indices, batches, pinned, byKey };
}

// 只有确认后面还有答复时才折叠中间文字。中断、缺页和无终态的旧消息保留最后可见的答复。
export function conversationTurns(messages: Entry[], earlier = false, later = false) {
  const last = new Map<string, number>();
  const interim = new Set<number>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (!m.turnId) continue;
    const key = identity(m);
    if (m.type === "user" || m.type === "error" || m.request?.state === "pending" ||
      (m.dispatch && m.dispatch.kind !== "work") || (m.dispatch && (m.request || m.decision || m.expertProposal))) {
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
