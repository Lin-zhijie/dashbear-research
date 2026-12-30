// Runs only in the isolated world of a blank, offline guest. Never expose IPC
// or execute document code in this world. The inner frame has an opaque origin.
const { ipcRenderer } = require("electron");

const policy = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
  "img-src data: blob:", "font-src data:", "media-src data: blob:",
  "connect-src 'none'", "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
].join("; ");

function installControls() {
  // WebRTC peer traffic does not follow fetch's connect-src restrictions.
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
    Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
  }
  const publish = (kind, value) => parent.postMessage({ kind, value }, "*");
  window.dashbearPreview = Object.freeze({
    setSelection(text) {
      if (typeof text === "string") publish("selection", text.length <= 2000 ? text : "");
    },
  });
  addEventListener("DOMContentLoaded", () => {
    const measure = () => {
      const body = document.body;
      if (!body) return;
      const box = body.getBoundingClientRect();
      publish("height", Math.ceil(Math.max(box.bottom, body.scrollHeight + box.top) +
        (parseFloat(getComputedStyle(body).marginBottom) || 0)));
    };
    new ResizeObserver(measure).observe(document.body);
    measure();
  }, { once: true });
}

ipcRenderer.once("preview:render", (_event, html, dark) => {
  if (typeof html !== "string" || html.length > 8 * 1024 * 1024) return;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("allow", "clipboard-read 'none'; clipboard-write 'none'; camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'");
  frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:none";
  frame.title = "离线 HTML 预览";
  // Limit traffic even if a document continuously changes size or sends messages.
  let pending = {}, timer;
  window.addEventListener("message", event => {
    if (event.source !== frame.contentWindow || event.origin !== "null") return;
    const { kind, value } = event.data || {};
    if (kind === "height" && Number.isFinite(value)) pending.height = Math.max(64, Math.min(640, value));
    else if (kind === "selection" && typeof value === "string" && value.length <= 2000) pending.selection = value;
    else return;
    timer ??= setTimeout(() => {
      ipcRenderer.sendToHost("preview:change", pending);
      pending = {};
      timer = undefined;
    }, 60);
  });
  frame.onload = () => ipcRenderer.sendToHost("preview:ready");
  frame.srcdoc = '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy +
    '"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off">' +
    '<style>:where(html){color-scheme:' + (dark ? 'dark' : 'light') + ';font:14px/1.5 system-ui,sans-serif}</style>' +
    '<script>(' + installControls.toString() + ')()</script>' + html;
  document.body.replaceChildren(frame);
});
