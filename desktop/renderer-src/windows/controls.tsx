import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftIcon, CopyIcon, ExternalLinkIcon, FolderIcon, SidebarToggleIcon, UsersIcon } from "../icons.js";
import { useWindows, windows, type WindowItem } from "./manager.js";
import "./controls.css";

const kinds = { topic: "课题", session: "会话", pane: "右栏" };
const icons = { topic: FolderIcon, session: UsersIcon, pane: SidebarToggleIcon };

export function WindowMenu({ owner }: { owner: Window }) {
  const items = useWindows();
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const visible = expanded && items.length > 0;

  useLayoutEffect(() => {
    if (!visible) {
      if (expanded) setExpanded(false);
      return;
    }
    const menu = panel.current!;
    const button = trigger.current!;
    const close = () => setExpanded(false);
    const place = () => {
      const { bottom, right } = button.getBoundingClientRect();
      menu.style.top = (bottom + 5) + "px";
      menu.style.left = Math.max(6, Math.min(owner.innerWidth - 6, right) - menu.offsetWidth) + "px";
      menu.style.maxHeight = Math.max(0, owner.innerHeight - bottom - 12) + "px";
    };
    const dismiss = (e: Event) => {
      if (!e.composedPath().includes(menu) && !e.composedPath().includes(button)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
      button.focus();
    };
    place();
    menu.querySelector("button")?.focus({ preventScroll: true });
    owner.addEventListener("resize", place);
    owner.addEventListener("blur", close);
    owner.addEventListener("pointerdown", dismiss, true);
    owner.addEventListener("focusin", dismiss, true);
    owner.addEventListener("keydown", key, true);
    return () => {
      owner.removeEventListener("resize", place);
      owner.removeEventListener("blur", close);
      owner.removeEventListener("pointerdown", dismiss, true);
      owner.removeEventListener("focusin", dismiss, true);
      owner.removeEventListener("keydown", key, true);
    };
  }, [owner, visible, expanded]);

  if (!items.length) return null;
  const groups = new Map<string, WindowItem[]>();
  for (const item of items) {
    if (!groups.has(item.topicId)) groups.set(item.topicId, []);
    groups.get(item.topicId)!.push(item);
  }
  function run(action: () => void) {
    setExpanded(false);
    action();
  }
  return <>
    <button ref={trigger} type="button" className="db-window-button" aria-expanded={visible}
      aria-label="窗口" title={"窗口（" + items.length + " 个独立窗口）"}
      onClick={() => setExpanded(!expanded)}><CopyIcon /></button>
    {visible && createPortal(
      <div className="db-window-menu" ref={panel} role="group" aria-label="窗口"
        onClick={e => e.stopPropagation()}>
        <div className="db-window-groups">
          {Array.from(groups, ([id, rows]) => {
            const name = rows[0]!.topicTitle;
            const duplicate = items.some(i => i.topicId !== id && i.topicTitle === name);
            return <section key={id}>
              <header>
                <strong title={name}>{name}</strong>{duplicate && <small>{id.slice(-6)}</small>}
                {rows.some(i => i.kind !== "topic") &&
                  <button type="button" onClick={() => run(() => windows.gather(id))}>收拢本课题</button>}
              </header>
              {rows.map(item => {
                const Icon = icons[item.kind];
                const label = item.kind === "topic" ? "课题窗口" : item.title;
                const here = windows.get(item.key) === owner;
                return <div className="db-window-row" key={item.key}>
                  <button type="button" title={"显示" + kinds[item.kind] + "窗口 · " + item.title}
                    aria-current={here || undefined} onClick={() => run(() => windows.focus(item.key))}>
                    <Icon size={14} /><span>{label}</span>{here && <small>当前</small>}
                  </button>
                  <button type="button" title={"收回" + kinds[item.kind]} aria-label={"收回" + item.title}
                    onClick={() => run(() => windows.dock(item.key))}><ArrowLeftIcon size={14} /></button>
                </div>;
              })}
            </section>;
          })}
        </div>
        <button type="button" className="db-window-gather" onClick={() => run(() => windows.gather())}>
          <CopyIcon size={14} />全部合并到主窗
        </button>
      </div>, owner.document.body)}
  </>;
}

export function WindowGrip({ item, compact }: { item: WindowItem; compact?: boolean }) {
  const detached = useWindows().some(i => i.key === item.key);
  const label = detached ? "收回" + kinds[item.kind] : "在新窗口中打开" + kinds[item.kind];
  const Icon = detached ? ArrowLeftIcon : ExternalLinkIcon;
  return <button type="button" className={"db-window-button db-window-grip" + (compact ? " is-compact" : "")}
    title={label + (detached ? "，或拖回原处" : "，或拖出窗口")} aria-label={label}
    onPointerDown={e => { e.stopPropagation(); startWindowDrag(e, item); }}
    onDoubleClick={e => e.stopPropagation()}
    onClick={e => {
      e.stopPropagation();
      if (detached) windows.dock(item.key);
      else windows.open(item);
    }}><Icon size={compact ? 13 : 15} /></button>;
}

type Drop = { zone: HTMLElement; edge?: "left" | "right"; before?: string } | "open" | null;

function inside(w: Window, e: PointerEvent, margin = 0) {
  return !w.closed && !w.document.hidden && e.screenX >= w.screenX - margin && e.screenY >= w.screenY - margin
    && e.screenX < w.screenX + w.outerWidth + margin && e.screenY < w.screenY + w.outerHeight + margin;
}

function dropAt(source: Window, item: WindowItem, e: PointerEvent): Drop {
  const detached = windows.get(item.key);
  const target = windows.destination(item);
  if (detached ? detached !== source : source !== target) return null;
  // Never guess which obscured surface was intended when windows overlap.
  const views = new Set([source, window, ...windows.items().map(i => windows.get(i.key))]);
  for (const view of views) {
    if (view && (!detached || view !== target) && inside(view, e, view === source ? 12 : 0)) return null;
  }
  if (!detached) return "open";
  if (!inside(target, e)) return null;
  // Child windows have native frames. Electron reports outer bounds in screen coordinates.
  const border = Math.max(0, (target.outerWidth - target.innerWidth) / 2);
  const x = e.screenX - target.screenX - border;
  const y = e.screenY - target.screenY - Math.max(0, target.outerHeight - target.innerHeight - border);
  const hit = target.document.elementFromPoint(x, y);
  let zone = hit?.closest<HTMLElement>("[data-window-drop]");
  if (!zone && item.kind === "pane") {
    // The return strip stays transparent to scrollbars and ordinary pointer input.
    const strip = hit?.closest("section.bc")?.querySelector<HTMLElement>(":scope > .db-pane-return");
    const rect = strip?.getBoundingClientRect();
    if (rect && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) zone = strip;
  }
  if (!zone) return null;
  const { windowDrop, dropTopic, dropSession } = zone.dataset;
  if (windowDrop !== item.key && windowDrop !== item.kind ||
      dropTopic !== undefined && dropTopic !== item.topicId ||
      dropSession !== undefined && dropSession !== item.sessionId) return null;
  const tab = item.kind === "topic" && hit?.closest<HTMLElement>(".db-tab[data-topic-tab]");
  if (!tab) return { zone };
  const rect = tab.getBoundingClientRect();
  const left = x < rect.left + rect.width / 2;
  const tabs = Array.from(zone.querySelectorAll<HTMLElement>(".db-tab[data-topic-tab]"));
  const before = left ? tab : tabs[tabs.indexOf(tab) + 1];
  return { zone: tab, edge: left ? "left" : "right", before: before?.dataset.topicTab ?? "" };
}

export function startWindowDrag(event: React.PointerEvent, item: WindowItem) {
  if (event.button !== 0 || !event.isPrimary || event.defaultPrevented) return;
  const anchor = event.currentTarget;
  const source = anchor.ownerDocument.defaultView!;
  const { pointerId, screenX, screenY } = event;
  anchor.setPointerCapture(pointerId);
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let dragging = false;
  let canceled = false;
  let active: HTMLElement | undefined;
  const hint = anchor.ownerDocument.createElement("div");
  hint.className = "db-window-hint";
  function clear() {
    active?.removeAttribute("data-window-over");
    active = undefined;
    hint.remove();
  }
  function move(e: PointerEvent) {
    if (canceled || e.pointerId !== pointerId) return;
    if (!dragging && Math.hypot(e.screenX - screenX, e.screenY - screenY) < 7) return;
    dragging = true;
    const drop = dropAt(source, item, e);
    const zone = drop && drop !== "open" ? drop.zone : undefined;
    if (active !== zone) clear();
    active = zone;
    if (drop && drop !== "open") {
      const marker = drop.edge ?? "inside";
      if (drop.zone.dataset.windowOver !== marker) drop.zone.dataset.windowOver = marker;
    }
    const host = active?.ownerDocument ?? anchor.ownerDocument;
    const view = host.defaultView!;
    if (!hint.isConnected) host.body.append(hint);
    const message = drop === "open" ? "在新窗口中打开" + kinds[item.kind]
      : drop ? "放回" + (item.kind === "topic" ? "主窗" : item.topicTitle + " · " + item.title)
      : windows.get(item.key) ? "拖回原处 · 松开取消" : "拖出窗口 · 松开取消";
    if (hint.textContent !== message) hint.textContent = message;
    hint.style.left = Math.max(6, Math.min(e.screenX - view.screenX + 12, view.innerWidth - hint.offsetWidth - 6)) + "px";
    hint.style.top = Math.max(6, Math.min(e.screenY - view.screenY + 16, view.innerHeight - hint.offsetHeight - 6)) + "px";
  }
  function finish() {
    controller.abort();
    clear();
    if (anchor.hasPointerCapture(pointerId)) anchor.releasePointerCapture(pointerId);
  }
  function suppressClick() {
    // Chromium sends click after pointerup even when the pointer was captured outside.
    const swallow = (e: MouseEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
    source.addEventListener("click", swallow, { capture: true, once: true });
    source.setTimeout(() => source.removeEventListener("click", swallow, true), 0);
  }
  source.addEventListener("dragstart", e => e.preventDefault(), options);
  source.addEventListener("pointermove", move, options);
  source.addEventListener("pointerup", e => {
    if (e.pointerId !== pointerId) return;
    finish();
    if (!dragging && !canceled) return;
    suppressClick();
    if (canceled) return;
    const drop = dropAt(source, item, e);
    if (drop === "open") windows.open(item, e.screenX, e.screenY);
    else if (drop) windows.dock(item.key, drop.before);
  }, options);
  source.addEventListener("keydown", e => {
    if (e.key !== "Escape") return;
    e.stopImmediatePropagation();
    e.preventDefault();
    canceled = true;
    clear();
  }, options);
  const lost = (e: PointerEvent) => { if (e.pointerId === pointerId) finish(); };
  source.addEventListener("pointercancel", lost, options);
  source.addEventListener("lostpointercapture", lost, options);
  source.addEventListener("blur", finish, { signal: controller.signal });
  source.addEventListener("pagehide", finish, options);
}
