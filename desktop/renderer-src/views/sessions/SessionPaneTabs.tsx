import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, CloseIcon, FileTextIcon, FolderIcon,
  GitBranchIcon, ListChecksIcon, OverviewIcon, PlusIcon, ReportIcon, SearchIcon, TerminalIcon,
} from "../../icons.js";
import type { RightSplitDockController } from "../RightSplitDock.js";
import { builtInTabs, type ArtifactTabItem, type PaneTab } from "./session-pane-bus.js";
import { pageLabels } from "./TopicPane.js";
import { isImeKey } from "../../ime.js";
import { searchAddress, webAddress, type WebTab } from "../browser/navigation.js";

export const WebIcon: typeof FileTextIcon = ({ size = 15, className }) => (
  <svg aria-hidden="true" width={size} height={size} className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65">
    <circle cx="12" cy="12" r="9.5" /><ellipse cx="12" cy="12" rx="4" ry="9.5"/><path d="M3 12h18"/>
  </svg>
);

const tools = {
  board: { label: pageLabels.overview, Icon: OverviewIcon, aliases: "overview board 课题 看板" },
  tasks: { label: pageLabels.tasks, Icon: ListChecksIcon, aliases: "run tasks 任务 补丁" },
  reports: { label: pageLabels.reports, Icon: ReportIcon, aliases: "reports 阅读" },
  files: { label: pageLabels.files, Icon: FolderIcon, aliases: "files 文档 目录" },
  git: { label: pageLabels.git, Icon: GitBranchIcon, aliases: "提交 历史 版本" },
  terminal: { label: "终端", Icon: TerminalIcon, aliases: "shell terminal 命令行" },
};

type TabId = PaneTab | "new";

export function paneTabInfo(id: TabId, artifacts: ArtifactTabItem[], pages: WebTab[] = []): {
  label: string; Icon: typeof FileTextIcon; title?: string;
} {
  if (id === "new") return { label: "新标签页", Icon: PlusIcon };
  if (id.startsWith("web:")) {
    const page = pages.find(p => p.id === id);
    return { label: page?.title || "网页", Icon: WebIcon, title: page?.url || page?.title };
  }
  if (id in tools) return tools[id as keyof typeof tools];
  const item = artifacts.find(a => `artifact:${a.id}` === id);
  const label = item?.preview.title || "产物预览";
  return { label, Icon: FileTextIcon, title: item ? `${item.pluginName} · ${label}` : label };
}

interface PaneActions {
  ids: PaneTab[];
  onChoose: (id: PaneTab) => void;
  onCancel: () => void;
}

interface TabsProps extends PaneActions {
  top: PaneTab | null;
  bottom: PaneTab | null;
  picking: boolean;
  artifacts: ArtifactTabItem[];
  pages: WebTab[];
  onNew: () => void;
  onClose: (id: PaneTab) => void;
  onMove: (id: PaneTab, index: number) => void;
  split: RightSplitDockController<PaneTab>;
}

function reveal(tab?: HTMLElement | null) {
  tab?.parentElement?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

export function SessionPaneTabs({
  ids, top, bottom, picking, artifacts, pages,
  onChoose, onNew, onCancel, onClose, onMove, split,
}: TabsProps) {
  const tabs = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const wasPicking = useRef(picking);
  const [over, setOver] = useState<PaneTab | null>(null);
  const selected = picking ? "new" : top;
  const visible: TabId[] = picking ? [...ids, "new"] : ids;

  useLayoutEffect(() => {
    const active = tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (restoreFocus.current || (wasPicking.current && !picking && document.activeElement === document.body)) {
      active?.focus({ preventScroll: true });
    }
    restoreFocus.current = false;
    wasPicking.current = picking;
    reveal(active);
  }, [selected, ids, picking]);

  useEffect(() => {
    const list = tabs.current!;
    const observer = new ResizeObserver(() => {
      reveal(list.querySelector(".srp-tab:focus") ?? list.querySelector('[aria-selected="true"]'));
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  function close(id: TabId) {
    restoreFocus.current = true;
    if (id === "new") onCancel();
    else onClose(id);
  }

  function navigate(e: React.KeyboardEvent, id: TabId, index: number) {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    const n = visible.length;
    const next = { ArrowLeft: (index + n - 1) % n, ArrowRight: (index + 1) % n, Home: 0, End: n - 1 }[e.key];
    if (next === undefined && e.key !== "Delete") return;
    e.preventDefault();
    if (next === undefined) close(id);
    else tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  return <>
    <div className="srp-tabs" ref={tabs} role="tablist" aria-label="工作区标签"
      onWheel={e => {
        if (!e.ctrlKey && !e.shiftKey && !e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
      }}>
      {visible.map((id, index) => {
        const { label, Icon, title } = paneTabInfo(id, artifacts, pages);
        const active = id === selected;
        const docked = id === bottom;
        const reorder = split.dragging?.origin === "top" && id !== "new";
        return (
          <div key={id} role="presentation"
            className={`srp-tab-unit${over === id ? " is-drag-over" : ""}`}
            onDragOver={e => {
              if (!reorder) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              setOver(id);
            }}
            onDragLeave={e => {
              if (over === id && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null);
            }}
            onDrop={e => {
              if (!reorder || !split.dragging) return;
              e.preventDefault();
              const from = split.dragging.tabId;
              setOver(null);
              split.endTabDrag();
              if (from !== id) onMove(from, index);
            }}>
            <button type="button" role="tab" id={`srp-label-${id}`} data-testid={`srp-tab-${id}`}
              className={`srp-tab${active ? " is-active" : ""}${docked ? " is-bottom-docked" : ""}`}
              title={title ?? label} tabIndex={active ? 0 : -1} aria-selected={active}
              aria-controls={active || (docked && !picking) ? `srp-panel-${id}` : undefined}
              draggable={id !== "new" && split.canSplit}
              onDragStart={e => { if (id !== "new") split.startTabDrag(id, e, "top"); }}
              onDragEnd={() => { setOver(null); split.endTabDrag(); }}
              onFocus={e => reveal(e.currentTarget)} onKeyDown={e => navigate(e, id, index)}
              onClick={() => {
                if (id === "new") tabs.current?.closest(".srp")?.querySelector<HTMLInputElement>(".srp-search")?.focus();
                else onChoose(id);
              }}>
              <Icon /><span className="srp-tab-label">{label}</span>
              {docked && <span className="db-tab-bottom-badge">下</span>}
            </button>
            <button type="button" className="srp-tab-x" tabIndex={-1} aria-label={`关闭${label}`}
              title={`关闭${label}`} onClick={() => close(id)}><CloseIcon /></button>
          </div>
        );
      })}
    </div>
    {!picking && <button type="button" className="db-split-toggle-btn" data-testid="srp-new-tab"
      aria-label="新建标签页" title="新建标签页" onClick={onNew}><PlusIcon size={18} /></button>}
    <span className="srp-tab-spacer" />
    {ids.length >= 2 && <TabManager ids={ids} top={picking ? null : top} artifacts={artifacts} pages={pages}
      onClose={close} onMove={onMove} onChoose={id => {
        tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[ids.indexOf(id)]?.focus();
        onChoose(id);
      }} />}
  </>;
}

function TabManager({ ids, top, artifacts, pages, onClose, onMove, onChoose }:
  Pick<TabsProps, "ids" | "top" | "artifacts" | "pages" | "onClose" | "onMove" | "onChoose">) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const moved = useRef<PaneTab | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const i = moved.current ? ids.indexOf(moved.current) : 0;
    menu.current?.querySelectorAll<HTMLButtonElement>(".srp-tab-go")[i]?.focus();
    moved.current = null;
  }, [open, ids]);

  useEffect(() => {
    if (!open) return;
    function dismiss(event: Event) {
      const el = event.target as Node;
      if (!menu.current?.contains(el) && !trigger.current?.contains(el)) setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  return <>
    <button type="button" ref={trigger} className="db-split-toggle-btn" data-testid="srp-manage-tabs"
      aria-label="管理标签页" title="管理标签页" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => setOpen(!open)}><ChevronDownIcon size={16} /></button>
    {open && <div id={menuId} className="srp-tab-menu" ref={menu} role="group" aria-label="已打开的标签页"
      onKeyDown={e => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}>
      <div className="srp-tab-caption">已打开的标签页</div>
      {ids.map((id, i) => {
        const { label, Icon, title } = paneTabInfo(id, artifacts, pages);
        return <div className="srp-tab-row" key={id}>
          <button type="button" className="srp-tab-go" title={title ?? label} aria-current={id === top}
            onClick={() => { setOpen(false); onChoose(id); }}>
            <Icon /><span className="srp-tab-label">{label}</span>
          </button>
          {[-1, 1].map(delta => {
            const name = `${delta < 0 ? "左移" : "右移"}${label}`;
            return <button type="button" key={delta} title={name} aria-label={name} disabled={!ids[i + delta]}
              onClick={() => { moved.current = id; onMove(id, i + delta); }}>
              {delta < 0 ? <ArrowLeftIcon /> : <ArrowRightIcon />}
            </button>;
          })}
          <button type="button" title={`关闭${label}`} aria-label={`关闭${label}`}
            onClick={() => { setOpen(false); onClose(id); }}><CloseIcon /></button>
        </div>;
      })}
    </div>}
  </>;
}

interface LauncherProps extends PaneActions {
  hasDirtyFiles: boolean;
  files: string[];
  onFile: (path: string) => void;
  onWeb: (url: string) => void;
}

export function SessionPaneLauncher({ ids, hasDirtyFiles, files, onChoose, onFile, onWeb, onCancel }: LauncherProps) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const found = builtInTabs.filter(id => {
    const { label, aliases } = tools[id];
    return `${label} ${aliases}`.toLowerCase().includes(q);
  });
  const paths = q ? files.filter(path => path.toLowerCase().includes(q)) : [];
  const address = webAddress(query);
  const searchUrl = !address && searchAddress(query);
  return (
    <div className="srp-launcher" data-testid="srp-launcher" id="srp-panel-new" role="tabpanel"
      aria-labelledby="srp-label-new" onKeyDown={e => {
        if (isImeKey(e) || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        if (!query) onCancel();
        else { setQuery(""); search.current?.focus(); }
      }}>
      <div className="srp-launch-content">
        <label className="srp-search-box">
          <SearchIcon size={18} />
          <input ref={search} type="search" className="srp-search" autoFocus autoComplete="off"
            aria-label="搜索工具、已打开的文件或输入 URL" placeholder="搜索工具、已打开的文件或输入 URL"
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (isImeKey(e) || e.key !== "Enter") return;
              e.preventDefault();
              if (address && !paths.length) onWeb(address);
              else if (found.length) onChoose(found[0]);
              else if (paths.length) onFile(paths[0]);
            }} />
        </label>
        <div className="srp-launch-results">
          {found.length > 0 && <>
            <div className="srp-tab-caption">打开</div>
            <div className="srp-launch-grid">
              {found.map(id => {
                const { label, Icon } = tools[id];
                const status = id === "files" && hasDirtyFiles ? "有草稿" : ids.includes(id) ? "已打开" : "";
                return <button type="button" key={id} data-testid={`srp-open-${id}`} onClick={() => onChoose(id)}>
                  <span><Icon size={20} />{status && <small>{status}</small>}</span>
                  {label}
                </button>;
              })}
            </div>
          </>}
          {paths.length > 0 && <>
            <div className="srp-tab-caption">已打开的文件</div>
            {paths.map(path => (
              <button type="button" key={path} className="srp-launch-file" title={path} onClick={() => onFile(path)}>
                <FileTextIcon /><span>{path}</span>
              </button>
            ))}
          </>}
          {address && <button type="button" className="srp-launch-file" data-testid="srp-open-url" onClick={() => onWeb(address)}>
            <WebIcon /><span>打开 {address}</span>
          </button>}
          {searchUrl && <button type="button" className="srp-launch-file" onClick={() => onWeb(searchUrl)}>
            <SearchIcon /><span>用必应搜索「{query.trim()}」</span>
          </button>}
          {q && !address && !found.length && !paths.length &&
            <p className="srp-tab-caption" role="status">没有本地匹配项。可以输入 HTTP 或 HTTPS 网址。</p>}
        </div>
      </div>
    </div>
  );
}
