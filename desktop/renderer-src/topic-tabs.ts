/**
 * 课题页签（VSCode 式）的纯逻辑：打开 / 激活 / 关闭 / 拖拽排序 / 置顶 / 持久化编解码。
 *
 * 这里不依赖 React、DOM 或 window.localStorage，所有函数都是可单测的纯函数；
 * 桌面端只负责把结果写进 localStorage（见 App.tsx 的 TOPIC_TABS_STORAGE_KEY / PINNED_TOPICS_STORAGE_KEY）。
 */

export interface TopicTabsState {
  /** 已打开页签的课题 ID，顺序即页签从左到右的顺序。 */
  open: string[];
  /** 当前激活的课题页签；null 表示当前显示「全部课题」页面。 */
  active: string | null;
}

export const TOPIC_TABS_STORAGE_KEY = "dashbear.topicTabs";
export const PINNED_TOPICS_STORAGE_KEY = "dashbear.pinnedTopics";
/** 旧版「上次打开的课题」键：仅用于一次性迁移到页签状态。 */
export const LEGACY_LAST_TOPIC_KEY = "dashbear.lastTopicId";

export function emptyTabsState(): TopicTabsState {
  return { open: [], active: null };
}

function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 解析持久化记录；无法解析（不是对象 / 没有 open 数组）时返回 null，
 * 以便调用方区分「从未保存过」与「保存为空（没有打开任何页签）」。
 */
export function parseTabsState(raw: unknown, validTopicIds: Iterable<string>): TopicTabsState | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") return null;
  const record = raw as { open?: unknown; active?: unknown };
  if (!Array.isArray(record.open)) return null;

  const valid = new Set(validTopicIds);
  const open = uniqueStrings(record.open).filter(id => valid.has(id));
  const active =
    typeof record.active === "string" && open.includes(record.active) ? record.active : null;
  return { open, active };
}

export function serializeTabsState(state: TopicTabsState): string {
  return JSON.stringify({ open: state.open, active: state.active });
}

/** 打开课题页签：未打开则追加到末尾，并设为当前页签；已打开则只激活（不重复开页签、不改顺序）。 */
export function openTab(state: TopicTabsState, topicId: string): TopicTabsState {
  const open = state.open.includes(topicId) ? state.open : [...state.open, topicId];
  return { open, active: topicId };
}

/** 激活已打开的页签；未打开时保持原状（不凭空开页签）。 */
export function activateTab(state: TopicTabsState, topicId: string): TopicTabsState {
  if (!state.open.includes(topicId)) return state;
  if (state.active === topicId) return state;
  return { open: state.open, active: topicId };
}

/**
 * 关闭页签：移除该页签；若它是当前页签，则激活右侧相邻页签，
 * 右侧没有时激活左侧相邻页签，全部关闭后回到「全部课题」页面。
 */
export function closeTab(state: TopicTabsState, topicId: string): TopicTabsState {
  const index = state.open.indexOf(topicId);
  if (index < 0) return state;
  const open = state.open.filter(id => id !== topicId);
  if (state.active !== topicId) return { open, active: state.active };
  const neighbor = open[index] ?? open[index - 1] ?? null;
  return { open, active: neighbor };
}

/** 拖拽排序：把 fromIndex 处的页签移动到 toIndex 处；越界或原地不动时保持原状。 */
export function moveTab(state: TopicTabsState, fromIndex: number, toIndex: number): TopicTabsState {
  const size = state.open.length;
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return state;
  if (fromIndex < 0 || fromIndex >= size) return state;
  if (toIndex < 0 || toIndex >= size) return state;
  if (fromIndex === toIndex) return state;
  const open = state.open.slice();
  const [moved] = open.splice(fromIndex, 1);
  open.splice(toIndex, 0, moved!);
  return { open, active: state.active };
}

/** 课题列表变化后剔除已不存在的页签，并保证当前页签仍然有效。 */
export function reconcileTabs(state: TopicTabsState, validTopicIds: Iterable<string>): TopicTabsState {
  const valid = new Set(validTopicIds);
  const open = state.open.filter(id => valid.has(id));
  const active = state.active !== null && open.includes(state.active) ? state.active : null;
  if (open.length === state.open.length && active === state.active) return state;
  return { open, active };
}

export function parsePinnedTopics(raw: unknown, validTopicIds?: Iterable<string>): string[] {
  const list = uniqueStrings(raw);
  if (!validTopicIds) return list;
  const valid = new Set(validTopicIds);
  return list.filter(id => valid.has(id));
}

/** 置顶开关：已置顶则取消，未置顶则置顶。 */
export function togglePinned(pinned: string[], topicId: string): string[] {
  return pinned.includes(topicId)
    ? pinned.filter(id => id !== topicId)
    : [...pinned, topicId];
}

/** 全部课题页面的排序：置顶课题在前（两组内部保持原有相对顺序）。 */
export function orderTopicsForList<T extends { id: string }>(topics: T[], pinned: string[]): T[] {
  if (pinned.length === 0) return topics.slice();
  const pinnedSet = new Set(pinned);
  return [
    ...topics.filter(t => pinnedSet.has(t.id)),
    ...topics.filter(t => !pinnedSet.has(t.id)),
  ];
}
