/**
 * 通用右侧栏上下分栏（Vertical Split-Dock）纯逻辑与持久化工具。
 * 同时服务于会话右侧工作区（SessionRightPane）与插件/材料页右侧栏（RightSidebar），
 * 不包含任何具体业务插件或页面硬编码。
 */

export const SPLIT_TAB_MIME = "application/x-dashbear-sidebar-tab";
export const MIN_SPLIT_RATIO = 0.22;
export const MAX_SPLIT_RATIO = 0.78;
export const DEFAULT_SPLIT_RATIO = 0.5;

export interface SplitDockResolved<T extends string> {
  topTab: T;
  bottomTab: T | null;
  isSplit: boolean;
}

export interface PersistedSplitState {
  bottomTab: string | null;
  ratio: number;
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  const rounded = Math.round(ratio * 1000) / 1000;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, rounded));
}

/**
 * 解析当前合法的上下分栏状态：
 * - 少于 2 个标签时自动收起分栏；
 * - 上下半区绝不同时展示同一个标签（冲突时自动为上半区挑选第一个不同标签）。
 */
export function resolveSplitPanes<T extends string>(
  tabIds: readonly T[],
  topTab: T,
  bottomTab: T | null,
): SplitDockResolved<T> {
  if (tabIds.length === 0) {
    return { topTab, bottomTab: null, isSplit: false };
  }
  const validTop: T = tabIds.includes(topTab) ? topTab : tabIds[0]!;
  if (tabIds.length < 2 || !bottomTab || !tabIds.includes(bottomTab)) {
    return { topTab: validTop, bottomTab: null, isSplit: false };
  }
  if (bottomTab === validTop) {
    const alternative = tabIds.find((id) => id !== bottomTab);
    if (!alternative) {
      return { topTab: validTop, bottomTab: null, isSplit: false };
    }
    return { topTab: alternative, bottomTab, isSplit: true };
  }
  return { topTab: validTop, bottomTab, isSplit: true };
}

/**
 * 处理将任意标签拖放到上半区（合并/置顶）或下半区（拆分/替换）后的目标状态。
 */
export function computeSplitDrop<T extends string>(
  tabIds: readonly T[],
  currentTop: T,
  currentBottom: T | null,
  draggedTab: T,
  target: "top" | "bottom",
): { topTab: T; bottomTab: T | null } {
  const current = resolveSplitPanes(tabIds, currentTop, currentBottom);
  if (!tabIds.includes(draggedTab)) {
    return { topTab: current.topTab, bottomTab: current.bottomTab };
  }
  if (target === "bottom") {
    if (tabIds.length < 2) {
      return { topTab: current.topTab, bottomTab: null };
    }
    if (draggedTab === current.topTab) {
      const nextTop =
        current.bottomTab && current.bottomTab !== draggedTab
          ? current.bottomTab
          : tabIds.find((id) => id !== draggedTab) ?? current.topTab;
      return { topTab: nextTop, bottomTab: draggedTab };
    }
    return { topTab: current.topTab, bottomTab: draggedTab };
  }
  // 拖回顶栏 / 上半区：若拖的是当前下半区标签则合并回单栏并激活它；否则切为上半区标签
  if (draggedTab === current.bottomTab) {
    return { topTab: draggedTab, bottomTab: null };
  }
  return { topTab: draggedTab, bottomTab: current.bottomTab };
}

/**
 * 一键切换上下分栏：未分栏时把下一个不同标签拆到下半区；已分栏时合并回单栏。
 */
export function computeQuickToggleSplit<T extends string>(
  tabIds: readonly T[],
  currentTop: T,
  currentBottom: T | null,
): { topTab: T; bottomTab: T | null } {
  const current = resolveSplitPanes(tabIds, currentTop, currentBottom);
  if (current.isSplit) {
    return { topTab: current.topTab, bottomTab: null };
  }
  if (tabIds.length < 2) {
    return { topTab: current.topTab, bottomTab: null };
  }
  const nextBottom = tabIds.find((id) => id !== current.topTab) ?? null;
  return { topTab: current.topTab, bottomTab: nextBottom };
}

/**
 * 互换上下半区当前展示的标签。
 */
export function computeSwapSplit<T extends string>(
  currentTop: T,
  currentBottom: T | null,
): { topTab: T; bottomTab: T | null } {
  if (!currentBottom || currentBottom === currentTop) {
    return { topTab: currentTop, bottomTab: null };
  }
  return { topTab: currentBottom, bottomTab: currentTop };
}

/**
 * 点击顶部标签栏时的交互语义：
 * - 若点击的是当前停靠在下半区的标签，直接上下互换（将其提升到上半区，原上半区移到下半区）；
 * - 否则仅切换上半区标签，保留下半区不变。
 */
export function computeTopTabClick<T extends string>(
  tabIds: readonly T[],
  currentTop: T,
  currentBottom: T | null,
  clickedTab: T,
): { topTab: T; bottomTab: T | null } {
  const current = resolveSplitPanes(tabIds, currentTop, currentBottom);
  if (!tabIds.includes(clickedTab)) {
    return { topTab: current.topTab, bottomTab: current.bottomTab };
  }
  if (current.isSplit && clickedTab === current.bottomTab) {
    return { topTab: clickedTab, bottomTab: current.topTab };
  }
  return { topTab: clickedTab, bottomTab: current.bottomTab };
}

export function loadSplitPreference(storageKey: string): PersistedSplitState {
  if (!storageKey || typeof localStorage === "undefined") {
    return { bottomTab: null, ratio: DEFAULT_SPLIT_RATIO };
  }
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return { bottomTab: null, ratio: DEFAULT_SPLIT_RATIO };
    const parsed = JSON.parse(raw) as Partial<PersistedSplitState>;
    const bottomTab = typeof parsed.bottomTab === "string" && parsed.bottomTab.trim() ? parsed.bottomTab : null;
    const ratio = clampSplitRatio(typeof parsed.ratio === "number" ? parsed.ratio : DEFAULT_SPLIT_RATIO);
    return { bottomTab, ratio };
  } catch {
    return { bottomTab: null, ratio: DEFAULT_SPLIT_RATIO };
  }
}

export function saveSplitPreference(storageKey: string, state: PersistedSplitState): void {
  if (!storageKey || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(
      storageKey,
      JSON.stringify({
        bottomTab: state.bottomTab,
        ratio: clampSplitRatio(state.ratio),
      }),
    );
  } catch {}
}
