import type { ChatScope } from "../../chat-types.js";

// 宿主是唯一草稿源。换容器时等同一会话已启动的写入完成再取快照，不阻塞其他会话。
const pending = new Map<string, Set<Promise<void>>>();
const keyOf = (scope: ChatScope) => JSON.stringify([scope.topicId, scope.sessionId]);

export function writingDraft(scope: ChatScope) {
  const key = keyOf(scope);
  const writes = pending.get(key) ?? new Set<Promise<void>>();
  pending.set(key, writes);
  let release!: () => void;
  const write = new Promise<void>(resolve => { release = resolve; });
  writes.add(write);
  return () => {
    writes.delete(write);
    if (!writes.size) pending.delete(key);
    release();
  };
}

export async function draftReady(scope: ChatScope) {
  const key = keyOf(scope);
  while (pending.has(key)) await Promise.all(pending.get(key)!);
}
