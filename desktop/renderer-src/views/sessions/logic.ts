// 交互参考 Orca native-chat / bots，MIT © 2026 Lovecast Inc.，详见 THIRD_PARTY_NOTICES.md。
// 主聊天固定，子会话按最近活动排列，状态提示不改变顺序。
import type {
  ChatSession,
  ChatBot,
  ChatFrame,
  ChatSnapshot,
  ChatCommand,
  ChatUsage,
  ChatProvider,
} from "../../chat-types.js";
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
// 页面助手只在其接待页面出现。派出的独立会话仍可在全局导航中找到。
export function globalSession(s: ChatSession) {
  return !s.residentPage;
}
export const providers: Record<ChatProvider, string> = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity",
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
// 初始列表请求期间可能已收到较新的摘要。按水位合并，避免逐行扫描整张列表。
export function mergeSessions(initial: ChatSession[], updates: ChatSession[]) {
  const rows = new Map(initial.map((row) => [row.sessionId, row]));
  for (const row of updates) {
    const saved = rows.get(row.sessionId);
    if (!saved || saved.seq < row.seq) rows.set(row.sessionId, row);
  }
  return [...rows.values()];
}

export function filterSubchats(rows: ChatSession[], query: string, hits: Set<string>) {
  const key = query.trim().toLowerCase();
  return rows.filter(
    (s) => globalSession(s) && s.role === "subchat" && (!key || hits.has(s.sessionId) ||
      [s.title, s.roleName, s.preview, status(s), s.source?.title].join(" ").toLowerCase().includes(key)),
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
  const index = state.messages.findIndex((m) => m.id === frame.message.id);
  if (index < 0 && frame.type === "replacement") {
    // 旧页仍可能接到工具或请求终态。推进水位并通知阅读窗口，不能误判为断帧。
    return state.earlier ? { ...state, session: { ...state.session, seq: frame.seq } } : undefined;
  }
  const messages = state.messages.slice();
  messages[index < 0 ? messages.length : index] = frame.message;
  return {
    ...state,
    session: { ...state.session, seq: frame.seq },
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
export function turns(messages: ChatSnapshot["messages"]) {
  const byTurn = new Map<string, { first: string; last: string; text: string }>();
  for (const m of messages) {
    if (m.type !== "assistant") continue;
    const prev = byTurn.get(m.turnId);
    byTurn.set(m.turnId, {
      first: prev?.first || m.id,
      last: m.id,
      text: prev ? prev.text + "\n\n" + m.text : m.text,
    });
  }
  return byTurn;
}
export const branchName = { native: "原生分支", tip: "原生分支 · 仅最近轮", public: "公开文本副本" };
