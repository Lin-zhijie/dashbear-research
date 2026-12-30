/**
 * 跨课题 AI 活动聚合纯逻辑：统一推导顶栏课题标签与左栏研究工具的「工作中 / 工作完成 / 待答」状态。
 *
 * 原则（对齐设计哲学 11）：
 * 1. 所有状态均由客观会话事实自动投影，零人工维护；
 * 2. 「工作中」覆盖所有 AI（课题主聊天、自建子会话、派工子 Agent、插件常驻专家）；
 * 3. 「工作完成」仅覆盖非派工普通会话（课题主聊天与主人自建子会话），严格排除所有派工子 Agent；
 * 4. 仅保存轻状态摘要，回到空闲自动淘汰，且无状态变化时保持引用不变避免无谓重渲染。
 */

import type { ChatSession } from "./chat-types.js";
import { isDispatchedWorker, isWorkingSession, unreadOutcome } from "./views/sessions/logic.js";

export interface SessionActivityEntry {
  topicId: string;
  sessionId: string;
  title: string;
  role: ChatSession["role"];
  residentPage?: string;
  working: boolean;
  completed: boolean;
  failed: boolean;
  interrupted: boolean;
  pendingCount: number;
  decision?: {
    decisionId: string;
    messageId: string;
    title: string;
    question: string;
  };
  dispatched: boolean;
  seq: number;
  updatedAt: number;
}

export type TopicActivityMap = Record<string, Record<string, SessionActivityEntry>>;

export interface TopicActivitySummary {
  /** 正在工作的 AI 总数（包含主聊天、自建子会话、派工子 Agent、插件常驻专家） */
  workingCount: number;
  /** 正在工作的 AI 列表（按最近活动时间倒序） */
  workingSessions: { sessionId: string; title: string; residentPage?: string; dispatched: boolean }[];
  /** 已工作完成待查看的非派工普通会话数 */
  completedCount: number;
  /** 已工作完成待查看的普通会话列表（按最近活动时间倒序） */
  completedSessions: { sessionId: string; title: string }[];
  /** 主聊天有未读的失败回执。 */
  failedSessionId?: string;
  /** 需要研究者亲自确认/回答的请求总数（排除已交给发起对话代审的请求） */
  pendingCount: number;
  /** 优先跳转的待答会话 ID */
  pendingSessionId?: string;
  /** 待用户决策数量 */
  decisionCount: number;
  /** 待用户决策列表（按最近活动倒序） */
  decisionSessions: { sessionId: string; messageId: string; title: string; question: string }[];
  /** 当前有常驻专家正在工作的插件模块 ID 列表（如 "plugin:literature"） */
  workingResidentPages: string[];
}

const EMPTY_SUMMARY: TopicActivitySummary = {
  workingCount: 0,
  workingSessions: [],
  completedCount: 0,
  completedSessions: [],
  pendingCount: 0,
  decisionCount: 0,
  decisionSessions: [],
  workingResidentPages: [],
};

function labelFor(s: ChatSession): string {
  if (s.residentPage) return s.roleName || s.title || "专业助手";
  if (s.role === "home") return s.title && s.title !== "主聊天" ? s.title : "课题 Bot";
  return s.title || s.roleName || "子会话";
}

function sameEntry(a: SessionActivityEntry, b: SessionActivityEntry): boolean {
  return (
    a.title === b.title &&
    a.residentPage === b.residentPage &&
    a.working === b.working &&
    a.completed === b.completed &&
    a.failed === b.failed &&
    a.interrupted === b.interrupted &&
    a.pendingCount === b.pendingCount &&
    a.decision?.decisionId === b.decision?.decisionId &&
    a.decision?.title === b.decision?.title &&
    a.dispatched === b.dispatched &&
    a.seq === b.seq &&
    a.updatedAt === b.updatedAt
  );
}

/** 将一批或单条会话状态增量合并进跨课题活动表；空闲条目自动移除。 */
export function applySessionActivity(
  prev: TopicActivityMap,
  rows: readonly ChatSession[],
): TopicActivityMap {
  if (!rows.length) return prev;
  let root = prev;
  for (const row of rows) {
    const topicId = row?.topicId;
    if (!topicId || topicId.startsWith("__topic_creator__:")) continue;
    const topicBucket = root[topicId];
    const existing = topicBucket?.[row.sessionId];
    if (existing && row.seq < existing.seq) continue;

    const dispatched = isDispatchedWorker(row);
    const decision =
      !row.archived && row.role !== "worker" && row.pendingDecision
        ? {
            decisionId: row.pendingDecision.decisionId,
            messageId: row.pendingDecision.messageId,
            title: row.pendingDecision.title,
            question: row.pendingDecision.question,
          }
        : undefined;
    // 若最后一条是待决策，该会话归为「待决策」而不是「进行中」或「已完成」。
    const working = !decision && isWorkingSession(row);
    const outcome = unreadOutcome(row);
    const completed = outcome === "completed";
    const failed = outcome === "failed" && (row.role === "home" || row.role === "parallel");
    const interrupted =
      !row.archived &&
      row.status === "idle" &&
      !row.residentPage &&
      Boolean(row.interruptedByRestart) &&
      (row.role === "home" || row.role === "parallel" || dispatched);
    const pendingCount =
      row.archived || row.role === "worker" || row.workerState === "asking_bot"
        ? 0
        : row.pendingCount || 0;

    if (!working && !completed && !failed && !interrupted && !decision && pendingCount === 0) {
      if (!existing) continue;
      if (root === prev) root = { ...prev };
      const nextBucket = { ...root[topicId] };
      delete nextBucket[row.sessionId];
      if (Object.keys(nextBucket).length === 0) delete root[topicId];
      else root[topicId] = nextBucket;
      continue;
    }

    const nextEntry: SessionActivityEntry = {
      topicId,
      sessionId: row.sessionId,
      title: labelFor(row),
      role: row.role,
      ...(row.residentPage ? { residentPage: row.residentPage } : {}),
      working,
      completed,
      failed,
      interrupted,
      pendingCount,
      ...(decision ? { decision } : {}),
      dispatched,
      seq: row.seq,
      updatedAt: row.updatedAt,
    };

    if (existing && sameEntry(existing, nextEntry)) continue;
    if (root === prev) root = { ...prev };
    root[topicId] = { ...(root[topicId] || {}), [row.sessionId]: nextEntry };
  }
  return root;
}

/** 空闲会话从展示索引淘汰后，只保留最近的序号，挡住迟到的列表和推送。 */
export function createTopicActivitySync(publish: (map: TopicActivityMap) => void) {
  let current: TopicActivityMap = {};
  const latest = new Map<string, number>();
  let pending: { touched: Set<string>; deleted: Set<string> } | undefined;

  function commit(next: TopicActivityMap) {
    if (next === current) return;
    current = next;
    publish(next);
  }
  function accept(row: ChatSession) {
    if (!row?.topicId || row.topicId.startsWith("__topic_creator__:")) return false;
    const id = row.sessionId;
    if (row.seq <= (latest.get(id) ?? -1)) return false;
    latest.delete(id);
    latest.set(id, row.seq);
    if (latest.size > 4096) latest.delete(latest.keys().next().value!);
    pending?.touched.add(id);
    return true;
  }
  function update(rows: readonly ChatSession[]) {
    commit(applySessionActivity(current, rows.filter(accept)));
  }
  function retain(matches: (entry: SessionActivityEntry) => boolean) {
    let next = current;
    for (const [topicId, bucket] of Object.entries(current)) {
      const entries = Object.entries(bucket);
      const keep = entries.filter(([, entry]) => matches(entry));
      if (keep.length === entries.length) continue;
      if (next === current) next = { ...current };
      if (keep.length) next[topicId] = Object.fromEntries(keep);
      else delete next[topicId];
    }
    return next;
  }
  async function refresh(read: () => Promise<ChatSession[]>) {
    const request = { touched: new Set<string>(), deleted: new Set<string>() };
    pending = request;
    try {
      const rows = await read();
      if (pending !== request || !Array.isArray(rows)) return;
      // 全量快照只含活跃条目，空数组同样权威。请求期间到达的增量独立保留。
      const present = new Set(rows.map((row) => row.sessionId));
      const next = retain(({ sessionId }) => present.has(sessionId) || request.touched.has(sessionId));
      commit(applySessionActivity(next, rows.filter((row) => !request.deleted.has(row.topicId) && accept(row))));
    } finally {
      if (pending === request) pending = undefined;
    }
  }
  function prune(topicId: string) {
    pending?.deleted.add(topicId);
    commit(pruneTopicActivity(current, topicId));
  }
  function cancel() {
    pending = undefined;
  }
  function offline() {
    cancel();
    // 进程退出后运行与审批均失效。只在确有此类会话时重新读取中断记录，避免重启循环。
    const next = retain((entry) => !entry.working && !entry.pendingCount);
    if (next === current) return false;
    commit(next);
    return true;
  }
  return { update, refresh, prune, cancel, offline };
}

/** 课题删除时清理其残留活动状态。 */
export function pruneTopicActivity(prev: TopicActivityMap, topicId: string): TopicActivityMap {
  if (!prev[topicId]) return prev;
  const next = { ...prev };
  delete next[topicId];
  return next;
}

/** 汇总单个课题在顶栏页签与左栏工具入口所需的实时活动摘要。 */
export function summarizeTopicActivity(map: TopicActivityMap, topicId: string): TopicActivitySummary {
  const bucket = map[topicId];
  if (!bucket) return EMPTY_SUMMARY;
  const entries = Object.values(bucket);
  if (!entries.length) return EMPTY_SUMMARY;

  const workingList: SessionActivityEntry[] = [];
  const homeCompletedList: SessionActivityEntry[] = [];
  let failedSessionId: string | undefined;
  let interruptedCount = 0;
  const pendingList: SessionActivityEntry[] = [];
  const decisionList: SessionActivityEntry[] = [];
  const residentPages = new Set<string>();

  for (const e of entries) {
    if (e.decision) {
      decisionList.push(e);
    } else if (e.working) {
      workingList.push(e);
      if (e.residentPage) residentPages.add(e.residentPage);
    }
    // 课题页签「已完成」只认主干 Bot 向用户回报的那一轮，且与进行中、待决策、待答、出错及重启中断严格互斥。
    if ((e.role === "home" || e.role === "parallel") && e.completed) homeCompletedList.push(e);
    if (e.failed) failedSessionId = e.sessionId;
    if (e.interrupted) interruptedCount += 1;
    if (e.pendingCount > 0) pendingList.push(e);
  }

  if (!workingList.length && !homeCompletedList.length && !failedSessionId && !pendingList.length && !decisionList.length) {
    return EMPTY_SUMMARY;
  }

  const byRecent = (a: SessionActivityEntry, b: SessionActivityEntry) =>
    b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId);
  workingList.sort(byRecent);
  homeCompletedList.sort(byRecent);
  pendingList.sort(byRecent);
  decisionList.sort(byRecent);

  const totalPending = pendingList.reduce((sum, e) => sum + e.pendingCount, 0);
  // 只有所有会话结束且无待决策/待审批/出错/重启中断时，主干回报才显示「已完成」；进行中与待决策可并存。
  const effectiveCompleted =
    workingList.length === 0 &&
    decisionList.length === 0 &&
    totalPending === 0 &&
    !failedSessionId &&
    interruptedCount === 0
      ? homeCompletedList
      : [];

  return {
    workingCount: workingList.length,
    workingSessions: workingList.map((e) => ({
      sessionId: e.sessionId,
      title: e.title,
      ...(e.residentPage ? { residentPage: e.residentPage } : {}),
      dispatched: e.dispatched,
    })),
    completedCount: effectiveCompleted.length,
    failedSessionId,
    completedSessions: effectiveCompleted.map((e) => ({
      sessionId: e.sessionId,
      title: e.title,
    })),
    pendingCount: totalPending,
    pendingSessionId: pendingList[0]?.sessionId,
    decisionCount: decisionList.length,
    decisionSessions: decisionList.map((e) => ({
      sessionId: e.sessionId,
      messageId: e.decision!.messageId,
      title: e.decision!.title,
      question: e.decision!.question,
    })),
    workingResidentPages: [...residentPages],
  };
}

/** 生成课题页签悬停提示文案，清晰列出当前动工、待决策与已完成状态。 */
export function topicTabTooltip(topicTitle: string, summary: TopicActivitySummary): string {
  const parts: string[] = [topicTitle];
  if (summary.decisionCount > 0) {
    const names = summary.decisionSessions
      .slice(0, 2)
      .map((s) => s.title)
      .join("、");
    parts.push(`${summary.decisionCount} 项待决策（${names}）`);
  }
  if (summary.workingCount > 0) {
    const names = summary.workingSessions
      .slice(0, 3)
      .map((s) => s.title)
      .join("、");
    const more = summary.workingCount > 3 ? ` 等 ${summary.workingCount} 个` : "";
    parts.push(`${summary.workingCount} 个 AI 工作中（${names}${more}）`);
  }
  if (summary.completedCount > 0) {
    parts.push("已完成汇报，点击查看");
  }
  if (summary.failedSessionId) parts.push("主聊天出错，点击查看");
  if (summary.pendingCount > 0) {
    parts.push(`${summary.pendingCount} 项待答`);
  }
  return parts.length === 1 ? `切换到课题：${topicTitle}` : parts.join(" · ");
}

/** 汇总全应用跨课题的重启/异常中断会话，供右上角单一全局恢复入口展示与一键恢复。 */
export function listInterruptedSessions(map: TopicActivityMap): SessionActivityEntry[] {
  const out: SessionActivityEntry[] = [];
  for (const bucket of Object.values(map)) {
    for (const entry of Object.values(bucket)) {
      if (entry.interrupted) out.push(entry);
    }
  }
  out.sort(
    (a, b) =>
      Number(b.role === "home") - Number(a.role === "home") ||
      b.updatedAt - a.updatedAt ||
      a.sessionId.localeCompare(b.sessionId),
  );
  return out;
}
