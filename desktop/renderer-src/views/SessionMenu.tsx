import React, { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function SessionMenu({
  anchor,
  close,
  children,
  alignStart = false,
}: {
  anchor: HTMLButtonElement;
  close: () => void;
  children: React.ReactNode;
  alignStart?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const rect = anchor.getBoundingClientRect();
    menu.style.left =
      Math.max(6, Math.min(alignStart ? rect.left : rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top =
      Math.max(
        6,
        rect.bottom + menu.offsetHeight + 8 > window.innerHeight
          ? rect.top - menu.offsetHeight - 4
          : rect.bottom + 4,
      ) + "px";
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const dismiss = (e: Event) => {
      if (e.type === "scroll" && !(e.target as Node).contains(anchor)) return;
      if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", close);
    };
  }, [anchor, close, alignStart]);
  return createPortal(
    <div
      ref={ref}
      className="wb wb-pop"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
          anchor.focus();
        }
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const buttons = Array.from(
            ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
          );
          const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
          buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }
      }}
      onClick={(e) => {
        if ((e.target as Element).closest("button")) close();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
