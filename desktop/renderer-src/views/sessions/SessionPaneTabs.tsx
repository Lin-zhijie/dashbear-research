import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon, ArrowRightIcon, ChevronDownIcon, CloseIcon, FileTextIcon, FolderIcon,
  GitBranchIcon, ListChecksIcon, ModuleIcon, OverviewIcon, PlusIcon, ReportIcon, SearchIcon, TerminalIcon,
} from "../../icons.js";
import type { RightSplitDockController } from "../RightSplitDock.js";
import type { ArtifactWorkspaceItem, PluginDescriptor } from "../../types.js";
import { openArtifact, useArtifactSearch } from "./artifact-search.js";
import { builtInTabs, isPluginTab, type ArtifactTabItem, type PaneTab } from "./session-pane-bus.js";
import { pageLabels } from "./TopicPane.js";
import { matchesPluginName, pluginLabel } from "../../plugin-labels.js";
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

export function paneTabInfo(id: TabId, artifacts: ArtifactTabItem[], pages: WebTab[] = [], plugins: PluginDescriptor[] = []): {
  label: string; Icon: typeof FileTextIcon; title?: string | undefined;
} {
  if (id === "new") return { label: "新标签页", Icon: PlusIcon };
  if (id === "interactive") return { label: "交互预览", Icon: WebIcon };
  if (id.startsWith("web:")) {
    const page = pages.find(p => p.id === id);
    return { label: page?.title || "网页", Icon: WebIcon, title: page?.url || page?.title };
  }
  if (isPluginTab(id)) {
    const pluginId = id.slice(id.indexOf(":") + 1);
    const meta = plugins.find(p => p.manifest.id === pluginId)?.manifest;
    const name = meta?.displayName || pluginId;
    return { label: name, Icon: ({size = 15}) => <ModuleIcon name={meta?.uiIcon ?? ""} size={size} />, title: name };
  }
  if (id in tools) return tools[id as keyof typeof tools];
  const item = artifacts.find(a => `artifact:${a.id}` === id);
  const label = item?.preview.title || "产物预览";
  return { label, Icon: FileTextIcon, title: item ? `${pluginLabel(item.pluginId, item.pluginName)} · ${label}` : label };
}

interface PaneActions {
  plugins: PluginDescriptor[];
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
  ids, top, bottom, picking, artifacts, pages, plugins,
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
        const { label, Icon, title } = paneTabInfo(id, artifacts, pages, plugins);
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
    {ids.length >= 2 && <TabManager plugins={plugins} ids={ids} top={picking ? null : top} artifacts={artifacts} pages={pages}
      onClose={close} onMove={onMove} onChoose={id => {
        tabs.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[ids.indexOf(id)]?.focus();
        onChoose(id);
      }} />}
  </>;
}

function TabManager({ ids, top, artifacts, pages, plugins, onClose, onMove, onChoose }:
  Pick<TabsProps, "plugins" | "ids" | "top" | "artifacts" | "pages" | "onClose" | "onMove" | "onChoose">) {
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
        const { label, Icon, title } = paneTabInfo(id, artifacts, pages, plugins);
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

export function launcherAddress(query: string) {
  // A local filename such as "main.pdf" is also a syntactically valid host.
  // Keep named documents in the local search unless a scheme is explicit.
  const localName = /^[^/:]+\.(?:pdf|md|tex|bib|docx?|xlsx?|pptx?|drawio|svg|png|jpe?g|csv|txt|json)$/i.test(query.trim());
  return localName ? "" : webAddress(query);
}

interface LauncherProps extends PaneActions {
  topicId: string;
  artifacts: ArtifactTabItem[];
  onNotify: (message: string, error?: boolean) => void;
  hasDirtyFiles: boolean;
  files: string[];
  onFile: (path: string) => void;
  onWeb: (url: string) => void;
}

function ToolBadge({ error }: { error?: string }) {
  const label = error ? "不可用" : "已打开";
  return (
    <small className={error ? "srp-tool-badge is-error" : "srp-tool-badge"}
      role="img" aria-label={label} title={error || label}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path d={error ? "M8 4.5v4M8 11.4v.1" : "m4.6 8.1 2.25 2.3 4.65-4.8"}
          fill="none" stroke="var(--bg)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </small>
  );
}

export function SessionPaneLauncher({
  topicId, plugins, artifacts, ids, hasDirtyFiles, files, onChoose, onFile, onWeb, onCancel, onNotify,
}: LauncherProps) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const found = builtInTabs.filter(id => {
    const { label, aliases } = tools[id];
    return `${label} ${aliases}`.toLowerCase().includes(q);
  });
  const paths = q ? files.filter(path => path.toLowerCase().includes(q)) : [];
  const address = launcherAddress(query);
  const searchUrl = !address && searchAddress(query);
  const research = plugins.filter(({ enabled, manifest }) =>
    enabled && matchesPluginName(manifest, q));
  const recent = [...artifacts].reverse().filter(item =>
    `${item.preview.title} ${item.pluginName} ${item.key ?? ""}`.toLowerCase().includes(q)).slice(0, q ? 8 : 3);
  const results = useArtifactSearch(topicId, address ? "" : query.trim(), plugins);
  const matches = results.items.filter(item => !recent.some(open => open.id === item.id));
  const preview = (item: ArtifactWorkspaceItem) => openArtifact(topicId, item, plugins, onNotify);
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
            aria-label="搜索产物、工具、已开文件或输入网址" placeholder="搜索产物、工具、已开文件或输入网址"
            value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              if (isImeKey(e) || e.key !== "Enter") return;
              e.preventDefault();
              if (address && !paths.length) onWeb(address);
              else if (q && recent[0]) onChoose(`artifact:${recent[0].id}`);
              else if (q && matches[0]) preview(matches[0]);
              else if (q && research[0]) onChoose(`plugin:${research[0].manifest.id}`);
              else if (found[0]) onChoose(found[0]);
              else if (paths[0]) onFile(paths[0]);
            }} />
        </label>
        <div className="srp-launch-results">
          {(recent.length > 0 || matches.length > 0) && <>
            <div className="srp-tab-caption">{q ? "课题产物" : "最近打开"}</div>
            {recent.map(item => <button key={item.id} className="srp-launch-file" type="button"
              onClick={() => onChoose(`artifact:${item.id}`)}>
              <FileTextIcon /><span className="srp-tab-label">{item.preview.title}</span>
              <small>{item.pluginName && pluginLabel(item.pluginId, item.pluginName)}</small>
            </button>)}
            {matches.map(item => <button key={item.id} type="button" className="srp-launch-file"
              title={item.relativeDir || item.key} onClick={() => preview(item)}>
              <FileTextIcon /><span className="srp-tab-label">{item.title}</span>
              <small>{item.pluginName && pluginLabel(item.pluginId, item.pluginName)}</small>
            </button>)}
          </>}
          {results.pending && <p className="srp-search-note" role="status">正在查找课题产物…</p>}
          {results.failed.length > 0 && <p className="srp-search-note" role="status">
            暂时无法查询{results.failed.join("、")}
          </p>}
          {research.length > 0 && <section aria-label="研究工具">
            <div className="srp-tab-caption">研究工具</div>
            <div className="srp-research-grid">
              {research.map(({manifest, loadError}) => {
                const id = `plugin:${manifest.id}` as const;
                return <button type="button" key={id} data-testid={`srp-open-${id}`}
                  title={loadError || manifest.description} onClick={() => onChoose(id)}>
                  <span className="srp-research-icon"><ModuleIcon name={manifest.uiIcon} size={19} /></span>
                  <span>{manifest.displayName}</span>
                  {(loadError || ids.includes(id)) && <ToolBadge error={loadError} />}
                </button>;
              })}
            </div>
          </section>}
          {found.length > 0 && <>
            <div className="srp-tab-caption">内置工具</div>
            <div className="srp-launch-grid">
              {found.map(id => {
                const { label, Icon } = tools[id];
                return <button type="button" key={id} data-testid={`srp-open-${id}`} onClick={() => onChoose(id)}>
                  <Icon size={17} />
                  <span>{label}</span>
                  {id === "files" && hasDirtyFiles ? <small>有草稿</small> : ids.includes(id) && <ToolBadge />}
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
          {q && !address && !found.length && !paths.length && !research.length && !recent.length &&
            !matches.length && !results.pending && !results.failed.length &&
            <p className="srp-tab-caption" role="status">没有本地匹配项</p>}
        </div>
      </div>
    </div>
  );
}
