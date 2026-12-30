import type { ChatSession } from "../../chat-types.js";
import { compareWorkersStable, isDispatchedWorker, sessionDisplayState, type SessionDisplayState } from "./logic.js";

export const inboxSections = [
  ["personal", "我的会话"],
  ["working", "正在推进"],
] as const;

export type InboxRow = { session: ChatSession; state: SessionDisplayState; dispatched: boolean };
type InboxGroup = (typeof inboxSections)[number][0] | "parallel" | "archived" | "done" | "legacy";

/** 未发过消息的新会话按创建时间定位。选中、工具执行和 Bot 的回报都不参与排序。 */
export function personalTime(s: ChatSession) {
  return s.lastUserMessageAt ?? s.createdAt ?? 0;
}

function sectionFor({ session, state, dispatched }: InboxRow): InboxGroup {
  if (session.archived) return "archived";
  if (session.residentPage) return "legacy";
  if (session.role === "parallel") return "parallel";
  if (!dispatched) return "personal";
  return state.isActiveWorker ? "working" : "done";
}

export function sessionInbox(sessions: ChatSession[]) {
  const groups: Record<InboxGroup, InboxRow[]> = {
    parallel: [], personal: [], working: [], done: [], legacy: [], archived: [],
  };
  let reloadCount = 0;
  for (const session of sessions) {
    const row = { session, state: sessionDisplayState(session), dispatched: isDispatchedWorker(session) };
    if (!session.archived && row.dispatched && session.pluginUpdateRequired) reloadCount++;
    groups[sectionFor(row)].push(row);
  }
  groups.parallel.sort((a, b) => compareWorkersStable(a.session, b.session));
  groups.personal.sort((a, b) => personalTime(b.session) - personalTime(a.session) ||
    a.session.sessionId.localeCompare(b.session.sessionId));
  groups.working.sort((a, b) => compareWorkersStable(a.session, b.session));
  groups.done.sort((a, b) => b.session.updatedAt - a.session.updatedAt || compareWorkersStable(a.session, b.session));
  return { groups, reloadCount };
}

// 未解决的原生请求仍属于原会话。仅把入口挂到派发者旁，不复制卡片或改写接收人。
export function reviewTargets(rows: ChatSession[], home: string) {
  const owners = new Set(rows.filter((s) => !s.archived && !s.residentPage && !isDispatchedWorker(s)).map((s) => s.sessionId));
  const targets = new Map<string, ChatSession[]>();
  for (const s of rows) {
    if (!(isDispatchedWorker(s) || s.residentPage) || !sessionDisplayState(s).needsUserAttention) continue;
    const owner = s.parentSessionId && owners.has(s.parentSessionId) ? s.parentSessionId : home;
    const list = targets.get(owner) ?? [];
    list.push(s);
    targets.set(owner, list);
  }
  return targets;
}

/** 仅调整展示。明确的 Run 前缀可移到状态行，原名始终用于检索、改名和读屏。 */
export function workerTitle(title: string) {
  const run = title.match(/^(Run\s*#?\d+\b[^：:\n]{0,36})\s*[：:]\s*(\S.*)$/iu);
  if (run) return { title: run[2], context: run[1].trim(), detail: undefined };
  const parts = title.match(/^([^：]{2,10})：(.{6,})$/u);
  return { title: parts?.[1] ?? title, detail: parts?.[2], context: undefined };
}
