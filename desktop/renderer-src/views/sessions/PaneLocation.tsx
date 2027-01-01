import { windows } from "../../windows/manager.js";
import React, { useLayoutEffect, useRef } from "react";
import type { ChatScope } from "../../chat-types.js";
import type { PageContext } from "../../page-chat-types.js";
import type { builtInTabs, PaneTab } from "./session-pane-bus.js";

// A mounted surface owns the visible slots. A page only describes its own
// resource. Background frames cannot choose a recipient or publish a prompt.
type Tab = PaneTab | "new";
type Surface = { top: Tab | null; bottom: Tab | null; focused?: Tab | undefined };
type Target = {
  title?: string | undefined;
  path?: string | undefined;
  key?: string | undefined;
  objectType?: string | undefined;
  anchor?: string | undefined;
  dirty?: boolean | undefined;
};
const labels: Record<typeof builtInTabs[number], string> = {
  board: "概览", files: "文件", tasks: "任务", reports: "报告", git: "Git", terminal: "终端",
};
const compact = (s?: string) => (s || "").replace(/[\s\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, " ").trim();
function part(s: string | undefined, length: number) {
  if (length <= 0) return "";
  const value = compact(s);
  if (/https?:\/\/|file:\/\/|(?:^|\s)[a-z]:[\\/]/i.test(value)) return "";
  if (value.length <= length) return value;
  return value.slice(0, length - 1).replace(/[\ud800-\udbff]$/, "") + "…";
}
function stable(value: string | undefined, max = 130) {
  if (!value || value.length > max || /[\\\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]|(?:^|\/)\.\.(?:\/|$)|^\/|^[a-z]+:\/|:\/\//i.test(value)) return "";
  return value;
}

export function pluginPosition(page: PageContext | null, label: string): Target {
  if (!page) return { title: label };
  return {
    title: page.title === label ? label : [label, page.title].filter(Boolean).join(" · "),
    key: page.key === "@page" ? undefined : page.key, path: page.path, anchor: page.location, dirty: page.dirty,
  };
}

// Use typed fields only. In particular, a browser title/URL, selection,
// instructions, terminal contents and unsaved text never enter this projection.
export function describePosition(tab: Tab, target: Target = {}) {
  if (tab.startsWith("web:")) return "网页 · 浏览视图";
  if (tab === "interactive") {
    const id = stable(target.key);
    return id ? "交互预览 · " + id : "交互预览";
  }
  if (tab === "terminal") return "终端";
  if (tab === "new") return "新标签页";
  const label = tab.startsWith("plugin:") ? "工作台"
    : tab.startsWith("artifact:") ? "产物" : labels[tab as keyof typeof labels];
  const relative = target.path?.replaceAll("\\", "/");
  const id = stable(target.key);
  const kind = stable(target.objectType);
  const file = stable(relative);
  const object = (id && kind && stable(kind + "/" + id)) || id;
  const owned = tab === "tasks" || tab.startsWith("artifact:") || tab.startsWith("plugin:");
  // 任务路径和产物变体需要与原对象一起定位。保留完整字段，不能截断后当成另一个键。
  const pair = owned && object && file && object !== file ? stable(object + " · " + file) : "";
  const key = pair || (owned || tab === "reports" ? object || file : file || object);
  const anchor = part(target.anchor, 65);
  const leaf = !pair && (!key || owned) && relative && relative !== key && stable(relative, 2048)
    ? relative.split("/").at(-1) : undefined;
  const title = part((owned && leaf) || target.title || leaf || (tab.startsWith("plugin:")
    ? tab.slice(tab.indexOf(":") + 1) : undefined), 48);
  const fields = [label, title, key, anchor, target.dirty ? "未保存" : ""];
  const unique = fields.filter((field, i) => field && fields.indexOf(field) === i);
  if (unique.join(" · ").length <= 152) return unique.join(" · ");
  // Prefer a complete locator over display text. A truncated ID is not a link.
  const short = [label, key, target.dirty ? "未保存" : ""].filter(Boolean).join(" · ");
  const rest = part(anchor, 149 - short.length);
  return rest ? short + " · " + rest : short;
}

const scopeKey = ({ topicId, sessionId }: ChatScope) => JSON.stringify([topicId, sessionId]);
export const PaneSession = React.createContext<string | undefined>(undefined);
const targetKey = (topicId: string, tab: Tab, sessionId?: string) => JSON.stringify([topicId, tab, sessionId]);
type Owner<T> = { token: object; value: T };
export class PaneLocations {
  private surfaces = new Map<string, Owner<Surface>>();
  private targets = new Map<string, Owner<string>>();
  private put<T>(map: Map<string, Owner<T>>, key: string, value: T) {
    const token = {};
    map.set(key, { value, token });
    return () => {
      if (map.get(key)?.token !== token) return;
      map.delete(key);
    };
  }
  show(scope: ChatScope, surface: Surface) {
    return this.put(this.surfaces, scopeKey(scope), surface);
  }
  publish(topicId: string, tab: Tab, value: string, sessionId?: string) {
    return this.put(this.targets, targetKey(topicId, tab, sessionId), value);
  }
  focus(scope: ChatScope, tab: Tab) {
    const surface = this.surfaces.get(scopeKey(scope))?.value;
    if (!surface || (tab !== surface.top && tab !== surface.bottom) || tab === surface.focused) return;
    surface.focused = tab;
  }
  read(scope: ChatScope) {
    const s = this.surfaces.get(scopeKey(scope))?.value;
    if (!s) return undefined;
    if (!s.top) return "已收起";
    const label = (tab: Tab) => this.targets.get(targetKey(scope.topicId, tab, scope.sessionId))?.value
      || this.targets.get(targetKey(scope.topicId, tab))?.value || describePosition(tab);
    if (!s.bottom) return label(s.top);
    const lower = s.focused === s.bottom;
    return (lower ? "上 " : "上（当前）") + label(s.top) + (lower ? " ｜ 下（当前）" : " ｜ 下 ") + label(s.bottom);
  }
}
const locations = new PaneLocations();
export const currentPaneLocation = (scope: ChatScope) => locations.read(scope);
// Programmatic navigation selects a visible slot without stealing keyboard focus from chat.
export const focusPaneLocation = (scope: ChatScope, tab: Tab) => locations.focus(scope, tab);
export function usePaneSurface({ topicId, sessionId }: ChatScope, active: boolean, top: Tab | null, bottom: Tab | null) {
  const owner = windows.paneOwner(topicId, sessionId)?.child;
  const previous = useRef<Surface | undefined>(undefined);
  useLayoutEffect(() => {
    if (!active) return;
    const window = owner ?? globalThis.window;
    const document = window.document;
    const scope = { topicId, sessionId };
    const last = previous.current;
    const surface: Surface = { top, bottom, focused: top && last?.top === top && last.bottom === bottom
      ? last.focused : top ?? undefined };
    previous.current = surface;
    const hide = locations.show(scope, surface);
    if (!top || !bottom) return hide;
    // Docked views are React portals. Follow the physical panel, including
    // webviews and focus transfers to the plugin's cross-origin iframe.
    const locate = (node: EventTarget | null) => {
      const panel = (node as Element | null)?.closest?.<HTMLElement>('[id^="srp-panel-"]');
      const host = panel?.closest<HTMLElement>("[data-pane-session]");
      if (!panel || host?.dataset.paneTopic !== topicId || host.dataset.paneSession !== sessionId) return;
      const tab = panel.id.slice("srp-panel-".length);
      if (tab === top || tab === bottom) locations.focus(scope, tab);
    };
    const focus = (event: Event) => locate(event.target);
    let frame = 0;
    const enterFrame = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => locate(document.activeElement));
    };
    const events = ["pointerdown", "focusin", "wheel"];
    for (const name of events) document.addEventListener(name, focus, { capture: true, passive: true });
    window.addEventListener("blur", enterFrame);
    return () => {
      for (const name of events) document.removeEventListener(name, focus, true);
      window.removeEventListener("blur", enterFrame);
      cancelAnimationFrame(frame);
      hide();
    };
  }, [topicId, sessionId, active, top, bottom, owner]);
}
// The reading position follows the document actually in the viewport. Only
// the heading is exposed. Callers disable this for drafts and non-document views.
export function useReadingHeading(root: React.RefObject<HTMLElement | null>, key?: string, revision?: unknown) {
  const [current, setCurrent] = React.useState<{ key: string; label: string }>();
  useLayoutEffect(() => {
    const host = root.current;
    if (!host || !key) return;
    const body = host.querySelector<HTMLElement>(".db-prose");
    const reader = body?.closest<HTMLElement>(".db-reader-main, .srp-detail-scroll") ?? host;
    if (!body) { setCurrent(undefined); return; }
    const entries = [...body.querySelectorAll<HTMLElement>("h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]")];
    let frame = 0;
    const read = () => {
      frame = 0;
      const top = reader.getBoundingClientRect().top + 48;
      let low = 0, high = entries.length;
      while (low < high) {
        const i = (low + high) >>> 1;
        if (entries[i]!.getBoundingClientRect().top <= top) low = i + 1;
        else high = i;
      }
      const label = part(entries[low - 1]?.textContent ?? "", 52);
      setCurrent(old => old?.key === key && old.label === label ? old : { key, label });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(read); };
    const observer = new ResizeObserver(schedule);
    observer.observe(body);
    reader.addEventListener("scroll", schedule, { passive: true });
    read();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      reader.removeEventListener("scroll", schedule);
    };
  }, [root, key, revision]);
  return current && current.key === key ? current.label : undefined;
}

export function usePaneTarget(topicId: string, tab: Tab, visible: boolean, target: Target) {
  const sessionId = React.useContext(PaneSession);
  const value = visible ? describePosition(tab, target) : "";
  useLayoutEffect(() => {
    if (value) return locations.publish(topicId, tab, value, sessionId);
  }, [topicId, tab, value, sessionId]);
}
