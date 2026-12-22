import React, { useEffect, useState } from "react";
import { markdownHref } from "./markdown.js";

type Menu = { href: string; left: number; top: number; feedback?: string };

// Full conversations own their richer context menu. All other Markdown
// surfaces share a single command and never copy the renderer URL.
export function MarkdownLinkMenu() {
  const [menu, show] = useState<Menu>();
  useEffect(() => {
    function context(event: MouseEvent) {
      if (event.defaultPrevented) return;
      const href = markdownHref(event.target);
      if (!href) return;
      event.preventDefault();
      show({ href, left: Math.max(4, Math.min(innerWidth - 120, event.clientX)),
        top: Math.max(4, Math.min(innerHeight - 36, event.clientY)) });
    }
    function copy(event: ClipboardEvent) {
      if (event.defaultPrevented || !event.clipboardData || !window.getSelection()?.isCollapsed) return;
      const href = markdownHref(event.target);
      if (!href) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", href);
    }
    document.addEventListener("contextmenu", context);
    document.addEventListener("copy", copy);
    return () => {
      document.removeEventListener("contextmenu", context);
      document.removeEventListener("copy", copy);
    };
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = () => show(undefined);
    const timer = menu.feedback ? window.setTimeout(close, 1200) : undefined;
    document.addEventListener("scroll", close, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("scroll", close, true);
    };
  }, [menu]);
  if (!menu) return null;
  async function copy(selected: Menu) {
    let feedback = "已复制";
    try { await navigator.clipboard.writeText(selected.href); }
    catch { feedback = "复制失败"; }
    show(current => current === selected ? { ...selected, feedback } : current);
  }
  return <button autoFocus type="button" className="db-btn" aria-live="polite"
    style={{ position: "fixed", zIndex: 100, left: menu.left, top: menu.top, boxShadow: "var(--shadow)" }}
    onBlur={() => show(undefined)} onKeyDown={event => { if (event.key === "Escape") show(undefined); }}
    onClick={() => void copy(menu)}>{menu.feedback ?? "复制链接"}</button>;
}
