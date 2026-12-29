import React, { useEffect, useId, useRef, useState } from "react";
import type { BrowserAction, BrowserApi, BrowserLibrary, BrowserSection } from "../../browser-api.js";
import { ArrowLeftIcon, ArrowRightIcon, ChevronRightIcon, CloseIcon, ExternalLinkIcon, RefreshIcon } from "../../icons.js";
import { isImeKey } from "../../ime.js";
import { sanitizeURL } from "../../../lib/browser-url.cjs";
import { libraryLabels, sections } from "./navigation.js";
import { LibraryPanel, libraryTabs, StarIcon } from "./BrowserLibrary.js";
import "./browser-tools.css";

interface BrowserToolsProps {
  topicId: string;
  onNewTab: (url: string) => void;
  notify: (message: string, error?: boolean) => void;
  page?: PageTools;
}

interface PageTools {
  lease: string;
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  addressFocus: number;
  bookmarkRequest: number;
  section?: BrowserSection;
  onNavigate: (query: string) => void;
  onCommand: (cmd: "back" | "forward" | "reload" | "stop" | "external") => void;
}

// Split panes receive the same event. Share one read and reuse snapshots returned by edits.
const reads = new WeakMap<Event, Promise<BrowserLibrary>>();

function useLibrary(api: BrowserApi, topicId: string, enabled: boolean) {
  const [library, setLibrary] = useState<BrowserLibrary | null>();
  useEffect(() => {
    if (!enabled) {
      setLibrary(undefined);
      return;
    }
    let version = 0;
    function refresh(event?: Event) {
      if (event && (event as CustomEvent).detail !== topicId) return;
      const request = ++version;
      const read = (event && reads.get(event)) || api.library(topicId);
      if (event) reads.set(event, read);
      read.then(value => {
        if (version === request) setLibrary(value);
      }, () => {
        if (version === request) setLibrary(null);
      });
    }
    refresh();
    window.addEventListener("db-browser-library", refresh);
    return () => {
      version++;
      window.removeEventListener("db-browser-library", refresh);
    };
  }, [api, topicId, enabled]);
  return library;
}

export default function BrowserTools(props: BrowserToolsProps) {
  return <Tools key={props.topicId} {...props} />;
}

function Tools({ topicId, page, onNewTab, notify }: BrowserToolsProps) {
  const api = window.dashbear.browser;
  // Old snapshots can contain a tab created by a library shortcut.
  const [panel, setPanel] = useState<BrowserSection | "menu" | null>(page?.section ?? null);
  const { lease, url = "", title = "", addressFocus, bookmarkRequest } = page ?? {};
  const library = useLibrary(api, topicId, !!page || (!!panel && panel !== "menu"));
  const savedUrl = sanitizeURL(url);
  const bookmark = library?.bookmarks.find(item => item.url === savedUrl);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const lastItem = useRef<BrowserSection>("bookmarks");

  function focusAddress() {
    setPanel(null);
    input.current?.focus();
    input.current?.select();
  }

  function openPanel(tab: BrowserSection) {
    lastItem.current = tab;
    // History is recorded in the guest without reloading the entire library on each navigation.
    if ((tab === "history" && library !== undefined) || library === null) {
      window.dispatchEvent(new CustomEvent("db-browser-library", { detail: topicId }));
    }
    setPanel(tab);
  }

  function close() {
    setPanel(null);
    more.current?.focus({ preventScroll: true });
  }

  async function change(action: BrowserAction) {
    const next = await api.change(topicId, action, action.kind === "fill" ? lease : undefined);
    if (action.kind === "fill") return;
    const event = new CustomEvent("db-browser-library", { detail: topicId });
    reads.set(event, Promise.resolve(next));
    window.dispatchEvent(event);
  }

  async function toggleBookmark() {
    if (!savedUrl || saving || !library) return;
    setSaving(true);
    try {
      await change(bookmark ? { kind: "remove", collection: "bookmarks", id: bookmark.id }
        : { kind: "bookmark", url, title: title || url });
      notify(bookmark ? "已移除书签" : "已添加书签");
    } catch {
      notify("无法更新书签，请重试", true);
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => { if (addressFocus) focusAddress(); }, [addressFocus]);
  useEffect(() => { if (bookmarkRequest) void toggleBookmark(); }, [bookmarkRequest]);
  useEffect(() => {
    if (!panel) return;
    if (panel === "menu") popover.current?.querySelector<HTMLButtonElement>(`[data-section="${lastItem.current}"]`)?.focus();
    function dismiss(e: Event) {
      const target = e.target as Node;
      if (!popover.current?.contains(target) && !more.current?.contains(target)) setPanel(null);
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
    };
  }, [panel]);

  const trigger = <button type="button" ref={more} title="浏览器菜单" aria-label="浏览器菜单"
    className={page ? "db-browser-more" : "db-browser-more db-split-toggle-btn"}
    aria-haspopup="menu" aria-expanded={!!panel} aria-controls={panel ? panelId : undefined}
    onClick={() => setPanel(panel ? null : "menu")}>
    <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      {[4, 10, 16].map(y => <circle key={y} cx="10" cy={y} r="1.65" />)}
    </svg>
  </button>;
  const reload = page?.loading ? "停止加载" : "刷新";
  const star = bookmark ? "移除书签" : "添加书签";
  return <>
    {!page ? trigger : <div className="db-browser-tools" role="group" aria-label="浏览器工具栏">
      <button type="button" title="后退" aria-label="后退" disabled={!page.back}
        onClick={() => page.onCommand("back")}><ArrowLeftIcon /></button>
      <button type="button" title="前进" aria-label="前进" disabled={!page.forward}
        onClick={() => page.onCommand("forward")}><ArrowRightIcon /></button>
      <button type="button" title={reload} aria-label={reload} disabled={!url && !page.loading}
        onClick={() => page.onCommand(page.loading ? "stop" : "reload")}>{page.loading ? <CloseIcon /> : <RefreshIcon />}</button>
      <div className="db-browser-address">
        <input ref={input} aria-label="地址栏" placeholder="搜索或输入网址" dir="ltr" value={draft ?? url}
          autoComplete="off" spellCheck={false} onChange={e => setDraft(e.target.value)}
          onFocus={e => e.currentTarget.select()} onBlur={() => { setDraft(null); if (input.current) input.current.scrollLeft = 0; }}
          onKeyDown={e => {
            if (isImeKey(e)) return;
            if (e.key === "Escape") {
              setDraft(null);
              e.currentTarget.blur();
            } else if (e.key === "Enter") {
              const query = e.currentTarget.value.trim();
              if (!query) return;
              e.currentTarget.blur();
              if (e.altKey) onNewTab(query);
              else page.onNavigate(query);
            } else return;
            e.preventDefault();
            e.stopPropagation();
          }} />
        <button type="button" aria-pressed={Boolean(bookmark)} title={star + " (Ctrl+D)"} aria-label={star}
          disabled={!savedUrl || !library || saving} onClick={toggleBookmark}><StarIcon /></button>
      </div>
      <button type="button" title="在系统浏览器中打开" aria-label="在系统浏览器中打开" disabled={!url}
        onClick={() => page.onCommand("external")}><ExternalLinkIcon /></button>
      {trigger}
    </div>}
    {panel && <>
      {/* Pointer events in a guest webContents do not bubble into the renderer. */}
      {page && <div className="db-browser-dismiss" aria-hidden="true" />}
      <div className={`db-browser-popover${panel === "menu" ? " is-menu" : ""}`} ref={popover}
        id={panelId} role={panel === "menu" ? "menu" : "dialog"} aria-label={panel === "menu" ? "浏览器菜单" : libraryLabels[panel]}
        onKeyDown={e => {
          if (isImeKey(e) || e.defaultPrevented) return;
          if (e.key === "Escape") close();
          else if (panel === "menu") {
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
            const index = items.findIndex(item => item === document.activeElement);
            if (e.key === "ArrowDown") items[(index + 1) % items.length]?.focus();
            else if (e.key === "ArrowUp") items[(index + items.length - 1) % items.length]?.focus();
            else if (e.key === "Home") items[0]?.focus();
            else if (e.key === "End") items.at(-1)?.focus();
            else if (e.key === "ArrowRight") items[index]?.click();
            else return;
          } else return;
          e.preventDefault();
          e.stopPropagation();
        }}>
        {panel === "menu" ? sections.map(tab => {
          const { Icon } = libraryTabs[tab];
          return <React.Fragment key={tab}>
            {tab === "passwords" && <div role="separator" />}
            <button type="button" role="menuitem" tabIndex={-1} data-section={tab} onClick={() => openPanel(tab)}>
              <Icon />{libraryLabels[tab]}<ChevronRightIcon size={13} />
            </button>
          </React.Fragment>;
        }) : <LibraryPanel key={panel} tab={panel} topicId={topicId} library={library} url={url} title={title}
          canFill={!!lease && !page?.loading} change={change} notify={notify} onBack={() => setPanel("menu")}
          onClose={close} onOpen={(link, separate) => {
            setPanel(null);
            if (separate || !page) onNewTab(link);
            else page.onNavigate(link);
          }} />}
      </div>
    </>}
  </>;
}
