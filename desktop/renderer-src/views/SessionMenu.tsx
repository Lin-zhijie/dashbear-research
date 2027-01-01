import { isImeKey } from "../ime.js";
import React, { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function SessionMenu({
  anchor,
  close,
  children,
  alignStart = false,
  variant,
}: {
  anchor: HTMLButtonElement;
  close: () => void;
  children: React.ReactNode;
  alignStart?: boolean;
  variant?: "model" | "permission" | "effort" | "archive";
}) {
  const document = anchor.ownerDocument;
  const window = document.defaultView!;
  const { innerHeight, innerWidth } = window;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const gap = 5;
      const above = rect.top - gap - 6, below = innerHeight - rect.bottom - gap - 6;
      const up = !!variant ? above >= below : menu.offsetHeight > below && above > below;
      menu.style.setProperty("--wb-room", Math.max(60, up ? above : below) + "px");
      const left = alignStart ? rect.left : rect.right - menu.offsetWidth;
      menu.style.left = Math.max(6, Math.min(left, innerWidth - menu.offsetWidth - 6)) + "px";
      menu.style.top = Math.max(6, up ? rect.top - menu.offsetHeight - gap : rect.bottom + gap) + "px";
      menu.dataset.side = up ? "top" : "bottom";
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(menu);
    resize.observe(anchor);
    (menu.querySelector<HTMLInputElement>("input") ??
      menu.querySelector<HTMLButtonElement>("button[aria-checked=true]") ??
      menu.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus({preventScroll:true});
    const dismiss = (e: Event) => {
      if (e.type === "scroll" && !(e.target as Node).contains(anchor)) return;
      if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", close);
    return () => {
      resize?.disconnect();
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", close);
    };
  }, [anchor, close, alignStart, variant]);
  return createPortal(
    <div
      ref={ref}
      className={variant ? "wb wb-pop wb-session-picker wb-" + variant + "-menu" : "wb wb-pop"}
      onKeyDown={(e) => {
        if (isImeKey(e) || (e.target as HTMLInputElement).type === "range" && e.key !== "Escape") return;
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
          anchor.focus();
        }
        if (e.key === "Enter" && (e.target as HTMLInputElement).type === "search") {
          e.preventDefault();
          ref.current?.querySelector<HTMLButtonElement>("[data-model]:enabled")?.click();
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const buttons = Array.from(
            ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
          );
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const search = ref.current?.querySelector<HTMLInputElement>("input[type=search]");
          if (i===0 && search && e.key==="ArrowUp") search.focus();
          else buttons[(Math.max(i,-1) + (e.key === "ArrowDown" ? 1 : i<0 ? 0 : -1) + buttons.length) % buttons.length]?.focus();
        }
      }}
      onClick={(e) => {
        if ((e.target as Element).closest("button:not([data-keep])")) close();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
