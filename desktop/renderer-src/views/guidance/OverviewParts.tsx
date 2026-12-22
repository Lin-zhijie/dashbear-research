import React, { useEffect, useRef, useState } from "react";
import { ChevronRightIcon } from "../../icons.js";
import { formatBytes } from "./model.js";
import "./overview.css";

export function useOverviewDrawer(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (open) {
      const drawer = ref.current?.querySelector(".db-v-drawer");
      if (drawer && !drawer.contains(document.activeElement)) {
        drawer.querySelector<HTMLButtonElement>(".db-v-drawer-head button")?.focus({ preventScroll: true });
      }
    } else {
      trigger.current?.focus({ preventScroll: true });
      trigger.current = null;
    }
  }, [open]);

  return {
    ref,
    onClickCapture(event: React.MouseEvent) {
      const button = (event.target as Element).closest<HTMLButtonElement>(".db-map button");
      if (button) trigger.current = button;
    },
    onKeyDown(event: React.KeyboardEvent) {
      // L1 handles Escape itself to leave wide mode first.
      if (open && event.key === "Escape" && !event.defaultPrevented &&
          !(event.target as Element).closest(".db-l1, input, textarea, select")) close();
    },
  };
}

export type BranchState = "arch" | "read" | "seen" | "idle" | "focus";

export function OverviewHeader({ title, version, active, playbooks, rules, children }: {
  title: string;
  version?: string | undefined;
  active: number;
  playbooks: number;
  rules: number;
  children?: React.ReactNode;
}) {
  return (
    <div className="db-map-header">
      <div className="db-map-title">
        <h2>{title}</h2>
        {version && <span>{/^v/i.test(version) ? version : `v${version}`}</span>}
      </div>
      <div className="db-map-stats">
        <span>已启用 <b>{active}</b> 条</span>
        <span>剧本 <b>{playbooks}</b> 个</span>
        <span>行为红线 <b>{rules}</b> 条</span>
        {children}
      </div>
    </div>
  );
}

export function OverviewStep({ level, title, detail, hint, selected, read, onOpen, actions }: {
  level: 1 | 3 | 4;
  title: string;
  detail: string;
  hint?: string;
  selected?: boolean;
  read?: boolean;
  onOpen: () => void;
  actions?: React.ReactNode;
}) {
  const kind = level === 1 ? "db-v-source-card" : "db-v-guardrail-card";
  return (
    <div className={`db-map-step is-l${level}`}>
      <button
        type="button"
        className={`${kind}${selected ? " is-selected" : ""}${read ? " is-flow-read" : ""}`}
        aria-expanded={selected}
        title={hint}
        onClick={onOpen}
      >
        <span className="db-map-level">L{level}</span>
        <span className="db-map-label">
          <strong>{title}</strong>
          {level === 1 ? <code>{detail}</code> : <small>{detail}</small>}
        </span>
        <ChevronRightIcon size={16} />
      </button>
      {actions}
    </div>
  );
}

// The three endpoints sit at the centers of equal-width columns, including after expansion.
function BranchLines({ reverse, states }: { reverse?: boolean; states?: BranchState[] | undefined }) {
  return (
    <svg
      aria-hidden="true"
      className={`db-map-branches${reverse ? " is-reversed" : ""}`}
      viewBox="0 0 900 38"
      preserveAspectRatio="none"
      fill="none"
    >
      {[150, 450, 750].map((x, i) => (
        <path key={x} className={`db-v-edge is-${states?.[i] ?? "arch"}`} vectorEffect="non-scaling-stroke"
          d={i === 1 ? "M450 0V38" : `M450 6C450 30 ${x} 6 ${x} 38`} />
      ))}
    </svg>
  );
}

export function OverviewMethods({ children, states }: { children: React.ReactNode; states?: BranchState[] }) {
  return (
    <>
      <BranchLines states={states} />
      <section className="db-map-methods">
        <div className="db-map-section">
          <span className="db-map-level">L2</span>
          <strong>指导与方法</strong>
          <small>按研究场景选读</small>
        </div>
        <div className="db-map-columns">{children}</div>
      </section>
      <BranchLines reverse states={states} />
    </>
  );
}

const columnIcons = {
  standards: <path d="m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5" />,
  playbooks: <><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="6" r="2.5" /><path d="M8.5 18h8a3 3 0 0 0 0-6h-9a3 3 0 0 1 0-6h8" /></>,
  personal: <path d="m15 5 4 4m-16 12 5-1L21 7a2.83 2.83 0 0 0-4-4L4 16Z" />,
};

export function OverviewColumn<T>({ kind, title, entries, renderEntry, lead, empty, onAdd, trace }: {
  kind: keyof typeof columnIcons;
  title: string;
  entries: T[];
  renderEntry: (entry: T) => React.ReactNode;
  lead?: React.ReactNode;
  empty?: string;
  onAdd?: () => void;
  trace?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const count = entries.length + (lead ? 1 : 0);
  const visible = trace || expanded ? entries : entries.slice(0, lead ? 2 : 3);
  return (
    <section className="db-map-column">
      <h3>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {columnIcons[kind]}
        </svg>
        {title}
        <small>{count}</small>
      </h3>
      {lead}
      {visible.map(renderEntry)}
      {!trace && count > 3 && (
        <button type="button" className="db-map-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "收起" : `查看其余 ${count - 3} 条`}
          <ChevronRightIcon />
        </button>
      )}
      {!count && (
        <div className="db-map-empty">
          {empty}
          {onAdd && <button type="button" className="db-btn" onClick={onAdd}>＋ 添加经验</button>}
        </div>
      )}
    </section>
  );
}

export function OverviewEntry({ title, summary, content, source, selected, onOpen }: {
  title: string;
  summary?: string | undefined;
  content?: string | undefined;
  source: string;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <button type="button" className={`db-map-entry${selected ? " is-selected" : ""}`}
      aria-expanded={selected}
      title={[title, source, summary].filter(Boolean).join("\n")} onClick={onOpen}>
      <span>
        {title}
        {summary && <span className="db-map-summary">{summary}</span>}
      </span>
      {content && <small>{formatBytes(content)}</small>}
    </button>
  );
}
