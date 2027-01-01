import React, { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isImeKey } from "../ime.js";
import "./setting-row.css";

type SectionProps = React.HTMLAttributes<HTMLElement> & { "data-setting-anchor"?: string };

export function SettingGroup({ title, actions, className = "", children, ...attrs }: Omit<SectionProps, "title"> & {
  title?: ReactNode;
  actions?: ReactNode;
}) {
  return <section {...attrs} className={("db-setting-group " + className).trim()}>
    {(title || actions) && <header className="db-setting-heading">
      {title && <h2>{title}</h2>}{actions}
    </header>}
    {children}
  </section>;
}

export function SettingRow({ label, description, help, children, className = "", ...attrs }: SectionProps & {
  label: string;
  description?: ReactNode;
  help?: ReactNode;
}) {
  const id = useId();
  return <div role="group" aria-labelledby={id} aria-describedby={description ? id + "-description" : undefined}
    {...attrs} className={("db-setting-row " + className).trim()}>
    <div className="db-setting-info">
      <div className="db-setting-label">
        <span id={id}>{label}</span>
        {help && <SettingHelp label={label}>{help}</SettingHelp>}
      </div>
      {description && <div className="db-setting-description" id={id + "-description"}>{description}</div>}
    </div>
    {children != null && <div className="db-setting-controls">{children}</div>}
  </div>;
}

// 使用浏览器顶层浮窗，避免长列表或滚动容器截断说明。仅展开时监听外部事件。
export function SettingHelp({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const timeout = useRef<number | undefined>(undefined);
  const cancel = () => window.clearTimeout(timeout.current);
  const show = () => { cancel(); setOpen(true); };
  const leave = () => {
    cancel();
    if (open && !trigger.current?.matches(":focus-visible")) timeout.current = window.setTimeout(() => setOpen(false), 140);
  };

  useLayoutEffect(() => {
    const button = trigger.current;
    const tip = bubble.current;
    if (!open || !button || !tip) return;
    const owners = [button, tip];
    tip.showPopover();
    const rect = button.getBoundingClientRect();
    const left = Math.min(rect.left - 12, window.innerWidth - tip.offsetWidth - 12);
    const below = rect.bottom + 6;
    const top = below + tip.offsetHeight < window.innerHeight - 12 ? below : rect.top - tip.offsetHeight - 6;
    tip.style.left = Math.max(12, left) + "px";
    tip.style.top = Math.max(12, top) + "px";

    function close() { setOpen(false); }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || isImeKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    function outside(e: Event) {
      const path = e.composedPath();
      if (!owners.some(element => path.includes(element))) close();
    }
    document.addEventListener("beforetoggle", outside, true);
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    return () => {
      cancel();
      if (tip.matches(":popover-open")) tip.hidePopover();
      document.removeEventListener("beforetoggle", outside, true);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return <>
    <button ref={trigger} type="button" className="db-setting-help" aria-label={label + "的详细说明"}
      aria-describedby={id} aria-expanded={open}
      onPointerEnter={e => { if (e.pointerType !== "touch") show(); }}
      onPointerLeave={leave} onFocus={e => { if (e.target.matches(":focus-visible")) show(); }}
      onBlur={() => setOpen(false)}
      onClick={e => { if (e.currentTarget.matches(":hover") && e.detail) show(); else setOpen(!open); }}>
      <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.25"
        strokeLinecap="round" aria-hidden="true">
        <circle cx="8" cy="8" r="6.4" />
        <path d="M6.15 6.1a1.9 1.9 0 1 1 2.75 1.68C8.22 8.16 8 8.4 8 9.15M8 11.3h.01" />
      </svg>
    </button>
    <div id={id} ref={bubble} role="tooltip" popover="manual" className="db-setting-tooltip"
      onPointerEnter={cancel} onPointerLeave={leave}>{children}</div>
  </>;
}
