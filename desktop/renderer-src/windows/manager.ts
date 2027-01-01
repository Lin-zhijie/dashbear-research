import { mayDetach } from "./guestGuard.js";
import { watchTitleBarArea } from "../titlebar-area.js";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

export type WindowItem = {
  key: string;
  kind: "topic" | "session" | "pane";
  topicId: string;
  sessionId?: string | undefined;
  topicTitle: string;
  title: string;
};
export const winKey = (kind: WindowItem["kind"], topicId: string, sessionId?: string) =>
  JSON.stringify([kind, topicId, sessionId]);
export function winItem(topic: { id: string; title: string }, kind: WindowItem["kind"],
  session?: { sessionId: string; title?: string }): WindowItem {
  const title = session?.title || topic.title;
  return {
    kind, key: winKey(kind, topic.id, session?.sessionId), topicId: topic.id, topicTitle: topic.title,
    sessionId: session?.sessionId, title: kind === "pane" ? title + " · 右栏" : title,
  };
}

function prepare(child: Window, item: WindowItem) {
  child.opener = null;
  child.name = "";
  const doc = child.document;
  doc.title = (item.kind === "topic" ? "" : item.topicTitle + " · ") + item.title + " — DashBear";
  // 子文档没有 preload 和应用入口。仅同步主题、字体和懒加载页面的样式。
  const copied = new Map<Element, Element>();
  const sync = () => {
    if (child.closed) return;
    for (const from of [document.documentElement, document.body]) {
      const to = from === document.body ? doc.body : doc.documentElement;
      for (const name of to.getAttributeNames()) if (!from.hasAttribute(name)) to.removeAttribute(name);
      for (const name of from.getAttributeNames()) to.setAttribute(name, from.getAttribute(name)!);
    }
    for (const [from, to] of copied) if (!from.isConnected) { to.remove(); copied.delete(from); }
    for (const el of document.head.querySelectorAll("link[rel=stylesheet],style")) {
      const existing = copied.get(el);
      if (existing) {
        if (existing.textContent !== el.textContent) existing.textContent = el.textContent;
        continue;
      }
      const copy = el.cloneNode(true) as HTMLLinkElement;
      if (el instanceof HTMLLinkElement) copy.href = el.href;
      copied.set(el, copy);
      doc.head.append(copy);
    }
  };
  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  observer.observe(document.documentElement, { attributes: true });
  observer.observe(document.body, { attributes: true });
  const make = (parent: Element, className: string) => {
    const node = doc.createElement("div");
    node.className = className;
    parent.append(node);
    return node;
  };
  const shell = make(doc.body, "db-shell db-window-shell");
  shell.id = "root";
  const stopWatchingTitleBar = watchTitleBarArea(child, shell);
  const header = make(shell, "db-topbar db-window-bar");
  const nav = item.kind === "topic" ? make(make(shell, "db-sidebar"), "db-sidebar-scroll") : null;
  if (nav) {
    nav.dataset.windowDrop = "session";
    nav.dataset.dropTopic = item.topicId;
  }
  const main = make(shell, "db-main" + (nav ? "" : " is-full"));
  const stage = make(make(main, "db-stage"), item.kind === "pane" ? "bc db-window-pane" : "db-topic-slot");
  return { item, child, header, nav, stage, observer, stopWatchingTitleBar, visible: true };
}

type Entry = ReturnType<typeof prepare>;
type Change = { opening?: WindowItem; returning: WindowItem[]; before?: string | undefined; focus?: WindowItem | undefined };
let mainVisible = true;
const entries = new Map<string, Entry>();
let snapshot: readonly WindowItem[] = [];
const listeners = new Set<() => void>();
const changes = new Set<(change: Change) => void>();
const bridge = typeof window === "undefined" ? undefined : window.dashbear?.windows;

function publish(change: Change) {
  snapshot = Array.from(entries.values(), e => e.item);
  flushSync(() => {
    changes.forEach(fn => fn(change));
    listeners.forEach(fn => fn());
  });
  window.dispatchEvent(new Event("db-workspace-moved"));
}

function dockItems(keys: string[], before?: string) {
  const returning = keys.map(key => entries.get(key)).filter((e): e is Entry => !!e);
  if (!returning.length) return;
  const focus = returning.find(e => !e.child.closed && e.child.document.hasFocus())?.item;
  for (const { item } of returning) entries.delete(item.key);
  // 同步提交完成后再释放原生窗，子级只根据归属寻址，与拆出顺序无关。
  publish({ returning: returning.map(e => e.item), before, focus });
  for (const { item, observer, stopWatchingTitleBar } of returning) {
    stopWatchingTitleBar();
    observer.disconnect();
    bridge?.release(item.key);
  }
}

export const windows = {
  available: !!bridge,
  get: (key: string) => entries.get(key)?.child,
  entry: (key: string) => entries.get(key),
  items: () => snapshot,
  mainVisible: () => mainVisible,
  focusedSession(topicId: string) {
    return snapshot.find(i => i.topicId === topicId && i.sessionId && entries.get(i.key)?.child.document.hasFocus())?.sessionId;
  },
  paneOwner(topicId: string, sessionId: string) {
    return entries.get(winKey("pane", topicId, sessionId)) ?? entries.get(winKey("session", topicId, sessionId))
      ?? entries.get(winKey("topic", topicId));
  },
  destination(item: WindowItem) {
    if (item.kind === "topic") return window;
    const session = item.kind === "pane" && windows.get(winKey("session", item.topicId, item.sessionId));
    return session || windows.get(winKey("topic", item.topicId)) || window;
  },
  focus(key: string) { bridge?.focus(key); },
  onChange(fn: (change: Change) => void) {
    changes.add(fn);
    return () => { changes.delete(fn); };
  },
  open(item: WindowItem, x?: number, y?: number) {
    if (!bridge) return;
    if (entries.has(item.key)) return windows.focus(item.key);
    const owner = windows.destination(item);
    const root = Array.from(owner.document.querySelectorAll<HTMLElement>("[data-window-surface]"))
      .find(el => el.dataset.windowSurface === item.key);
    if (root && !mayDetach(root)) return;
    const name = bridge.reserve(item.key, x, y);
    try {
      const child = name && window.open("about:blank", name);
      if (!child) throw new Error("window.open failed");
      entries.set(item.key, prepare(child, item));
    } catch (error) {
      if (name) bridge.release(item.key);
      console.warn("打开独立窗口失败", error);
      window.alert("无法打开独立窗口，内容已留在原处。");
      return;
    }
    publish({ opening: item, returning: [] });
    windows.focus(item.key);
  },
  dock: (key: string, before?: string) => dockItems([key], before),
  gather: (topicId?: string) => dockItems(snapshot.filter(item =>
    !topicId || (item.topicId === topicId && item.kind !== "topic")).map(i => i.key)),
};
bridge?.onClose(key => windows.dock(key));
bridge?.onVisibility((key, visible) => {
  const entry = entries.get(key);
  if (key === "main") {
    if (mainVisible === visible) return;
    mainVisible = visible;
  } else {
    if (!entry || entry.visible === visible) return;
    entry.visible = visible;
  }
  snapshot = snapshot.slice();
  listeners.forEach(fn => fn());
});

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const useWindows = () => useSyncExternalStore(subscribe, windows.items, windows.items);
