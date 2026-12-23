import { orderTopicsForList } from "./topic-tabs.js";
import type { TopicRecord } from "./types.js";

export const TOPIC_LIBRARY_KEY = "dashbear.topicLibrary.v1";
export const UNCATEGORIZED = "";
export const CATEGORY_NAME_LIMIT = 20;

export interface TopicCategory {
  id: string;
  name: string;
  topicIds: string[];
  pinned?: boolean;
  colorIndex?: number;
}

export interface TopicLibrary {
  categories: TopicCategory[];
  view: "list" | "grid";
  sort: "default" | "name" | "manual";
  manualOrder?: string[];
}

/** 只在当前窗口内恢复浏览现场。null 是全部，空字符串是未分类。 */
export interface TopicBrowseSession {
  filter: string | null;
  query: string;
  scrollTop: number;
}

export function categoryNameError(categories: TopicCategory[], name: string, editingId?: string): string {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return "请输入分类名称。";
  if (normalized.length > CATEGORY_NAME_LIMIT) return "分类名称过长。";
  if (["全部", "全部课题", "未分类"].includes(normalized)) return "这个名称已用于系统分类。";
  if (categories.some(c => c.id !== editingId && c.name.toLowerCase() === normalized)) return "已有同名分类。";
  return "";
}

// 不根据某次课题快照裁剪分类，内核暂时离线时也要保留用户整理过的内容。
export function parseTopicLibrary(raw: string | null): TopicLibrary {
  const categories: TopicCategory[] = [];
  let saved;
  try {
    saved = raw && JSON.parse(raw);
  } catch {
    saved = null;
  }
  const assigned = new Set<string>();
  for (const item of Array.isArray(saved?.categories) ? saved.categories : []) {
    if (!item?.id || typeof item.id !== "string" || categories.some(c => c.id === item.id)) continue;
    if (typeof item.name !== "string" || categoryNameError(categories, item.name)) continue;
    const topicIds: string[] = [];
    for (const id of Array.isArray(item.topicIds) ? item.topicIds : []) {
      if (typeof id !== "string" || !id || assigned.has(id)) continue;
      assigned.add(id);
      topicIds.push(id);
    }
    categories.push({
      id: item.id, name: item.name.trim(), topicIds,
      ...(item.pinned === true && { pinned: true }),
      ...(Number.isSafeInteger(item.colorIndex) && item.colorIndex >= 0 && { colorIndex: item.colorIndex }),
    });
  }
  const manualOrder = Array.isArray(saved?.manualOrder)
    ? [...new Set<string>(saved.manualOrder.filter((id: unknown) => typeof id === "string" && id.length > 0))]
    : [];
  return {
    categories,
    view: saved?.view === "grid" ? "grid" : "list",
    sort: saved?.sort === "name" ? "name" : saved?.sort === "manual" && manualOrder.length ? "manual" : "default",
    ...(manualOrder.length && { manualOrder }),
  };
}

export function pinnedFirst(categories: TopicCategory[]) {
  return [...categories.filter(c => c.pinned), ...categories.filter(c => !c.pinned)];
}

export function toggleCategoryPin(categories: TopicCategory[], id: string): TopicCategory[] {
  return categories.map(c => c.id === id ? { ...c, pinned: !c.pinned } : c);
}

/** 只替换当前可见的槽位。过滤掉的条目保留位置，置顶与普通条目不混排。 */
export function reorderVisible<T>(
  items: T[], key: (item: T) => string, visible: string[], pinned: ReadonlySet<string>, from: string, to: string,
): T[] {
  if (from === to || pinned.has(from) !== pinned.has(to)) return items;
  const ids = new Set(visible.filter(id => pinned.has(id) === pinned.has(from)));
  const subset = items.filter(item => ids.has(key(item)));
  const start = subset.findIndex(item => key(item) === from);
  const end = subset.findIndex(item => key(item) === to);
  if (start === -1 || end === -1) return items;
  subset.splice(end, 0, ...subset.splice(start, 1));
  let index = 0;
  return items.map(item => ids.has(key(item)) ? subset[index++]! : item);
}

/** 批量归类只接收未分类的课题。跨分类移动由课题自己的菜单显式完成。 */
export function saveCategory(categories: TopicCategory[], next: TopicCategory): TopicCategory[] {
  const selected = new Set(next.topicIds);
  for (const other of categories) {
    if (other.id === next.id) continue;
    for (const id of other.topicIds) selected.delete(id);
  }
  const category = { ...next, name: next.name.trim(), topicIds: [...selected] };
  if (!categories.some(c => c.id === next.id)) return [...categories, category];
  return categories.map(c => c.id === next.id ? { ...c, ...category } : c);
}

export function moveTopic(categories: TopicCategory[], topicId: string, categoryId: string): TopicCategory[] {
  if (categoryId && !categories.some(c => c.id === categoryId)) return categories;
  return categories.map(c => {
    const contains = c.topicIds.includes(topicId);
    if (c.id === categoryId) return contains ? c : { ...c, topicIds: [...c.topicIds, topicId] };
    return contains ? { ...c, topicIds: c.topicIds.filter(id => id !== topicId) } : c;
  });
}

const byName = new Intl.Collator("zh-CN", { numeric: true });

export interface TopicEntry {
  topic: TopicRecord;
  category: TopicCategory | undefined;
  search: string;
}

export function categoryCandidates(entries: TopicEntry[], editingId?: string): TopicEntry[] {
  return entries.filter(entry => !entry.category || entry.category.id === editingId);
}

/** 目录、分类和置顶只算一次，页面与全局快捷切换器在同一份索引上各自搜索。 */
export function buildTopicIndex(topics: TopicRecord[], library: TopicLibrary, pinned: string[]): TopicEntry[] {
  const membership = new Map<string, TopicCategory>();
  for (const category of library.categories) {
    for (const id of category.topicIds) membership.set(id, category);
  }
  let sorted = topics;
  if (library.sort === "name") sorted = topics.slice().sort((a, b) => byName.compare(a.title, b.title));
  if (library.sort === "manual" && library.manualOrder) {
    const order = new Map(library.manualOrder.map((id, index) => [id, index]));
    // 新登记的课题跟在已有手动顺序之后，沿用内核返回的先后顺序。
    sorted = topics.slice().sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
  }
  return orderTopicsForList(sorted, pinned).map(topic => {
    const category = membership.get(topic.id);
    const search = [topic.title, topic.goal, topic.workspaceRoot, category?.name ?? "未分类"].join("\n").toLowerCase();
    return { topic, category, search };
  });
}

export function searchTopics(entries: TopicEntry[], query: string): TopicEntry[] {
  const q = query.trim().toLowerCase();
  return q ? entries.filter(entry => entry.search.includes(q)) : entries;
}

export function topicResults(entries: TopicEntry[], query: string, filter: string | null) {
  const matches = searchTopics(entries, query);
  const counts = new Map<string, number>();
  const visible: TopicEntry[] = [];
  for (const entry of matches) {
    const id = entry.category?.id ?? UNCATEGORIZED;
    counts.set(id, (counts.get(id) ?? 0) + 1);
    if (filter === null || filter === id) visible.push(entry);
  }
  return { counts, visible, total: matches.length };
}
