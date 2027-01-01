import React, { useLayoutEffect, useRef, useState } from "react";
import { ChevronDownIcon } from "../../icons.js";
import { isImeKey } from "../../ime.js";
import "./floating-session.css";

type Mode = "input" | "history" | "mini";
export const RevealHistoryContext = React.createContext<(() => void) | null>(null);
type Props = {
  floating: boolean;
  focusRequest: number;
  title: string;
  status?: string | undefined;
  children: React.ReactNode;
};

// The page may be a React portal or a guest frame. Only interactions in the
// physical reading pane dismiss history. Chat popovers and dialogs can live outside it.
function useReadingInteraction(root: React.RefObject<HTMLDivElement | null>, expanded: boolean, close: () => void) {
  useLayoutEffect(() => {
    const chat = root.current;
    const pane = chat?.parentElement?.querySelector<HTMLElement>(":scope > .srp");
    if (!expanded || !chat || !pane) return;
    let timer: number | undefined;
    let frame = 0;
    const cancel = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };
    const hover = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.buttons) return;
      cancel();
      timer = window.setTimeout(() => {
        timer = undefined;
        const selection = document.getSelection();
        if (document.querySelector("dialog:modal") ||
            chat.querySelector('.bc-voice, .bc-popup, [aria-expanded="true"]:not(.bc-float-action), :focus-visible:not(textarea)') ||
            (selection && !selection.isCollapsed && chat.contains(selection.anchorNode))) return;
        close();
      }, 380);
    };
    const enterGuest = () => {
      cancel();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (pane.contains(document.activeElement)) close();
      });
    };
    const events = ["pointerdown", "wheel", "focusin"];
    for (const name of events) pane.addEventListener(name, close, { capture: true, passive: true });
    pane.addEventListener("pointerenter", hover);
    pane.addEventListener("pointerleave", cancel);
    pane.addEventListener("pointercancel", cancel);
    chat.addEventListener("keydown", cancel, true);
    window.addEventListener("blur", enterGuest);
    return () => {
      for (const name of events) pane.removeEventListener(name, close, true);
      pane.removeEventListener("pointerenter", hover);
      pane.removeEventListener("pointerleave", cancel);
      pane.removeEventListener("pointercancel", cancel);
      chat.removeEventListener("keydown", cancel, true);
      window.removeEventListener("blur", enterGuest);
      cancelAnimationFrame(frame);
      cancel();
    };
  }, [expanded, root, close]);
}

export function SessionSurface({ floating, focusRequest, title, status, children }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const mini = useRef<HTMLButtonElement>(null);
  const controls = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"input" | "mini" | null>(null);
  const [mode, setMode] = useState<Mode>("input");
  const [request, setRequest] = useState(focusRequest);
  // Composer consumes the annotation focus request in a child layout effect.
  // Reveal it in this render, including when it was minimized.
  if (request !== focusRequest) {
    setRequest(focusRequest);
    if (floating) setMode("history");
  }
  if (!floating && mode !== "input") setMode("input");

  const history = floating && mode === "history";
  const minimized = floating && mode === "mini";
  const reveal = React.useCallback(() => setMode("history"), []);
  const collapse = React.useCallback(() => setMode("input"), []);
  useReadingInteraction(root, history, collapse);

  // Maximizing the reading pane during a recording should keep the conversation in view.
  useLayoutEffect(() => {
    if (floating && root.current?.querySelector(".bc-voice")) reveal();
  }, [floating, reveal]);

  useLayoutEffect(() => {
    const focus = focusAfter.current;
    focusAfter.current = null;
    if (!floating) return;
    if (focus === "mini") mini.current?.focus({ preventScroll: true });
    if (focus === "input") {
      const input = root.current?.querySelector<HTMLTextAreaElement>(".bc-box > textarea");
      (input ?? controls.current)?.focus({ preventScroll: true });
    }
  }, [floating, mode]);

  useLayoutEffect(() => {
    if (!floating || history || status !== "needs_you") return;
    const pending = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "KeyJ" &&
          !isImeKey(e) && !e.defaultPrevented && !document.querySelector("dialog:modal")) setMode("history");
    };
    window.addEventListener("keydown", pending, true);
    return () => window.removeEventListener("keydown", pending, true);
  }, [floating, history, status]);

  const open = () => {
    focusAfter.current = "input";
    reveal();
  };
  const revealInput = (e: React.SyntheticEvent) => {
    if (floating && !history && e.target instanceof Element && e.target.matches(".bc-box > textarea")) reveal();
  };
  const toggleLabel = history ? "收起前文" : "展开前文";
  return <>
    <div ref={root} className="bc-main" data-floating-chat={floating ? mode : undefined}
      onFocusCapture={revealInput}
      onPointerDownCapture={revealInput}
      onKeyDown={(e) => {
        if (!floating || e.defaultPrevented || isImeKey(e) || !(e.target instanceof Element)) return;
        if (!history && e.ctrlKey && e.key === "f") setMode("history");
        if (!history || e.key !== "Escape" || !e.target.matches(".bc-box > textarea, .bc-float-action") ||
            root.current?.querySelector(".bc-popup") || document.querySelector("dialog:modal")) return;
        e.preventDefault();
        e.stopPropagation();
        collapse();
      }}>
      <RevealHistoryContext.Provider value={floating && mode === "input" ? reveal : null}>
        {children}
      </RevealHistoryContext.Provider>
      {floating && !minimized && <div className="bc-float-controls">
        <button type="button" className="bc-float-action" ref={controls} data-testid="floating-history"
          aria-expanded={history} aria-label={toggleLabel} title={toggleLabel} onClick={history ? collapse : open}>
          <ChevronDownIcon size={16} />
        </button>
        <button type="button" className="bc-float-action" data-testid="floating-minimize"
          aria-label="最小化会话" title="最小化会话" onClick={() => { focusAfter.current = "mini"; setMode("mini"); }}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
        </button>
      </div>}
    </div>
    {minimized && <button type="button" className="bc-float-restore" ref={mini} data-testid="floating-restore"
      title={"恢复会话 · " + title} aria-label={"恢复会话 · " + title} onClick={open}>
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
        <path d="M7 4h10a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4h-6l-5 3v-3.1A4 4 0 0 1 3 15V8a4 4 0 0 1 4-4Z" />
        <path d="M8 10h8m-8 4h5"/>
      </svg>
      {status && status !== "idle" && <span className="bc-dot" data-state={status} />}
    </button>}
  </>;
}

