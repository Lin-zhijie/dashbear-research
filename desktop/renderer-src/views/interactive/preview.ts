import type { WebviewTag } from "electron";
import type { ChatScope } from "../../chat-types.js";

export type ChatPreview = ChatScope & { html: string; messageId: string; index: number; title?: string };
export type PreviewState = { height: number; selection: string; status: "loading" | "ready" | "failed"; expanded: boolean };
export const initial: PreviewState = { height: 240, selection: "", status: "loading", expanded: false };
export function previewKey({ topicId, sessionId, messageId, index }: ChatPreview) {
  return JSON.stringify([topicId, sessionId, messageId, index]);
}

export function checkHtml(html: string, inline = false) {
  const limit = inline ? 1 : 8;
  if (html.length > limit * 1048576 || new TextEncoder().encode(html).length > limit * 1048576)
    return inline ? "内容超过 1 MiB，请保存为 HTML 文件后预览。" : "文件超过 8 MiB，无法完整预览。";
  if (!html.trim() || html.includes("\0")) return "请使用完整的 UTF-8 HTML 文档。";
  return "";
}
export const htmlFile = (path: string) => /\.html?$/i.test(path);

export function changeFromGuest(value: unknown): Partial<PreviewState> {
  const next: Partial<PreviewState> = {};
  if (!value || typeof value !== "object") return next;
  const { selection, height } = value as Partial<PreviewState>;
  if (typeof selection === "string" && selection.length <= 2000)
    next.selection = selection.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  if (typeof height === "number" && Number.isFinite(height)) next.height = Math.min(640, Math.max(64, Math.ceil(height)));
  return next;
}

type Slot = { host: HTMLElement; expanded: boolean; update: (s: PreviewState) => void };
const live = new Map<string, Preview>();

// Only the inert, same-origin holder moves. Moving the webview itself causes
// Electron to dispose it. The untrusted document never enters the holder DOM.
class Preview {
  private slots = new Set<Slot>();
  private holder = document.createElement("iframe");
  private state = initial;
  private release: (() => void) | undefined;
  constructor(readonly topicId: string, readonly html: string, private key?: string) {
    this.holder.className = "db-html-holder";
    this.holder.title = "交互预览";
  }

  private publish(next: Partial<PreviewState>) {
    this.state = { ...this.state, ...next };
    for (const slot of this.slots) slot.update(this.state);
  }

  private place() {
    const slots = [...this.slots];
    const active = slots.find(s => s.expanded) || slots[0];
    if (!active) return;
    if (this.holder.parentElement !== active.host && active.host.isConnected) {
      if (this.holder.ownerDocument === active.host.ownerDocument && this.holder.isConnected && active.host.moveBefore) active.host.moveBefore(this.holder, null);
      else active.host.appendChild(this.holder);
    }
    this.publish({ expanded: active.expanded });
    if (!this.release) this.start();
  }

  attach(slot: Slot) {
    if (this.state.status === "failed") {
      this.state = initial;
      this.release = undefined;
    }
    this.slots.add(slot);
    this.place();
    return () => {
      this.slots.delete(slot);
      if (this.slots.size) return this.place();
      if (this.key && live.get(this.key) === this) live.delete(this.key);
      this.release?.();
      this.holder.remove();
    };
  }

  private start() {
    const api = window.dashbear.browser;
    let disposed = false;
    let lease = "";
    let guest: WebviewTag | undefined;
    const timeout = window.setTimeout(() => fail(), 12000);
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      clearTimeout(timeout);
      guest?.remove();
      if (lease) void api.release(lease).catch(() => {});
    };
    const fail = () => {
      if (disposed) return;
      dispose();
      this.publish({ status: "failed", selection: "" });
    };
    this.release = dispose;
    const attach = async () => {
      const reservation = await api.acquire(this.topicId, "preview");
      if (disposed) return api.release(reservation.lease);
      lease = reservation.lease;
      if (reservation.partition !== "dashbear-offline-html") return fail();
      const body = this.holder.contentDocument?.body;
      if (!body) return fail();
      body.style.margin = "0";
      // Create in the top frame where Electron registered its custom element.
      const el = document.createElement("webview") as WebviewTag;
      guest = el;
      el.setAttribute("partition", reservation.partition);
      el.setAttribute("src", "about:blank#" + lease);
      el.setAttribute("aria-label", "隔离的 HTML 页面");
      el.style.cssText = "display:flex;width:100vw;height:100vh";
      el.addEventListener("dom-ready", () => {
        if (!disposed) void el.send("preview:render", this.html, document.documentElement.dataset.theme === "dark").catch(fail);
      });
      el.addEventListener("ipc-message", e => {
        if (disposed) return;
        if (e.channel === "preview:ready") {
          clearTimeout(timeout);
          this.publish({ status: "ready" });
        } else if (e.channel === "preview:change") this.publish(changeFromGuest(e.args[0]));
      });
      el.addEventListener("render-process-gone", fail);
      el.addEventListener("destroyed", fail);
      body.appendChild(el);
    };
    void attach().catch(fail);
  }
}

export function mountPreview(slot: Slot, topicId: string, html: string, key?: string) {
  let preview = key ? live.get(key) : undefined;
  if (!preview || preview.html !== html || preview.topicId !== topicId) {
    preview = new Preview(topicId, html, key);
    if (key) live.set(key, preview);
  }
  return preview.attach(slot);
}
