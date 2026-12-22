import { useSyncExternalStore } from "react";
import type { PageContext } from "../../page-chat-types.js";

export type SessionSlot = {
  topicId: string;
  host: HTMLDivElement;
  sessionId: string;
  messageId: string | undefined;
  pinned: string | undefined;
  material: PageContext;
  pin: (sessionId?: string, unavailable?: boolean) => void;
  open: (sessionId: string, messageId?: string) => void;
};

type Sidebar = { open: boolean; toggle: () => void; slot: SessionSlot | undefined };

// 标题栏和会话工作台在页面树外，只连接当前窗口的可见页。卸载旧页不能断开新页。
let current: Sidebar | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const snapshot = () => current;
export function useSidebar() {
  return useSyncExternalStore(subscribe, snapshot, () => undefined);
}
export function stillOpen(slot: SessionSlot) {
  const active = current?.slot;
  return active?.host === slot.host && active.sessionId === slot.sessionId && active.material.key === slot.material.key;
}
export function mountSidebar(sidebar: Sidebar) {
  current = sidebar;
  listeners.forEach(listener => listener());
  return () => {
    if (current !== sidebar) return;
    current = undefined;
    listeners.forEach(listener => listener());
  };
}

const prefix = "dashbear.rightSidebar.";
export function preference(key: string) {
  try { return localStorage.getItem(prefix + key) ?? undefined; }
  catch { return undefined; }
}
export function savePreference(key: string, value?: string) {
  try {
    if (value === undefined) localStorage.removeItem(prefix + key);
    else localStorage.setItem(prefix + key, value);
    return true;
  } catch { return false; }
}

// 明文插入当前草稿。名称、路径、版本和选段是点击时的快照，换页不改写。
export function materialReference(material: PageContext) {
  const { title, path, runId, revision, selection, dirty } = material;
  const reference = ["引用材料「" + title + "」", path || runId, revision && "版本 " + revision,
    dirty && "含未保存修改，请核对版本"].filter(Boolean).join(" · ");
  return selection ? reference + "\n" + selection : reference;
}

export const minSidebar = 310;
export const minPage = 460;
export function sidebarWidth(width: number, available: number) {
  return Math.max(minSidebar, Math.min(width, 820, available - minPage));
}

// 用户明确放开的固定签在本次材料内仍可续聊，离开即失效。
export function sessionChoice(pinned: string | undefined, source: string | undefined) {
  const id = source || pinned;
  return { id, temporary: !!id && id !== pinned };
}
