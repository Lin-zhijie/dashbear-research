// 阅读窗口与输入区的实时尾页分离。每次定位只读目标两侧，按消息标识恢复屏幕位置。
import { revealSelection } from "./Notes.js";
import { dispatchKey, isDispatchDetail } from "../conversation/work.js";
import type { ChatNote } from "../../chat-types.js";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import type { ChatFrame, ChatSnapshot, ChatScope, HistoryPage } from "../../chat-types.js";
import { rememberHistory } from "./recentHistory.js";
import { syncDispatchState } from "./logic.js";

export const HistoryPreview = createContext<HistoryPage | undefined>(undefined);

type Mark = {
  fold?: "work" | "group" | "dispatch" | undefined;
  note?: ChatNote;
  id: string;
  top?: number;
  alignTop?: boolean;
  focusRequest?: boolean;
};
type Move = "before" | "after" | "around";
const chat = window.dashbear.chat;
type Change = ChatFrame & { type: "appended" | "replacement" };

// 延迟返回的页只能覆盖其水位之前的状态。旧页不直接拼接不相邻的新消息。
export function applyChange(page: HistoryPage, frame: Change, pinned: boolean): HistoryPage {
  if (frame.seq <= page.seq) return page;
  const messages = page.messages.slice();
  const index = messages.findIndex((m) => m.id === frame.message.id);
  const next = { ...page, messages, seq: frame.seq };
  if (index >= 0) messages[index] = frame.message;
  else if (frame.type === "appended" && !page.later) {
    if (messages.length >= 240 && !pinned) next.later = true;
    else {
      messages.push(frame.message);
      if (messages.length > 240) {
        messages.shift();
        next.earlier = true;
      }
    }
  }
  if (frame.type === "replacement") syncDispatchState(messages, frame.message);
  return next;
}

// 只接收本会话阅读区里的普通点击。链接、按钮和选文保留自己的行为。
export function shouldDismissDispatch(e: React.MouseEvent<HTMLDivElement>) {
  const pane = e.currentTarget;
  const target = e.target as Element;
  if (e.defaultPrevented || e.button !== 0 || !pane.contains(target)) return false;
  if (target.closest(
    "a,button,input,textarea,select,label,summary,dialog,[contenteditable],[role=button],[role=link],.bc-menu",
  )) return false;
  const selection = pane.ownerDocument.getSelection();
  return !selection || selection.isCollapsed ||
    (!pane.contains(selection.anchorNode) && !pane.contains(selection.focusNode));
}

export function useHistory(
  s: ChatSnapshot,
  scope: ChatScope,
  anchor: string | undefined,
  listener: MutableRefObject<((frame: ChatFrame) => void) | null>,
  fail: (e: unknown) => void,
) {
  const pane = useRef<HTMLDivElement>(null),
    body = useRef<HTMLDivElement>(null);
  const follow = useRef(true),
    pending = useRef<Mark | null>(null);
  const [away, show] = useState(false);
  const [drawerKey, selectDrawer] = useState<string>();
  const drawerScroll = useRef<HTMLDivElement>(null);
  const [reveal, mount] = useState<{ id: string }>();
  const preview = useContext(HistoryPreview);
  const [page, set] = useState<HistoryPage>(() => preview ?? {
    earlier: !!s.earlier,
    later: false,
    messages: s.messages,
    seq: s.session.seq,
  });
  const [busy, loading] = useState(false);
  const [loadError, setLoadError] = useState<"" | "before" | "after">("");
  const ticket = useRef(0),
    changes = useRef<Change[] | null>(null);
  const key = "chat.position." + scope.topicId + "." + scope.sessionId;
  const beforeSearch = useRef<Mark | null>(null);
  const [find, updateFind] = useState<string | null>(null),
    [position, move] = useState(0);
  const [matches, found] = useState<string[]>([]);
  const [looking, wait] = useState(false);
  const readOrigin = useCallback(async (around: string) => {
    const page = await chat.readHistory({ ...scope, around });
    return page.messages;
  }, [scope.topicId, scope.sessionId]);
  function mark(skipDispatch = false): Mark | null {
    const y = pane.current!.getBoundingClientRect().top;
    for (const el of body.current!.querySelectorAll<HTMLElement>("[data-history], [data-fold-anchor]")) {
      if (skipDispatch && el.classList.contains("ct-dispatch")) continue;
      const box = el.getBoundingClientRect();
      if (box.height && box.bottom > y) return {
        id: el.dataset.history || el.dataset.foldAnchor!,
        fold: el.classList.contains("ct-dispatch") ? "dispatch" :
          el.dataset.foldAnchor ? (el.parentElement!.classList.contains("ct-work") ? "work" : "group") : undefined,
        top: box.top - y,
      };
    }
    return null;
  }
  function pin(value: boolean) {
    follow.current = value;
    show(!value);
  }
  function restore(m: Mark) {
    const id = CSS.escape(m.id);
    // 回到阅读位置只找主区横条。显式查找批次内的消息才打开并滚动侧边详情。
    const message = !m.fold && m.top === undefined && page.messages.find(item => item.id === m.id);
    const key = message && isDispatchDetail(message) ? dispatchKey(message.dispatch!.id, message, scope.sessionId) : undefined;
    if (m.top === undefined && drawerKey !== key) selectDrawer(key);
    const node = key ? drawerScroll.current : pane.current!;
    const root = key ? (drawerKey === key ? node : null) : body.current;
    const target = (m.fold && root?.querySelector<HTMLElement>(
      '.ct-' + m.fold + ' > [data-fold-anchor="' + id + '"], .ct-dispatch[data-fold-anchor="' + id + '"]',
    )) || root?.querySelector<HTMLElement>('[data-history="' + id + '"], [data-request="' + id + '"]');
    const hidden = target?.closest(".ct-activities[hidden]");
    if (!node || !target || hidden) {
      // 重新定位同一条已被手动收起的工具，也要先展开本轮并挂载长组。
      if (m.top === undefined && (hidden || ((drawerKey !== key || reveal?.id !== m.id) &&
          page.messages.some(item => item.id === m.id)))) {
        pending.current = m;
        if (!key) pin(false);
        mount({ id: m.id });
        return true;
      }
      return false;
    }
    const summary = m.fold && m.fold !== "dispatch" && target.closest(m.fold === "work" ? ".ct-work" : ".ct-group")
      ?.querySelector<HTMLElement>("[data-fold-anchor]");
    const el = summary || target;
    // 先同步打开所需层级，避免在收起内容的零高度占位上测量。
    for (let parent = el.parentElement; parent && parent !== node; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement && parent.firstElementChild !== el) parent.open = true;
    }
    if (m.top === undefined) {
      const details = el instanceof HTMLDetailsElement ? el : el.querySelector("details");
      if (details) details.open = true;
    }
    // 显式跳转到请求说明，不能默认聚焦任何批准项。普通路由仍保持末条贴底。
    if (m.focusRequest && el.dataset.state === "pending")
      el.querySelector<HTMLElement>(".bc-line")?.focus({ preventScroll: true });
    const offset = el.getBoundingClientRect().top - node.getBoundingClientRect().top;
    const targetY = m.top ?? (m.alignTop ? 20 : Math.max(0, (node.clientHeight - el.offsetHeight) / 2));
    node.scrollTop += offset - targetY;
    if (m.top === undefined && !el.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      const highlightEl = m.alignTop ? el.querySelector<HTMLElement>(".bc-user") ?? el : el;
      highlightEl.animate?.(
        m.alignTop
          ? [
              { boxShadow: "0 0 0 2px color-mix(in srgb, var(--accent) 46%, transparent)" },
              { boxShadow: "0 0 0 0 transparent" },
            ]
          : [{ background: "var(--accent-soft)" }, { background: "transparent" }],
        m.alignTop ? 920 : 1200,
      );
    }
    if (m.note) revealSelection(el, page.messages.find((x) => x.id === m.id)?.text || "", m.note);
    return key ? "drawer" : true;
  }
  function cancel() {
    ticket.current++;
    changes.current = null;
    pending.current = null;
    loading(false);
  }
  function search(value: string | null) {
    // 改词即废弃旧命中的定位请求。不能等下一次防抖查询完成才取消。
    cancel();
    updateFind(value);
  }
  async function load(direction: Move, target?: Mark) {
    cancel();
    // 与待答导航约定一致，末尾请求贴底，避免缩放后操作按钮离开可视区。
    const last = page.messages.at(-1)?.request;
    if (
      target &&
      !target.focusRequest &&
      target.top === undefined &&
      !page.later &&
      last?.state === "pending" &&
      (target.id === last.requestId || target.id === page.messages.at(-1)?.id)
    ) {
      bottom();
      return;
    }
    const located = target && restore(target);
    if (located) {
      if (pending.current || located === "drawer") return;
      pin(
        !page.later && pane.current!.scrollHeight - pane.current!.scrollTop - pane.current!.clientHeight < 2,
      );
      return;
    }
    const id = ticket.current;
    loading(true);
    setLoadError("");
    changes.current = [];
    try {
      const cursor = target?.id || (direction === "before" ? page.messages[0] : page.messages.at(-1))?.id;
      const result = await chat.readHistory({ ...scope, [direction]: cursor });
      if (id !== ticket.current) return;
      // 读取期间也可滚动。合并前再取得可见行，裁掉远离视口的一端，保持 DOM 恒定不超过 240 条。
      const older = direction === "before";
      const empty = !target && result.messages.length === 0;
      const joined = older ? [...result.messages, ...page.messages] : [...page.messages, ...result.messages];
      const next = target
        ? result
        : empty
          ? { ...page, earlier: older ? false : page.earlier, later: older ? page.later : false }
          : {
              seq: page.seq,
              messages: older ? joined.slice(0, 240) : joined.slice(-240),
              earlier: older ? result.earlier : page.earlier || joined.length > 240,
              later: older ? page.later || joined.length > 240 : result.later,
            };
      const preserveBottom = older && !target && follow.current && !page.later;
      pending.current = preserveBottom ? null : target || mark();
      if (!preserveBottom) pin(false);
      // 向后翻到尾页时，已在结果中的追加按 ID 去重，旧页的替换仍须重放。
      const frames = changes.current || [];
      set(frames.reduce((p, f) => applyChange(p, f, preserveBottom), next));
    } catch (e) {
      if (id === ticket.current) {
        if (!target && (direction === "before" || direction === "after")) setLoadError(direction);
        fail(e);
      }
    } finally {
      if (id === ticket.current) {
        changes.current = null;
        loading(false);
      }
    }
  }
  function bottom() {
    cancel();
    selectDrawer(undefined);
    pin(true);
    set({ earlier: !!s.earlier, later: false, messages: s.messages, seq: s.session.seq });
    pane.current!.scrollTop = pane.current!.scrollHeight;
  }
  function dismissSearch() {
    selectDrawer(undefined);
    search(null);
    found([]);
    if (beforeSearch.current) void load("around", beforeSearch.current);
    else bottom();
  }
  useLayoutEffect(() => {
    const saved = !anchor && localStorage.getItem(key);
    listener.current = (frame) => {
      if (frame.type === "snapshot") {
        cancel();
        if (preview && frame.historyUnchanged && !anchor && saved && preview.seq <= frame.seq) return;
        set({ messages: frame.messages, earlier: !!frame.earlier, later: false, seq: frame.seq });
      } else if (frame.type === "appended" || frame.type === "replacement") {
        changes.current?.push(frame);
        const pinned = follow.current;
        const d = frame.message.dispatch;
        // 只在入口可能迁移的帧测量正文，避开流式文本和用户主动定位。
        if (!pinned && !pending.current && d && (d.id === frame.message.id || d.terminalId === frame.message.id))
          pending.current = mark(true);
        set((prev) => applyChange(prev, frame, pinned));
      }
    };
    const el = pane.current!;
    // 先在上次窗口内定位。等实时快照就绪才按需查历史，避免两次定位互相取消。
    if (preview) {
      if (saved) {
        try {
          if (restore(JSON.parse(saved))) pin(false);
        } catch {
          localStorage.removeItem(key);
        }
      }
      return () => { listener.current = null; };
    }
    const observer = new ResizeObserver(() => {
      if (follow.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(body.current!);
    if (saved) {
      try {
        void load("around", JSON.parse(saved));
      } catch {
        localStorage.removeItem(key);
      }
    } else el.scrollTop = el.scrollHeight;
    function save() {
      const pos = !follow.current && mark();
      if (pos) localStorage.setItem(key, JSON.stringify(pos));
      else localStorage.removeItem(key);
    }
    function open(e: KeyboardEvent) {
      if (!e.defaultPrevented && e.ctrlKey && e.key === "f") {
        const floating = el.closest("[data-floating-chat]");
        if (floating && (!(e.target instanceof Node) || !floating.contains(e.target))) return;
        e.preventDefault();
        beforeSearch.current = follow.current ? null : mark();
        search("");
        move(0);
      }
    }
    window.addEventListener("pagehide", save);
    document.addEventListener("keydown", open);
    return () => {
      save();
      ticket.current++;
      listener.current = null;
      observer.disconnect();
      window.removeEventListener("pagehide", save);
      document.removeEventListener("keydown", open);
    };
  }, [preview]);
  useLayoutEffect(() => {
    if (!preview && !s.session.archived) rememberHistory(s, page);
  }, [page, preview, s.session.seq]);
  useLayoutEffect(() => {
    if (pending.current) {
      const mark = pending.current;
      pending.current = null;
      restore(mark);
    } else if (follow.current) pane.current!.scrollTop = pane.current!.scrollHeight;
  }, [page, reveal]);
  useEffect(() => {
    if (!preview && anchor) void load("around", { id: anchor });
  }, [anchor, preview]);
  useEffect(() => {
    found([]);
    wait(!!find);
    if (!find) return;
    let current = true;
    const timer = setTimeout(() => {
      void chat
        .findMessages({ ...scope, query: find })
        .then((ids) => {
          if (current) found(ids);
        })
        .catch((e) => {
          if (current) fail(e);
        })
        .finally(() => {
          if (current) wait(false);
        });
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [find]);
  const hit = matches[position];
  useEffect(() => {
    if (hit) void load("around", { id: hit });
  }, [hit]);
  return {
    page,
    reveal,
    dispatchView: { key: drawerKey, select: selectDrawer, scroll: drawerScroll, readOrigin,
      locate: (id: string) => void load("around", { id }) },
    dismissOnChatClick: drawerKey ? (e: React.MouseEvent<HTMLDivElement>) => {
      if (shouldDismissDispatch(e)) selectDrawer(undefined);
    } : undefined,
    pane,
    body,
    follow,
    away,
    pin,
    bottom,
    load,
    busy,
    loadError,
    find,
    search,
    position,
    move,
    matches,
    looking,
    dismissSearch,
  };
}
