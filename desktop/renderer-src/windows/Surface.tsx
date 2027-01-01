import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BrandMark } from "../icons.js";
import { WindowGrip, WindowMenu, startWindowDrag } from "./controls.js";
import { useWindows, windows } from "./manager.js";
import "./surface.css";

// React portal 的容器始终是同一个节点。改变 portal 的 target 会卸载会话和编辑器。
function relocate(root: HTMLElement, target: HTMLElement) {
  if (target === root.parentNode) return;
  if (!root.isConnected) {
    target.appendChild(root);
    return;
  }
  if (target.isConnected && root.ownerDocument === target.ownerDocument && target.moveBefore) {
    target.moveBefore(root, null);
    return;
  }
  const focused = root.ownerDocument.activeElement as HTMLElement | null;
  const restore = focused && root.contains(focused) ? focused : null;
  const selection = restore && "selectionStart" in restore ? restore as HTMLTextAreaElement : null;
  const start = selection?.selectionStart, end = selection?.selectionEnd;
  const offsets = Array.from(root.querySelectorAll<HTMLElement>(":not(svg *)"))
    .filter(node => node.scrollTop || node.scrollLeft)
    .map(node => [node, node.scrollTop, node.scrollLeft] as const);
  target.appendChild(root);
  const restoreOffsets = () => {
    if (root.parentNode !== target) return;
    for (const [node, top, left] of offsets) { node.scrollTop = top; node.scrollLeft = left; }
  };
  restoreOffsets();
  restore?.focus({ preventScroll: true });
  if (selection && start != null && end != null) selection.setSelectionRange(start, end);
  if (offsets.length) target.ownerDocument.defaultView?.requestAnimationFrame(restoreOffsets);
}

export function Surface({ target, children, inline = false, name }: React.PropsWithChildren<{
  target?: HTMLElement | null; inline?: boolean; name: string;
}>) {
  const [root] = useState(() => {
    const node = document.createElement("div");
    node.dataset.windowSurface = name;
    return node;
  });
  const anchor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = target ?? anchor.current;
    root.style.display = host ? "contents" : "none";
    relocate(root, host || document.body);
  }, [target, root, inline]);
  useLayoutEffect(() => () => root.remove(), [root]);
  return <>{inline && <div ref={anchor} style={{ display: "contents" }} />}{createPortal(children, root)}</>;
}

export function WindowLayer() {
  const items = useWindows();
  return <>{items.map(item => {
    const entry = windows.entry(item.key)!;
    const parent = windows.destination(item);
    const parentKey = items.find(i => windows.get(i.key) === parent)?.key || "main";
    return createPortal(<>
      <div className="db-brand-left"><BrandMark size={27} /></div>
      <button type="button" className="db-window-parent" title={item.kind === "topic" ? "显示主窗" : "显示上级窗口 · " + item.topicTitle}
        onClick={() => windows.focus(parentKey)}>{item.kind === "topic" ? "DashBear" : item.topicTitle}</button>
      <span aria-hidden>›</span>
      <strong title={item.title + " · 拖回原处合并"} onPointerDown={e => startWindowDrag(e, item)}>{item.title}</strong>
      <div className="db-window-space" />
      <div className="db-topbar-right">
        <WindowMenu owner={entry.child} />
        <WindowGrip item={item} />
      </div>
    </>, entry.header, item.key);
  })}</>;
}
