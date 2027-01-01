import { useLayoutEffect, useRef, useState } from "react";
import { windows } from "../windows/manager.js";
import "./plugin-surface.css";

type FrameParent = Window & {
  sendToPluginFrame?: (frame: HTMLIFrameElement, message: unknown) => void;
};

export function postPluginMessage(frame: HTMLIFrameElement, message: unknown) {
  const parent = frame.ownerDocument.defaultView as FrameParent | null;
  if (parent?.sendToPluginFrame) parent.sendToPluginFrame(frame, message);
  else frame.contentWindow?.postMessage(message, "*");
}

// The slot follows the React page. Only its native rectangle moves. Keeping
// the iframe in the same document also preserves nested editors and undo.
export function usePluginSurface(src: string, visible: boolean, title: string) {
  const slot = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const lease = useRef("");
  const [failed, setFailed] = useState(false);
  const bridge = window.dashbear?.workspaceFrames;
  const native = !!bridge && !failed;

  useLayoutEffect(() => {
    if (!bridge || !native || !src || !slot.current) return;
    const id = bridge.reserve();
    const child = id && window.open("about:blank", id);
    if (!child) {
      if (id) bridge.release(id);
      setFailed(true);
      return;
    }
    child.opener = null;
    child.name = "";
    lease.current = id;
    const doc = child.document;
    doc.body.style.margin = "0";
    const iframe = doc.createElement("iframe");
    iframe.allow = "clipboard-read; clipboard-write";
    iframe.style.cssText = "display:block;width:100vw;height:100vh;border:0";
    frame.current = iframe;

    const relay = doc.createElement("script");
    relay.src = new URL("plugin-frame.js", window.location.href).href;
    relay.onload = () => {
      if (frame.current !== iframe) return;
      iframe.src = src;
      doc.body.appendChild(iframe);
    };
    relay.onerror = () => { if (frame.current === iframe) setFailed(true); };
    doc.head.appendChild(relay);
    return () => {
      relay.onload = relay.onerror = null;
      if (frame.current === iframe) frame.current = null;
      lease.current = "";
      bridge.release(id);
    };
  }, [native, bridge, src]);

  useLayoutEffect(() => {
    if (frame.current) frame.current.title = title;
  }, [native, src, title]);

  useLayoutEffect(() => {
    const element = slot.current;
    const id = lease.current;
    if (!element || !id || !bridge || !native || !visible) return;
    let owner: Window | null = null;
    let last = "";
    let resize: ResizeObserver | undefined;
    const sync = () => {
      const view = element.ownerDocument.defaultView;
      if (view !== owner) {
        owner?.removeEventListener("resize", sync);
        owner?.removeEventListener("scroll", sync, true);
        resize?.disconnect();
        owner = view;
        if (view) {
          resize = new view.ResizeObserver(sync);
          resize.observe(element);
        }
        owner?.addEventListener("resize", sync);
        owner?.addEventListener("scroll", sync, true);
      }
      const key = view === window ? "main" : windows.items().find(item => windows.get(item.key) === view)?.key;
      const rect = element.getBoundingClientRect();
      const x = Math.max(0, rect.left), y = Math.max(0, rect.top);
      const width = Math.min(rect.right, view?.innerWidth ?? 0) - x;
      const height = Math.min(rect.bottom, view?.innerHeight ?? 0) - y;
      const show = key && element.isConnected && width >= 1 && height >= 1 && element.checkVisibility({ visibilityProperty: true });
      const next = show ? JSON.stringify([key, x, y, width, height, view?.devicePixelRatio]) : "hidden";
      if (next === last) return;
      last = next;
      bridge.place(id, key ?? "main", show ? { x, y, width, height } : null);
    };
    window.addEventListener("db-workspace-moved", sync);
    sync();
    return () => {
      resize?.disconnect();
      window.removeEventListener("db-workspace-moved", sync);
      owner?.removeEventListener("resize", sync);
      owner?.removeEventListener("scroll", sync, true);
      bridge.place(id, "main", null);
    };
  }, [native, bridge, visible, src]);

  return { native, slot, frame };
}
