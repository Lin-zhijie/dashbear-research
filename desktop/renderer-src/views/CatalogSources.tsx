import { isImeKey } from "../ime.js";
import { useEffect, useRef, useState } from "react";
import { BlocksIcon, ChevronDownIcon, PlugIcon, SearchIcon } from "../icons.js";
import { visibleSources, type CatalogSource } from "../tool-catalog.js";

export function CatalogSources({ all, active, recent, onSelect, filtering }: {
  all: CatalogSource[];
  active: CatalogSource;
  recent?: string;
  filtering: boolean;
  onSelect: (source: CatalogSource) => void;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const visible = visibleSources(all, active, recent);
  const options = all.filter(s => s.id !== "dashbear"
    && (s.label + " " + s.id).toLowerCase().includes(term.trim().toLowerCase()));
  if (filtering) options.sort((a, b) => Number(!!b.matches.length) - Number(!!a.matches.length));
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  const select = (source: CatalogSource) => {
    if (open) trigger.current?.focus();
    setOpen(false);
    onSelect(source);
  };
  const button = (s: CatalogSource, expanded = false) =>
    <button key={s.id} data-source={s.id} aria-pressed={s === active} title={s.label + " · " + s.id}
      onClick={() => select(s)}>
      {s.id === "dashbear" ? <BlocksIcon size={15} /> : <PlugIcon size={15} />}
      <span>{s.label}{expanded && <small>{s.id}</small>}</span>
      <b>{filtering ? s.matches.length + "/" : ""}{s.count}</b>
    </button>;

  return <div className="tc-sources" role="group" aria-label="选择来源">
    {visible.map(s => button(s))}
    {visible.length < all.length && <div className="tc-more" ref={menu} onKeyDown={event => {
      if (!isImeKey(event) && event.key === "Escape" && open) {
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button ref={trigger} aria-expanded={open} onClick={() => { setOpen(!open); setTerm(""); }}>
        更多插件 <ChevronDownIcon />
      </button>
      {open && <div className="tc-popover">
        <label className="tc-search"><SearchIcon /><input type="search" autoFocus aria-label="查找插件"
          placeholder="输入插件名称或 ID" value={term} onChange={e => setTerm(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !isImeKey(e) && options[0]) select(options[0]);
            if (e.key === "ArrowDown") menu.current?.querySelector<HTMLButtonElement>("[data-source]")?.focus();
          }} /></label>
        <div>{options.map(s => button(s, true))}{!options.length && <p>没有匹配的插件</p>}</div>
      </div>}
    </div>}
  </div>;
}
