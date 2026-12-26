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

export async function draftReady(scope: ChatScope, maxWaitMs = 350) {
  const key = keyOf(scope);
  const deadline = Date.now() + maxWaitMs;
  while (pending.has(key)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    await Promise.race([
      Promise.all(pending.get(key)!),
      new Promise<void>((resolve) => setTimeout(resolve, remaining)),
    ]);
  }
}
