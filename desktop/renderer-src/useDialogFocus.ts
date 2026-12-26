import { useLayoutEffect, useRef } from "react";
import { isImeKey } from "./ime.js";

/** Keep keyboard navigation in a mounted dialog without intercepting a nested modal. */
export function useDialogFocus(open: boolean, dismiss: () => void) {
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(dismiss);
  close.current = dismiss;
  useLayoutEffect(() => {
    const dialog = root.current;
    if (!open || !dialog) return;
    const previous = document.activeElement;
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    function keydown(event: KeyboardEvent) {
      if (!dialog || event.defaultPrevented || isImeKey(event) || document.querySelector("dialog:modal")) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        close.current();
      }
      if (event.key !== "Tab") return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>(
        "button, input, select, textarea, summary, a[href], [tabindex], [contenteditable=true]",
      )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
      const first = items[0], last = items.at(-1);
      if (!first || !last) return;
      if (!dialog.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);
  return root;
}
