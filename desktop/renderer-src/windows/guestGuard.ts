import { useLayoutEffect, useState, type RefObject } from "react";

// Chromium disposes a webview when its document changes. This includes hidden
// tabs and HTML previews whose guest is nested in an otherwise empty iframe.
export function mayDetach(root: HTMLElement) {
  const guest = root.querySelector("iframe, webview, .db-html-holder, .db-web-viewport[data-guest]");
  if (!guest) return true;
  const reason = guest.matches("iframe")
    ? "此页面正在使用兼容预览，请先保存并关闭相应标签。"
    : guest.matches(".db-html-holder")
    ? "请先将交互预览切到源码，或关闭预览。"
    : guest.closest(".db-web-pane")
      ? "请先保存网页中的编辑并关闭网页标签。"
      : "请先完成或取消登录。";
  window.alert("移动窗口会中断当前页面。" + reason);
  return false;
}

// Wait for the enclosing portal to be in its final document before acquiring
// a guest. Returning to the main window automatically resumes the requested page.
export function useGuestHost(ref: RefObject<HTMLElement | null>) {
  const [state, setState] = useState<"pending" | "main" | "detached">("pending");
  useLayoutEffect(() => {
    const check = () => {
      const node = ref.current;
      if (node?.isConnected) setState(node.ownerDocument === document ? "main" : "detached");
    };
    queueMicrotask(check);
    window.addEventListener("db-workspace-moved", check);
    return () => window.removeEventListener("db-workspace-moved", check);
  }, [ref]);
  return state;
}
