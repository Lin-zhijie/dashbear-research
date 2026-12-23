import type { ChatOptions, ChatProvider, ChatSession } from "../../chat-types.js";

// 仅复用模型展示数据。原生连接的命令、权限和工作模式仍由宿主按需读取。
export type ModelCatalog = Pick<ChatOptions, "models" | "error">;
type Entry = {
  ready?: ModelCatalog;
  expires: number;
  request?: Promise<ModelCatalog>;
};
const entries = new Map<string, Entry>();
const freshMs = 60_000;
const previewMs = 4 * freshMs;
let revision = 0;
const listeners = new Set<() => void>();

export function watchModelSettings(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function modelRevision() {
  return revision;
}
export function invalidateModels() {
  entries.clear();
  revision++;
  for (const listener of listeners) listener();
}

export function catalogScope(s: ChatSession, workspaceRoot?: string) {
  return JSON.stringify([
    s.topicId, workspaceRoot, s.sessionId, s.generation, s.nativeId,
    s.provider, s.profileId, s.model, s.effort, s.workMode, s.permission,
  ]);
}

// 打开时可先展示同一线路的近期结果。过期后仍须按需重读，失败不沿用旧结果。
export function cachedModels(scope: string, provider: ChatProvider, preview = false) {
  const entry = entries.get(provider + scope);
  return entry && entry.expires + (preview ? previewMs : 0) > Date.now() ? entry.ready : undefined;
}

export function readModels(
  scope: string,
  provider: ChatProvider,
  fetch: () => Promise<ChatOptions>,
  refresh = false,
): Promise<ModelCatalog> {
  const key = provider + scope;
  const previous = entries.get(key);
  if (!refresh && previous) {
    if (previous.request) return previous.request;
    if (previous.ready && previous.expires > Date.now()) return Promise.resolve(previous.ready);
  }
  // 每次刷新替换整个条目，被替换、失效或淘汰的请求完成时只能写回自己的对象。
  const entry: Entry = !refresh && previous ? { ...previous } : { expires: 0 };
  entries.delete(key);
  if (entries.size >= 32) entries.delete(entries.keys().next().value!);
  entries.set(key, entry);
  entry.request = fetch().then((result) => {
    if (result.provider !== provider) throw Error("助手已切换，请重新读取模型");
    const catalog = { models: result.models, ...(result.error && { error: result.error }) };
    if (!result.error) {
      entry.ready = catalog;
      entry.expires = Date.now() + freshMs;
    }
    return catalog;
  }).finally(() => {
    delete entry.request;
    if (entry.expires <= Date.now() && entries.get(key) === entry) entries.delete(key);
  });
  return entry.request;
}
