import { isImeKey } from "../ime.js";
import React, { useEffect, useId, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "../icons.js";

type Columns = 1 | 2;
const storageKey = "dashbear.researchToolsColumns";

function savedColumns(): Columns {
  try {
    return localStorage.getItem(storageKey) === "1" ? 1 : 2;
  } catch {
    return 2;
  }
}

export function ResearchToolsNav({ children, shortcutsEnabled }: {
  children: React.ReactNode;
  shortcutsEnabled: boolean;
}) {
  const gridId = useId();
  const [columns, setColumns] = useState<Columns>(savedColumns);
  const [expanded, setExpanded] = useState(true);

  function selectColumns(next: Columns) {
    setColumns(next);
    setExpanded(true);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      // 本机存储不可用时，当前窗口仍能切换。
    }
  }

  useEffect(() => {
    if (!shortcutsEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F8" || event.defaultPrevented || event.repeat || isImeKey(event) ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof Element && event.target.closest('[role="dialog"], .xterm')) return;
      event.preventDefault();
      selectColumns(columns === 1 ? 2 : 1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [columns, shortcutsEnabled]);

  return (
    <div className="db-nav-section">
      <div className="db-nav-group-head">
        <button type="button" className="db-tools-fold" aria-expanded={expanded}
          aria-controls={gridId} onClick={() => setExpanded(open => !open)}>
          研究工具 {expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
        </button>
        <div className="db-seg db-tools-layout" role="group" aria-label="研究工具布局" aria-keyshortcuts="F8">
          {([1, 2] as const).map(count => (
            <button
              key={count}
              type="button"
              className={columns === count ? "is-active" : ""}
              aria-pressed={columns === count}
              aria-controls={gridId}
              title={count === 1 ? "单栏显示研究工具（F8 切换）" : "双栏显示研究工具（F8 切换）"}
              onClick={() => selectColumns(count)}
            >
              {count === 1 ? "单栏" : "双栏"}
            </button>
          ))}
        </div>
      </div>
      <div className="db-tools-grid" id={gridId} data-columns={columns} hidden={!expanded}>
        {children}
      </div>
    </div>
  );
}
