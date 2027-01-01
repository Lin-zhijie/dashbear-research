import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, ChatScope } from "../../chat-types.js";
import "./message-turn-rail.css";

export type TurnOutlineEntry = {
  id: string;
  createdAt?: number;
  text: string;
  firstAttachment?: string;
  attachmentCount?: number;
  noteCount?: number;
  quoteText?: string;
  hasReading?: boolean;
};

export type TurnAnchor = {
  id: string;
  index: number;
  label: string;
  createdAt?: number;
};

// 与 Journal.turnOutline 保持一致。仅无来源标记的旧消息需要识别系统前缀。
const SUBSESSION_RECEIPT_RE = /^【子会话(?:自动回报|批量回报(?:（共 \d+ 条）)?|审批请求|提问)】/;

function isUserTurn(m: ChatMessage): boolean {
  if (m.type !== "user" || m.synthetic || m.request || m.internalDispatch) return false;
  return m.internalDispatch === false || m.id.startsWith("opt-") || !SUBSESSION_RECEIPT_RE.test(m.text?.trimStart() || "");
}
export const RAIL_MAX_TICKS = 18;

function cleanPromptPreview(raw: string): string {
  const collapsed = raw
    .replace(/```[\s\S]*?```/g, " [代码] ")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => (alt ? `[图片: ${alt}]` : "[图片]"))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_~>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!collapsed) return "";
  return collapsed.length > 64 ? collapsed.slice(0, 63) + "…" : collapsed;
}

function formatEntryLabel(entry: {
  text?: string;
  firstAttachment?: string;
  attachmentCount?: number;
  noteCount?: number;
  quoteText?: string;
  hasReading?: boolean;
}): string {
  const label = cleanPromptPreview(entry.text || "");
  if (label) return label;
  if (entry.attachmentCount && entry.attachmentCount > 0) {
    const first = entry.firstAttachment || "文件";
    return entry.attachmentCount === 1 ? `[附件] ${first}` : `[附件 ×${entry.attachmentCount}] ${first}`;
  }
  if (entry.noteCount && entry.noteCount > 0) {
    return `[批注 ×${entry.noteCount}]`;
  }
  if (entry.hasReading) {
    return "[文档批注]";
  }
  if (entry.quoteText) {
    return cleanPromptPreview(entry.quoteText) || "[引用消息]";
  }
  return "消息";
}

export function extractTurnAnchors(messages: ChatMessage[]): TurnAnchor[] {
  const anchors: TurnAnchor[] = [];
  for (const m of messages) {
    if (!isUserTurn(m)) continue;
    const raw = (m.text || "").trim();
    anchors.push({
      id: m.id,
      index: anchors.length + 1,
      label: formatEntryLabel({
        text: raw,
        firstAttachment: m.attachments?.[0]?.name,
        attachmentCount: m.attachments?.length || 0,
        noteCount: m.notes?.length || 0,
        quoteText: m.quote?.text,
        hasReading: Boolean(m.reading),
      }),
      createdAt: m.createdAt,
    });
  }
  return anchors;
}

export function mergeTurnAnchors(
  outline: readonly TurnOutlineEntry[] | null,
  messages: ChatMessage[],
): TurnAnchor[] {
  const loaded = extractTurnAnchors(messages);
  if (!outline || outline.length === 0) return loaded;
  const loadedById = new Map(loaded.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const merged: TurnAnchor[] = [];
  for (const entry of outline) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const live = loadedById.get(entry.id);
    merged.push({
      id: entry.id,
      index: merged.length + 1,
      label: live?.label || formatEntryLabel(entry),
      createdAt: live?.createdAt ?? entry.createdAt,
    });
  }
  // 追加尚未落入初次目录查询的新发送 / 乐观消息
  for (const item of loaded) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push({ ...item, index: merged.length + 1 });
  }
  return merged;
}

/**
 * 借鉴 Orca 轨道采样策略：当会话轮次超过 maxTicks 时均匀抽样，
 * 始终保留首条、末条与当前活跃/悬停项，避免右侧圆点轨被拉得过高。
 */
export function selectRailTicks(
  anchors: readonly TurnAnchor[],
  keepIds: readonly (string | null | undefined)[],
  maxTicks = RAIL_MAX_TICKS,
): TurnAnchor[] {
  if (anchors.length <= maxTicks) return anchors.slice();
  const limit = Math.max(4, maxTicks);
  const picked = new Set<number>([0, anchors.length - 1]);
  for (const id of keepIds) {
    if (!id) continue;
    const idx = anchors.findIndex((a) => a.id === id);
    if (idx >= 0) picked.add(idx);
  }
  const step = (anchors.length - 1) / (limit - 1);
  for (let slot = 1; slot < limit - 1 && picked.size < limit; slot++) {
    const idx = Math.round(slot * step);
    if (!picked.has(idx)) picked.add(idx);
  }
  // 若有额外必保项超出预算，优先剔除最靠近它的非端点采样点，保持总数不超过 limit。
  const pinned = new Set<number>([0, anchors.length - 1]);
  for (const id of keepIds) {
    if (!id) continue;
    const idx = anchors.findIndex((a) => a.id === id);
    if (idx >= 0) pinned.add(idx);
  }
  const sorted = [...picked].sort((a, b) => a - b);
  while (sorted.length > limit) {
    let removeAt = -1;
    let smallestGap = Infinity;
    for (let i = 1; i < sorted.length - 1; i++) {
      if (pinned.has(sorted[i]!)) continue;
      const gap = Math.min(sorted[i]! - sorted[i - 1]!, sorted[i + 1]! - sorted[i]!);
      if (gap < smallestGap) {
        smallestGap = gap;
        removeAt = i;
      }
    }
    if (removeAt < 0) break;
    sorted.splice(removeAt, 1);
  }
  return sorted.map((i) => anchors[i]!);
}

function formatTime(ts?: number): string {
  if (!ts) return "";
  try {
    return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export const MessageTurnRail = memo(function MessageTurnRail({
  scope,
  messages,
  hasLater,
  scrollerRef,
  bodyRef,
  onLocateCrossPage,
  onUnpin,
}: {
  scope?: ChatScope;
  messages: ChatMessage[];
  hasLater?: boolean;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  onLocateCrossPage?: (id: string) => void;
  onUnpin?: () => void;
}) {
  const [outline, setOutline] = useState<TurnOutlineEntry[] | null>(null);
  const scopeKey = scope ? `${scope.topicId}\0${scope.sessionId}` : "";
  // 切换会话或会话内新增用户消息时异步刷新极轻量全会话目录（SQLite < 1ms）。
  const loadedUserTailId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (isUserTurn(m) && !m.id.startsWith("opt-")) {
        return m.id;
      }
    }
    return "";
  }, [messages]);

  useEffect(() => {
    const fetcher = typeof window !== "undefined" ? window.dashbear?.chat?.listTurnOutline : undefined;
    if (!scope || !fetcher) {
      setOutline(null);
      return;
    }
    let alive = true;
    void fetcher(scope)
      .then((rows) => {
        if (alive && Array.isArray(rows)) setOutline(rows);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [scopeKey, loadedUserTailId]);

  const anchors = useMemo(() => mergeTurnAnchors(outline, messages), [outline, messages]);
  const [activeId, setActiveId] = useState<string>("");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lockUntil = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const resolveActive = useCallback(() => {
    if (Date.now() < lockUntil.current) return;
    const scroller = scrollerRef.current;
    const body = bodyRef.current;
    if (!scroller || !body || anchors.length < 2) return;

    const mounted: Array<{ id: string; el: HTMLElement }> = [];
    for (const item of anchors) {
      const el = body.querySelector<HTMLElement>(`[data-history="${CSS.escape(item.id)}"]`);
      if (el) mounted.push({ id: item.id, el });
    }
    if (!mounted.length) return;

    const nearBottom = !hasLater && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 28;
    if (nearBottom) {
      const last = mounted[mounted.length - 1]!.id;
      setActiveId((prev) => (prev === last ? prev : last));
      return;
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const threshold = scrollerRect.top + Math.min(148, scrollerRect.height * 0.28);
    let current = mounted[0]!.id;
    for (const item of mounted) {
      const top = item.el.getBoundingClientRect().top;
      if (top <= threshold) {
        current = item.id;
      } else {
        break;
      }
    }
    setActiveId((prev) => (prev === current ? prev : current));
  }, [anchors, hasLater, scrollerRef, bodyRef]);

  useEffect(() => {
    if (anchors.length < 2) return;
    const scroller = scrollerRef.current;
    if (!scroller) return;

    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        resolveActive();
      });
    };

    schedule();
    scroller.addEventListener("scroll", schedule, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && bodyRef.current) {
      observer = new ResizeObserver(schedule);
      observer.observe(bodyRef.current);
      observer.observe(scroller);
    }
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener("scroll", schedule);
      observer?.disconnect();
    };
  }, [anchors, resolveActive, scrollerRef, bodyRef]);

  // 仅在目录首次展开时将当前活跃项滚入视野；用户手动上下浏览列表或移出某行时绝不抢夺滚动位置。
  useEffect(() => {
    if (!open || !listRef.current) return;
    const targetId = activeIdRef.current;
    if (!targetId) return;
    const row = listRef.current.querySelector<HTMLElement>(`[data-turn-row="${CSS.escape(targetId)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const hoverDot = useCallback((id: string) => {
    setHoveredId(id);
    if (!listRef.current) return;
    const row = listRef.current.querySelector<HTMLElement>(`[data-turn-row="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const enterRail = useCallback(() => {
    clearTimeout(closeTimer.current);
    setOpen(true);
  }, []);

  const leaveRail = useCallback(() => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => {
      setOpen(false);
      setHoveredId(null);
    }, 150);
  }, []);

  const jumpTo = useCallback(
    (id: string) => {
      const scroller = scrollerRef.current;
      const body = bodyRef.current;
      const target = body?.querySelector<HTMLElement>(`[data-history="${CSS.escape(id)}"]`);
      setActiveId(id);
      lockUntil.current = Date.now() + 450;
      if (!scroller || !target) {
        // 目标在当前 240 条渲染窗口之外：通过 SQLite 窗口定位直接无缝跳达。
        onLocateCrossPage?.(id);
        return;
      }
      onUnpin?.();
      const scrollerRect = scroller.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(0, scroller.scrollTop + (targetRect.top - scrollerRect.top) - 20);
      scroller.scrollTo({ top: nextTop, behavior: "smooth" });
      const bubble = target.querySelector<HTMLElement>(".bc-user") ?? target;
      bubble.animate?.(
        [
          { boxShadow: "0 0 0 2px color-mix(in srgb, var(--accent) 46%, transparent)" },
          { boxShadow: "0 0 0 0 transparent" },
        ],
        { duration: 920, easing: "ease-out" },
      );
    },
    [scrollerRef, bodyRef, onLocateCrossPage, onUnpin],
  );

  const effectiveActiveId =
    activeId && anchors.some((a) => a.id === activeId) ? activeId : anchors[anchors.length - 1]?.id || "";
  const ticks = useMemo(
    () => selectRailTicks(anchors, [effectiveActiveId, hoveredId], RAIL_MAX_TICKS),
    [anchors, effectiveActiveId, hoveredId],
  );

  if (anchors.length < 2) return null;

  const activeIndex = Math.max(1, anchors.findIndex((a) => a.id === effectiveActiveId) + 1);

  return (
    <nav
      className="bc-turn-rail"
      aria-label="消息快速定位"
      data-open={open ? "1" : "0"}
      onMouseEnter={enterRail}
      onMouseLeave={leaveRail}
      onFocus={enterRail}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setOpen(false);
          setHoveredId(null);
        }
      }}
    >
      <div className="bc-turn-rail-dots">
        {ticks.map((item) => {
          const isActive = item.id === effectiveActiveId;
          const isHover = item.id === hoveredId;
          return (
            <button
              key={item.id}
              type="button"
              className="bc-turn-dot-btn"
              data-turn-dot={item.id}
              data-active={isActive ? "1" : "0"}
              data-hover={isHover ? "1" : "0"}
              aria-label={`跳至第 ${item.index} 条消息：${item.label}`}
              aria-current={isActive ? "location" : undefined}
              onMouseEnter={() => hoverDot(item.id)}
              onClick={() => jumpTo(item.id)}
            >
              <span className="bc-turn-dot" aria-hidden="true" />
            </button>
          );
        })}
      </div>

      {open && (
        <div className="bc-turn-rail-pop" role="region" aria-label="消息目录">
          <div className="bc-turn-pop-head">
            <span>消息定位</span>
            <span className="bc-turn-pop-count">
              {activeIndex} / {anchors.length}
            </span>
          </div>
          <div className="bc-turn-pop-list" ref={listRef}>
            {anchors.map((item) => {
              const isActive = item.id === effectiveActiveId;
              const isHover = item.id === hoveredId;
              const time = formatTime(item.createdAt);
              return (
                <button
                  key={item.id}
                  type="button"
                  className="bc-turn-pop-item"
                  data-turn-row={item.id}
                  data-active={isActive ? "1" : "0"}
                  data-hover={isHover ? "1" : "0"}
                  onMouseEnter={() => setHoveredId(item.id)}
                  onMouseLeave={() => setHoveredId((prev) => (prev === item.id ? null : prev))}
                  onClick={() => {
                    jumpTo(item.id);
                    setOpen(false);
                    setHoveredId(null);
                  }}
                >
                  <span className="bc-turn-pop-idx">{item.index}</span>
                  <span className="bc-turn-pop-text">{item.label}</span>
                  {time && <time className="bc-turn-pop-time">{time}</time>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </nav>
  );
});
