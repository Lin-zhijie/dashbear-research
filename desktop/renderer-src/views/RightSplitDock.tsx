import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  clampSplitRatio,
  computeQuickToggleSplit,
  computeSplitDrop,
  computeSwapSplit,
  DEFAULT_SPLIT_RATIO,
  loadSplitPreference,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  resolveSplitPanes,
  saveSplitPreference,
  SPLIT_TAB_MIME,
  type SplitDockResolved,
} from "./right-split-dock.js";
import "./right-split-dock.css";

export function SplitVerticalIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="12" height="12" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
      <line x1="2.5" y1="8" x2="13.5" y2="8" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function SwapVerticalIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M5.5 3.5V12.5M5.5 3.5L3 6M5.5 3.5L8 6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.5 12.5V3.5M10.5 12.5L8 10M10.5 12.5L13 10" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function MergeTopIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.5 10.5L8 7L11.5 10.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="3.5" y1="4" x2="12.5" y2="4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function DragGripIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="5.5" cy="4.5" r="1.15" />
      <circle cx="10.5" cy="4.5" r="1.15" />
      <circle cx="5.5" cy="8" r="1.15" />
      <circle cx="10.5" cy="8" r="1.15" />
      <circle cx="5.5" cy="11.5" r="1.15" />
      <circle cx="10.5" cy="11.5" r="1.15" />
    </svg>
  );
}

export interface UseRightSplitDockOptions<T extends string> {
  storageKey: string;
  tabIds: readonly T[];
  topTab: T;
  setTopTab: (next: T) => void;
  /** 可选受控初始值（例如按会话独立存储快照时由调用方同步） */
  bottomTabOverride?: T | null;
  ratioOverride?: number;
  onPersist?: (bottomTab: T | null, ratio: number) => void;
}

export interface RightSplitDockController<T extends string> {
  resolved: SplitDockResolved<T>;
  canSplit: boolean;
  ratio: number;
  dragging: { tabId: T; origin: "top" | "bottom" } | null;
  dropZone: "top" | "bottom" | null;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  setRatio: (next: number) => void;
  setBottomTab: (next: T | null) => void;
  toggleSplit: () => void;
  swapPanes: () => void;
  mergeToTop: (activateBottom?: boolean) => void;
  startTabDrag: (tabId: T, e: React.DragEvent, origin?: "top" | "bottom") => void;
  endTabDrag: () => void;
  onTopBarDragOver: (e: React.DragEvent) => void;
  onTopBarDrop: (e: React.DragEvent) => void;
  onBodyDragOver: (e: React.DragEvent) => void;
  onBodyDragLeave: (e: React.DragEvent) => void;
  onBodyDrop: (e: React.DragEvent) => void;
}

export function useRightSplitDock<T extends string>({
  storageKey,
  tabIds,
  topTab,
  setTopTab,
  bottomTabOverride,
  ratioOverride,
  onPersist,
}: UseRightSplitDockOptions<T>): RightSplitDockController<T> {
  const controlled = bottomTabOverride !== undefined;
  const [stored, setStored] = useState(() => loadSplitPreference(storageKey));

  // storageKey 变化时重新加载对应页面的持久化分栏状态
  const prevKeyRef = useRef(storageKey);
  if (prevKeyRef.current !== storageKey) {
    prevKeyRef.current = storageKey;
    setStored(loadSplitPreference(storageKey));
  }

  const rawBottom = (controlled ? bottomTabOverride : stored.bottomTab) as T | null;
  const rawRatio = clampSplitRatio(ratioOverride ?? stored.ratio ?? DEFAULT_SPLIT_RATIO);

  const resolved = resolveSplitPanes(tabIds, topTab, rawBottom);
  const canSplit = tabIds.length >= 2;

  const commitSplit = useCallback(
    (nextBottom: T | null, nextRatio = rawRatio) => {
      const clamped = clampSplitRatio(nextRatio);
      if (!controlled) {
        setStored({ bottomTab: nextBottom, ratio: clamped });
        saveSplitPreference(storageKey, { bottomTab: nextBottom, ratio: clamped });
      }
      onPersist?.(nextBottom, clamped);
    },
    [controlled, onPersist, rawRatio, storageKey],
  );

  const setBottomTab = useCallback(
    (next: T | null) => {
      commitSplit(next, rawRatio);
    },
    [commitSplit, rawRatio],
  );

  const setRatio = useCallback(
    (next: number) => {
      commitSplit(resolved.bottomTab, next);
    },
    [commitSplit, resolved.bottomTab],
  );

  const toggleSplit = useCallback(() => {
    const next = computeQuickToggleSplit(tabIds, resolved.topTab, resolved.bottomTab);
    if (next.topTab !== topTab) setTopTab(next.topTab);
    commitSplit(next.bottomTab, rawRatio);
  }, [tabIds, resolved.topTab, resolved.bottomTab, topTab, setTopTab, commitSplit, rawRatio]);

  const swapPanes = useCallback(() => {
    const next = computeSwapSplit(resolved.topTab, resolved.bottomTab);
    setTopTab(next.topTab);
    commitSplit(next.bottomTab, rawRatio);
  }, [resolved.topTab, resolved.bottomTab, setTopTab, commitSplit, rawRatio]);

  const mergeToTop = useCallback(
    (activateBottom = false) => {
      if (activateBottom && resolved.bottomTab) {
        setTopTab(resolved.bottomTab);
      }
      commitSplit(null, rawRatio);
    },
    [resolved.bottomTab, setTopTab, commitSplit, rawRatio],
  );

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ tabId: T; origin: "top" | "bottom" } | null>(null);
  const [dragging, setDragging] = useState<{ tabId: T; origin: "top" | "bottom" } | null>(null);
  const [dropZone, setDropZone] = useState<"top" | "bottom" | null>(null);

  useEffect(() => {
    if (!canSplit && dragging) {
      dragRef.current = null;
      setDragging(null);
      setDropZone(null);
    }
  }, [canSplit, dragging]);

  const startTabDrag = useCallback(
    (tabId: T, e: React.DragEvent, origin: "top" | "bottom" = "top") => {
      if (!canSplit) return;
      const payload = { tabId, origin };
      dragRef.current = payload;
      setDragging(payload);
      e.dataTransfer.effectAllowed = "move";
      try {
        e.dataTransfer.setData(SPLIT_TAB_MIME, tabId);
        // 仅当上层未写入 text/plain 时写入兜底值
        if (!e.dataTransfer.getData("text/plain")) {
          e.dataTransfer.setData("text/plain", tabId);
        }
      } catch {}
    },
    [canSplit],
  );

  const endTabDrag = useCallback(() => {
    dragRef.current = null;
    setDragging(null);
    setDropZone(null);
  }, []);

  const readDraggedTab = (e: React.DragEvent): T | null => {
    if (dragRef.current) return dragRef.current.tabId;
    try {
      const fromMime = e.dataTransfer.getData(SPLIT_TAB_MIME);
      if (fromMime && tabIds.includes(fromMime as T)) return fromMime as T;
    } catch {}
    return null;
  };

  const onTopBarDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!dragRef.current || dragRef.current.origin !== "bottom") return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dropZone !== "top") setDropZone("top");
    },
    [dropZone],
  );

  const onTopBarDrop = useCallback(
    (e: React.DragEvent) => {
      if (!dragRef.current || dragRef.current.origin !== "bottom") return;
      e.preventDefault();
      const dragged = readDraggedTab(e);
      endTabDrag();
      if (!dragged) return;
      const next = computeSplitDrop(tabIds, resolved.topTab, resolved.bottomTab, dragged, "top");
      setTopTab(next.topTab);
      commitSplit(next.bottomTab, rawRatio);
    },
    [tabIds, resolved.topTab, resolved.bottomTab, setTopTab, commitSplit, rawRatio, endTabDrag],
  );

  const onBodyDragOver = useCallback(
    (e: React.DragEvent) => {
      const active = dragRef.current;
      if (!active || !canSplit) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const rect = bodyRef.current?.getBoundingClientRect();
      if (!rect || rect.height <= 0) {
        if (dropZone !== "bottom") setDropZone("bottom");
        return;
      }
      const relY = (e.clientY - rect.top) / rect.height;
      const nextZone: "top" | "bottom" | null =
        active.origin === "bottom"
          ? relY <= 0.55
            ? "top"
            : null
          : relY >= 0.18
            ? "bottom"
            : null;
      if (dropZone !== nextZone) setDropZone(nextZone);
    },
    [canSplit, dropZone],
  );

  const onBodyDragLeave = useCallback((e: React.DragEvent) => {
    if (!dragRef.current) return;
    const related = e.relatedTarget as Node | null;
    if (related && bodyRef.current?.contains(related)) return;
    setDropZone(null);
  }, []);

  const onBodyDrop = useCallback(
    (e: React.DragEvent) => {
      const active = dragRef.current;
      if (!active || !canSplit) return;
      e.preventDefault();
      const dragged = readDraggedTab(e);
      const target = dropZone;
      endTabDrag();
      if (!dragged || !target) return;
      const next = computeSplitDrop(tabIds, resolved.topTab, resolved.bottomTab, dragged, target);
      if (next.topTab !== topTab) setTopTab(next.topTab);
      commitSplit(next.bottomTab, rawRatio);
    },
    [canSplit, dropZone, endTabDrag, tabIds, resolved.topTab, resolved.bottomTab, topTab, setTopTab, commitSplit, rawRatio],
  );

  return {
    resolved,
    canSplit,
    ratio: rawRatio,
    dragging,
    dropZone,
    bodyRef,
    setRatio,
    setBottomTab,
    toggleSplit,
    swapPanes,
    mergeToTop,
    startTabDrag,
    endTabDrag,
    onTopBarDragOver,
    onTopBarDrop,
    onBodyDragOver,
    onBodyDragLeave,
    onBodyDrop,
  };
}

export function SplitDockDivider({
  containerRef,
  ratio,
  onRatioChange,
  order,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  ratio: number;
  onRatioChange: (next: number) => void;
  order?: number;
}) {
  const [dragging, setDragging] = useState(false);

  return (
    <div
      role="separator"
      aria-label="调整上下分栏比例"
      aria-orientation="horizontal"
      aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)}
      aria-valuemax={Math.round(MAX_SPLIT_RATIO * 100)}
      aria-valuenow={Math.round(ratio * 100)}
      tabIndex={0}
      className={`db-split-divider ${dragging ? "is-dragging" : ""}`}
      data-testid="right-split-divider"
      style={order !== undefined ? { order } : undefined}
      onKeyDown={(e) => {
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        onRatioChange(clampSplitRatio(ratio + (e.key === "ArrowUp" ? -0.05 : 0.05)));
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect || rect.height <= 0) return;
        const next = (e.clientY - rect.top) / rect.height;
        onRatioChange(clampSplitRatio(next));
      }}
      onLostPointerCapture={() => setDragging(false)}
      onPointerUp={() => setDragging(false)}
    />
  );
}

export function SplitDockBottomHeader<T extends string>({
  tabId,
  label,
  icon,
  onStartDrag,
  onEndDrag,
  onSwap,
  onMerge,
  order,
}: {
  tabId: T;
  label: string;
  icon?: React.ReactNode;
  onStartDrag: (tabId: T, e: React.DragEvent, origin: "bottom") => void;
  onEndDrag: () => void;
  onSwap: () => void;
  onMerge: () => void;
  order?: number;
}) {
  return (
    <div
      className="db-split-bottom-head"
      data-testid="right-split-bottom-head"
      style={order !== undefined ? { order } : undefined}
      draggable
      title="按住拖回顶栏可合并，或使用右侧按钮互换/合并"
      onDragStart={(e) => onStartDrag(tabId, e, "bottom")}
      onDragEnd={onEndDrag}
    >
      <div className="db-split-bottom-title">
        <span className="db-split-grip">
          <DragGripIcon />
        </span>
        {icon}
        <span>{label}</span>
      </div>
      <div className="db-split-bottom-ops" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="db-split-op-btn"
          title="上下半区互换"
          aria-label="上下半区互换"
          data-testid="right-split-swap"
          onClick={onSwap}
        >
          <SwapVerticalIcon />
        </button>
        <button
          type="button"
          className="db-split-op-btn"
          title="合并回顶栏"
          aria-label="合并回顶栏"
          data-testid="right-split-merge"
          onClick={onMerge}
        >
          <MergeTopIcon />
        </button>
      </div>
    </div>
  );
}

export function SplitDockDropOverlay({
  zone,
  label,
}: {
  zone: "top" | "bottom" | null;
  label?: string;
}) {
  if (!zone) return null;
  return (
    <div className={`db-split-drop-overlay is-${zone}`} data-testid={`right-split-drop-${zone}`}>
      <span>{zone === "bottom" ? `松开以将「${label || "标签"}」拆到下半区` : `松开以将「${label || "标签"}」合并回顶栏`}</span>
      <small>{zone === "bottom" ? "支持上下同时查看并拖拽分隔线调比例" : "恢复为单栏视图"}</small>
    </div>
  );
}
