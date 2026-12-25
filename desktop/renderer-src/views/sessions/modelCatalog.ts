import type { ChatOptions, ChatProvider, ChatSession } from "../../chat-types.js";

// 仅复用模型展示数据。原生连接的命令、权限和工作模式仍由宿主按需读取。
export type ModelCatalog = Pick<ChatOptions, "models" | "error">;
type Entry = {
  ready?: ModelCatalog;
  expires: number;
  request?: Promise<ModelCatalog>;
};
type SnapshotEntry = {
  models: ChatOptions["models"];
  updatedAt: number;
};
const entries = new Map<string, Entry>();
const recentSnapshots = new Map<string, SnapshotEntry>();
const freshMs = 60_000;
const previewMs = 4 * freshMs;
const snapshotMaxAgeMs = 24 * 60 * 60_000;
const snapshotStorageKey = "dashbear.modelCatalogSnapshot.v2";
let snapshotsLoaded = false;
let revision = 0;
const listeners = new Set<() => void>();

function loadSnapshots() {
  if (snapshotsLoaded) return;
  snapshotsLoaded = true;
  if (typeof localStorage === "undefined") return;
  try {
    const raw = JSON.parse(localStorage.getItem(snapshotStorageKey) || "null");
    if (!raw || typeof raw !== "object") return;
    const now = Date.now();
    for (const [k, v] of Object.entries(raw as Record<string, SnapshotEntry>)) {
      if (v && Array.isArray(v.models) && v.models.length && typeof v.updatedAt === "number" && now - v.updatedAt < snapshotMaxAgeMs) {
        recentSnapshots.set(k, v);
      }
    }
  } catch {}
}

function persistSnapshots() {
  if (typeof localStorage === "undefined") return;
  try {
    const out: Record<string, SnapshotEntry> = {};
    for (const [k, v] of recentSnapshots.entries()) out[k] = v;
    localStorage.setItem(snapshotStorageKey, JSON.stringify(out));
  } catch {}
}

function saveSnapshot(provider: ChatProvider, profileId: string | undefined, models: ChatOptions["models"]) {
  if (!models.length) return;
  loadSnapshots();
  const entry: SnapshotEntry = { models, updatedAt: Date.now() };
  const exactKey = provider + "\0" + (profileId || "");
  recentSnapshots.set(exactKey, entry);
  if (!profileId) recentSnapshots.set(provider, entry);
  persistSnapshots();
}

/** 将设置页或其他面板探测到的模型目录同步回全站共享快照，供聊天模型选择器立即可用。 */
export function syncCatalogSnapshot(
  provider: ChatProvider,
  models: { id: string; label?: string; group?: string; profileId?: string; efforts?: string[] }[],
) {
  if (!Array.isArray(models) || !models.length) return;
  saveSnapshot(
    provider,
    undefined,
    models.map((m) => ({
      id: m.id,
      label: m.label || m.id,
      ...(m.group ? { group: m.group } : {}),
      ...(m.profileId ? { profileId: m.profileId } : {}),
      efforts: Array.isArray(m.efforts) ? m.efforts : [],
    })),
  );
}

export function recentModels(provider: ChatProvider, profileId?: string): ModelCatalog | undefined {
  loadSnapshots();
  const now = Date.now();
  const exact = recentSnapshots.get(provider + "\0" + (profileId || ""));
  if (exact && now - exact.updatedAt < snapshotMaxAgeMs && exact.models.length) {
    return { models: exact.models };
  }
  if (!profileId) {
    const fallback = recentSnapshots.get(provider);
    if (fallback && now - fallback.updatedAt < snapshotMaxAgeMs && fallback.models.length) {
      return { models: fallback.models };
    }
  }
  return undefined;
}

export function watchModelSettings(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function modelRevision() {
  return revision;
}
export function invalidateModels() {
  entries.clear();
  recentSnapshots.clear();
  snapshotsLoaded = true;
  if (typeof localStorage !== "undefined") {
    try { localStorage.removeItem(snapshotStorageKey); } catch {}
  }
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
      if (result.models.length) saveSnapshot(provider, result.profileId, result.models);
    }
    return catalog;
  }).finally(() => {
    delete entry.request;
    if (entry.expires <= Date.now() && entries.get(key) === entry) entries.delete(key);
  });
  return entry.request;
}
