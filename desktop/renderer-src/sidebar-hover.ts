import { isImeKey } from "./ime.js";

// Listen to the DOM boundary. The conversation is a React portal whose events
// bubble through the sidebar even when the pointer is over the main canvas.
export function watchSidebarHover(sidebar: HTMLElement, show: (open: boolean) => void) {
  const host = sidebar.ownerDocument.defaultView!;
  let timer: number | undefined;
  let open = false;
  let inside = false;

  const cancel = () => host.clearTimeout(timer);
  const dismiss = () => {
    cancel();
    if (!open) return;
    open = false;
    show(false);
  };
  const enter = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    inside = true;
    cancel();
    if (open || event.buttons) return;
    timer = host.setTimeout(() => {
      open = true;
      show(true);
    }, 250);
  };
  const leave = () => {
    inside = false;
    cancel();
    if (!open) return;
    timer = host.setTimeout(() => {
      // Allow typing and the session row's portalled actions to finish.
      if (!sidebar.querySelector('input:focus, .bc-more[aria-expanded="true"]')) dismiss();
    }, 200);
  };
  const blur = () => {
    if (open && !inside) leave();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented && !isImeKey(event)) dismiss();
  };
  const press = () => { if (!open) cancel(); };
  const controller = new AbortController();
  const { signal } = controller;
  sidebar.addEventListener("pointerenter", enter, { signal });
  sidebar.addEventListener("pointerleave", leave, { signal });
  sidebar.addEventListener("pointerdown", press, { signal });
  sidebar.addEventListener("pointercancel", dismiss, { signal });
  host.addEventListener("focusout", blur, { signal });
  host.addEventListener("blur", dismiss, { signal });
  host.addEventListener("keydown", escape, { signal });
  return () => {
    controller.abort();
    dismiss();
  };
}
