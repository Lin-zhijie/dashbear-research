import type { ChatBot, ChatBridge, ChatFrame, ChatScope, ChatSession, ChatSnapshot, HistoryPage } from "../../chat-types.js";
import { draftReady } from "./draftHandoff.js";
import { project } from "./logic.js";

// 只保留最近可见的阅读窗口，不持有订阅、草稿、附件字节或编辑器。
// 分页的水位不一定包含最新 updated 帧。只有订阅投影出的完整尾页可用来核对宿主水位。
type Recent = { id: string; page: HistoryPage; tail: Pick<HistoryPage, "seq" | "messages" | "earlier"> };
const pages = new Map<string, Recent>();
const key = (s: ChatScope) => JSON.stringify([s.topicId, s.sessionId]);
const limit = 32;

export type RecentTopicSessions = {
  bot: ChatBot;
  sessions: ChatSession[];
  dispatchers: Record<string, { name: string; icon?: string }>;
};
const topicSessionCache = new Map<string, RecentTopicSessions>();
const topicLimit = 24;

export function rememberTopicSessions(topicId: string, entry: RecentTopicSessions) {
  if (!topicId) return;
  topicSessionCache.delete(topicId);
  topicSessionCache.set(topicId, entry);
  if (topicSessionCache.size > topicLimit) topicSessionCache.delete(topicSessionCache.keys().next().value!);
}

export function recentTopicSessions(topicId: string): RecentTopicSessions | undefined {
  return topicSessionCache.get(topicId);
}

export function rememberHistory(s: ChatSnapshot, page: HistoryPage) {
  const id = key(s.session);
  pages.delete(id);
  pages.set(id, { id, page, tail: { seq: s.session.seq, messages: s.messages, earlier: !!s.earlier } });
  if (pages.size > limit) pages.delete(pages.keys().next().value!);
}

export function forgetHistory(scope: ChatScope) {
  pages.delete(key(scope));
}

export function recentHistory(session: ChatSession) {
  if (session.archived || session.residentPage || session.role === "worker") return;
  return pages.get(key(session));
}

function restoreFrame(frame: ChatFrame, cached?: Recent): ChatFrame | undefined {
  if (frame.type !== "snapshot" || !frame.historyUnchanged) return frame;
  if (!cached || cached.id !== key(frame.session) || cached.tail.seq !== frame.seq || frame.seq !== frame.session.seq) return;
  return { ...frame, messages: cached.tail.messages, earlier: cached.tail.earlier };
}

// 仅当前正文订阅。订阅本身先收帧再读快照，切换和断帧时让旧回调立即失效。
export function watchConversation(
  chat: Pick<ChatBridge, "subscribe">,
  scope: ChatScope,
  cached: Recent | undefined,
  receive: (snapshot: ChatSnapshot, frame: ChatFrame) => void,
  retry: () => void,
  fail: (message: string) => void,
  options?: { timeoutMs?: number; canRetryOnTimeout?: boolean },
) {
  let current: ChatSnapshot | undefined, dispose: (() => void) | undefined, detached = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const clearWatchdog = () => {
    if (watchdog !== undefined) {
      clearTimeout(watchdog);
      watchdog = undefined;
    }
  };
  function stop() {
    detached = true;
    clearWatchdog();
    dispose?.();
    dispose = undefined;
  }
  function offline(error: unknown) {
    if (detached) return;
    stop();
    forgetHistory(scope);
    const msg = error instanceof Error ? error.message : String(error ?? "");
    fail(msg.trim() || "读取会话失败，请点击重新读取");
  }
  const timeoutMs = options?.timeoutMs ?? 6000;
  if (timeoutMs > 0) {
    watchdog = setTimeout(() => {
      if (detached || current) return;
      if (options?.canRetryOnTimeout) {
        stop();
        retry();
      } else {
        offline("读取会话超时，请点击重新读取");
      }
    }, timeoutMs);
  }
  void draftReady(scope).then(() => {
    if (detached) return;
    const input = cached && cached.id === key(scope) ? { ...scope, historySeq: cached.tail.seq } : scope;
    dispose = chat.subscribe(input, incoming => {
      if (detached || incoming.sessionId !== scope.sessionId || incoming.topicId !== scope.topicId) return;
      const frame = restoreFrame(incoming, cached);
      const next = frame && project(current, frame);
      if (!frame || !next) {
        stop();
        retry();
        return;
      }
      clearWatchdog();
      if (next === current) return;
      current = next;
      receive(next, frame);
    }, offline);
    if (detached) stop();
  }).catch(offline);
  return stop;
}

// 预览不能触发已读确认、待答快捷键或恢复旧草稿。首个真实快照会替换它。
export function previewSnapshot(session: ChatSession, page: HistoryPage): ChatSnapshot {
  return {
    session: { ...session, seq: -1, unread: 0, status: "idle" },
    messages: page.messages,
    earlier: page.earlier,
    draft: { text: "", attachmentIds: [] },
    usage: null,
  };
}
