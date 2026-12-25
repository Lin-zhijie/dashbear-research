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
import { isCompletedNoticeSession, isDispatchedWorker, isWorkingSession } from "./views/sessions/logic.js";

export interface SessionActivityEntry {
  topicId: string;
  sessionId: string;
  title: string;
  role: ChatSession["role"];
  residentPage?: string;
  working: boolean;
  completed: boolean;
  pendingCount: number;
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
  /** 需要研究者亲自确认/回答的请求总数（排除 asking_bot 与常驻页） */
  pendingCount: number;
  /** 优先跳转的待答会话 ID */
  pendingSessionId?: string;
  /** 当前有常驻专家正在工作的插件模块 ID 列表（如 "plugin:literature"） */
  workingResidentPages: string[];
}

const EMPTY_SUMMARY: TopicActivitySummary = {
  workingCount: 0,
  workingSessions: [],
  completedCount: 0,
  completedSessions: [],
  pendingCount: 0,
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
    a.pendingCount === b.pendingCount &&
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

    const working = isWorkingSession(row);
    const completed = isCompletedNoticeSession(row);
    const pendingCount =
      row.archived || row.role === "worker" || row.residentPage || row.workerState === "asking_bot"
        ? 0
        : row.pendingCount || 0;

    if (!working && !completed && pendingCount === 0) {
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
      pendingCount,
      dispatched: isDispatchedWorker(row),
      seq: row.seq,
      updatedAt: row.updatedAt,
    };

    if (existing && sameEntry(existing, nextEntry)) continue;
    if (root === prev) root = { ...prev };
    root[topicId] = { ...(root[topicId] || {}), [row.sessionId]: nextEntry };
  }
  return root;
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
  const completedList: SessionActivityEntry[] = [];
  const pendingList: SessionActivityEntry[] = [];
  const residentPages = new Set<string>();

  for (const e of entries) {
    if (e.working) {
      workingList.push(e);
      if (e.residentPage) residentPages.add(e.residentPage);
    }
    if (e.completed) completedList.push(e);
    if (e.pendingCount > 0) pendingList.push(e);
  }

  if (!workingList.length && !completedList.length && !pendingList.length) return EMPTY_SUMMARY;

  const byRecent = (a: SessionActivityEntry, b: SessionActivityEntry) =>
    b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId);
  workingList.sort(byRecent);
  completedList.sort(byRecent);
  pendingList.sort(byRecent);

  return {
    workingCount: workingList.length,
    workingSessions: workingList.map((e) => ({
      sessionId: e.sessionId,
      title: e.title,
      ...(e.residentPage ? { residentPage: e.residentPage } : {}),
      dispatched: e.dispatched,
    })),
    completedCount: completedList.length,
    completedSessions: completedList.map((e) => ({
      sessionId: e.sessionId,
      title: e.title,
    })),
    pendingCount: pendingList.reduce((sum, e) => sum + e.pendingCount, 0),
    pendingSessionId: pendingList[0]?.sessionId,
    workingResidentPages: [...residentPages],
  };
}

/** 生成课题页签悬停提示文案，清晰列出当前动工与已完成会话。 */
export function topicTabTooltip(topicTitle: string, summary: TopicActivitySummary): string {
  const parts: string[] = [topicTitle];
  if (summary.workingCount > 0) {
    const names = summary.workingSessions
      .slice(0, 3)
      .map((s) => s.title)
      .join("、");
    const more = summary.workingCount > 3 ? ` 等 ${summary.workingCount} 个` : "";
    parts.push(`${summary.workingCount} 个 AI 工作中（${names}${more}）`);
  }
  if (summary.completedCount > 0) {
    const names = summary.completedSessions
      .slice(0, 3)
      .map((s) => s.title)
      .join("、");
    const more = summary.completedCount > 3 ? ` 等 ${summary.completedCount} 个` : "";
    parts.push(`${summary.completedCount} 个会话已完成（${names}${more}）`);
  }
  if (summary.pendingCount > 0) {
    parts.push(`${summary.pendingCount} 项待答`);
  }
  return parts.length === 1 ? `切换到课题：${topicTitle}` : parts.join(" · ");
}
