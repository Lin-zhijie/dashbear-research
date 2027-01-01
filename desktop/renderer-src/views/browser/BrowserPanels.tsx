import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useGuestHost } from "../../windows/guestGuard.js";
import type { WebviewTag } from "electron";
import { useReading } from "../../annotations/Annotations.js";
import type { BrowserEvent } from "../../browser-api.js";
import { CloseIcon, SearchIcon } from "../../icons.js";
import { cleanText, sanitizeURL } from "../../../lib/browser-url.cjs";
import { isImeKey } from "../../ime.js";
import BrowserTools from "./BrowserTools.js";
import { WebIcon } from "../sessions/SessionPaneTabs.js";
import { nextLivePages, searchAddress, webAddress, type WebTab } from "./navigation.js";
import "./browser.css";

interface Props {
  topicId: string;
  pages: WebTab[];
  top: string | null;
  bottom: string | null;
  ratio: number;
  onClose: (id: WebTab["id"]) => void;
  onPage: (page: WebTab) => void;
  onNewTab: (address: string) => void;
  onNew: () => void;
  notify: (message: string, error?: boolean) => void;
}

// Keep the same DOM parent, including during split swaps. Reparenting a webview
// disposes the guest, so only CSS order changes when a tab moves between panes.
export default function BrowserPanels(props: Props) {
  const { pages, top, bottom, ratio } = props;
  const dirty = useRef(new Set<string>());
  const [live, setLive] = useState<string[]>([]);
  useLayoutEffect(() => {
    for (const id of dirty.current) if (!pages.some(p => p.id === id)) dirty.current.delete(id);
    setLive(old => nextLivePages(old, pages, [bottom ?? "", top ?? ""], dirty.current));
  }, [top, bottom, pages]);
  return <>{pages.map(page => {
    const lower = page.id === bottom;
    const visible = lower || page.id === top;
    if (!visible && !live.includes(page.id)) return null;
    return <div key={page.id} hidden={!visible} data-web-tab={page.id}
      id={"srp-panel-" + page.id} aria-labelledby={"srp-label-" + page.id}
      role={lower ? "region" : "tabpanel"} className="db-split-pane db-web-pane"
      data-testid={!visible ? undefined : lower ? "srp-pane-bottom" : "srp-pane-top"}
      style={{ order: lower ? 1 : -1, flex: bottom ? (lower ? 1 - ratio : ratio) + " 1 0" : "1 1 0" }}>
      <BrowserPage {...props} page={page} visible={visible}
        markDirty={value => { if (value) dirty.current.add(page.id); else dirty.current.delete(page.id); }} />
    </div>;
  })}</>;
}

type PageProps = Props & { page: WebTab; visible: boolean; markDirty: (value: boolean) => void };

function BrowserPage(props: PageProps) {
  const { topicId, page, onNewTab, notify, visible } = props;
  const reading = useReading();
  const current = useRef(props);
  const ask = useRef(reading.askWeb);
  useLayoutEffect(() => { current.current = props; ask.current = reading.askWeb; });
  const api = window.dashbear.browser;
  const host = useRef<HTMLDivElement>(null);
  const owner = useGuestHost(host);
  const guest = useRef<WebviewTag | null>(null);
  const [lease, setLease] = useState("");
  const [request, setRequest] = useState(() => ({ initial: page.restore ? "" : page.url }));
  const live = !!request.initial;
  const [url, setUrl] = useState(page.url);
  const [title, setTitle] = useState(page.title);
  const [loading, setLoading] = useState(live);
  const [error, setError] = useState("");
  const [history, setHistory] = useState({back: false, forward: false});
  const [addressFocus, address] = useState(0);
  const [bookmarkRequest, bookmark] = useState(0);
  const [quote, select] = useState<BrowserEvent>();
  const [finding, setFinding] = useState(false);
  const findInput = useRef<HTMLInputElement>(null);
  const [hits, setHits] = useState("");

  function quoteAction(event: BrowserEvent, save: boolean) {
    const { notify, visible } = current.current;
    if (!visible || !event.text?.trim() || !event.url) return;
    if (event.text.length > 16000) return notify("选文过长，请分段选择，每次最多 16,000 个字符", true);
    const url = sanitizeURL(event.url);
    if (!url) return notify("此页面没有可引用的来源", true);
    const title = (cleanText(event.title || "") || new URL(url).hostname).replace(/\s+/g, " ").slice(0, 160);
    const text = cleanText(event.text);
    if (!text) return notify("选文没有可引用的内容", true);
    select(undefined);
    if (save) {
      void api.change(topicId, {kind:"excerpt", title, url, text}).then(() => {
        window.dispatchEvent(new CustomEvent("db-browser-library", { detail: topicId }));
        notify(text === event.text ? "已保存至本课题的原文摘录" : "已保存摘录，已过滤链接参数或敏感字段");
      }, () => notify("无法保存摘录，请重试", true));
    } else {
      ask.current(title + " · " + url + " · 访问于 " + new Date().toLocaleString("zh-CN"), text);
      if (text !== event.text) notify("选文已过滤链接参数或敏感字段，请在批注中核对");
    }
  }

  function showFind() {
    setFinding(true);
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); });
  }

  useEffect(() => {
    const { initial } = request;
    if (!initial || owner !== "main") return;
    let ended = false;
    let reservation = "";
    let unsubscribe: (() => void) | undefined;
    let node: WebviewTag | undefined;
    let ready = false;
    const timeout = setTimeout(() => { if (!ready) fail("网页进程启动超时"); }, 12000);
    function fail(message: string) {
      if (ended) return;
      setError(message);
      setLoading(false);
    }
    async function attach() {
      const { lease, partition } = await api.acquire(topicId);
      if (ended || !host.current) { await api.release(lease); return; }
      reservation = lease;
      const el = document.createElement("webview") as WebviewTag;
      node = el;
      el.setAttribute("partition", partition);
      el.setAttribute("name", lease);
      el.setAttribute("allowpopups", "");
      el.setAttribute("src", "about:blank#" + lease);
      el.setAttribute("aria-label", "网页内容");
      let first = true;
      function observe() {
        if (ended || !ready || !el.isConnected) return;
        const next = webAddress(el.getURL());
        if (!next) return;
        const label = cleanText(el.getTitle().slice(0, 512)).replace(/\s+/g, " ").slice(0, 120);
        const title = !label || /^https?:\/\//i.test(label) ? new URL(next).hostname : label;
        setHistory({back: el.canGoBack(), forward: el.canGoForward()});
        setUrl(next);
        setTitle(title);
        current.current.onPage({id: page.id, title, url: next});
      }
      el.addEventListener("dom-ready", () => {
        if (ended || ready) return;
        ready = true;
        clearTimeout(timeout);
        guest.current = el;
        setLease(lease);
        void el.loadURL(initial).catch(() => {}); // did-fail-load carries the main-frame reason
      });
      el.addEventListener("did-start-loading", () => { setLoading(true); select(undefined); });
      el.addEventListener("did-navigate", e => {
        if (!webAddress(e.url)) return;
        if (first) { first = false; el.clearHistory(); }
        current.current.markDirty(false);
        setError("");
        setFinding(false);
        observe();
      });
      el.addEventListener("did-navigate-in-page", e => { if (e.isMainFrame) observe(); });
      el.addEventListener("page-title-updated", observe);
      el.addEventListener("did-stop-loading", () => { setLoading(false); observe(); });
      el.addEventListener("did-fail-load", e => {
        if (!e.isMainFrame || e.errorCode === -3) return;
        const failed = webAddress(e.validatedURL);
        if (failed) setUrl(failed);
        fail("网页无法打开" + (e.errorDescription ? " · " + e.errorDescription : ""));
      });
      el.addEventListener("render-process-gone", () => fail("网页进程已退出"));
      el.addEventListener("found-in-page", e => {
        const {activeMatchOrdinal, matches} = e.result;
        setHits(matches ? activeMatchOrdinal + " / " + matches : "无结果");
      });
      unsubscribe = api.subscribe(event => {
        if (event.lease !== lease || ended) return;
        const p = current.current;
        if (event.type === "dirty") { p.markDirty(true); return; }
        if (!p.visible) return;
        switch (event.type) {
          case "new": p.onNew(); break;
          case "close": p.onClose(page.id); break;
          case "address": address(n => n+1); break;
          case "bookmark": bookmark(n => n+1); break;
          case "find": showFind(); break;
          case "open": if (event.url && webAddress(event.url)) p.onNewTab(event.url); break;
          case "selection": select(event.text ? event : undefined); break;
          case "ask": case "excerpt": quoteAction(event, event.type === "excerpt"); break;
        }
      });
      host.current.append(el);
    }
    void attach().catch(() => fail("暂时无法创建网页，请重试"));
    return () => {
      ended = true;
      clearTimeout(timeout);
      unsubscribe?.();
      guest.current = null;
      node?.remove();
      if (reservation) void api.release(reservation).catch(() => {});
    };
  }, [api, topicId, page.id, request, owner]);

  function navigate(input: string) {
    const next = webAddress(input) || searchAddress(input);
    if (!next) return notify("请输入有效的 HTTP 或 HTTPS 网址", true);
    const label = new URL(next).hostname;
    setUrl(next);
    setTitle(label);
    setError("");
    setLoading(true);
    props.onPage({id: page.id, url: next, title: label});
    if (guest.current && !error) void guest.current.loadURL(next).catch(() => {});
    else {
      setLease("");
      setHistory({ back: false, forward: false });
      setRequest({ initial: next });
    }
  }

  function command(cmd: "back" | "forward" | "reload" | "stop" | "external") {
    if (cmd === "external") {
      void window.dashbear.openExternalUrl(url).catch(() => notify("无法在系统浏览器中打开", true));
      return;
    }
    const view = guest.current;
    if (cmd === "reload" && (error || !view)) return navigate(url);
    if (!view) return;
    if (cmd === "back") view.goBack();
    if (cmd === "forward") view.goForward();
    if (cmd === "reload") view.reload();
    if (cmd === "stop") view.stop();
  }

  function find(value: string, again = false, forward = true) {
    if (value) guest.current?.findInPage(value, { findNext: !again, forward });
    else { guest.current?.stopFindInPage("clearSelection"); setHits(""); }
  }

  return <div className="db-browser" onKeyDown={e => {
    if (!visible || e.defaultPrevented || isImeKey(e) || e.shiftKey || e.altKey || !(e.ctrlKey || e.metaKey)) return;
    switch (e.key.toLowerCase()) {
      case "l": address(n => n+1); break;
      case "d": bookmark(n => n+1); break;
      case "f": if (lease) showFind(); break;
      case "w": props.onClose(page.id); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }}>
    <BrowserTools topicId={topicId} onNewTab={onNewTab} notify={notify}
      page={{ lease, url, title, loading, addressFocus, bookmarkRequest, ...history,
        onCommand: command, onNavigate: navigate, section: page.section }} />
    {loading && owner === "main" && <div className="db-web-progress" aria-label="正在加载网页" />}
    {finding && <div className="db-web-find">
      <SearchIcon /><input ref={findInput} placeholder="在页面中查找" aria-label="在页面中查找"
        onChange={e => find(e.target.value)} onKeyDown={e => {
          if (isImeKey(e)) return;
          if (e.key === "Escape") { setFinding(false); find(""); guest.current?.focus(); }
          if (e.key === "Enter") find(e.currentTarget.value, true, !e.shiftKey);
        }}/>
      <small>{hits}</small>
      <button type="button" aria-label="关闭查找" onClick={() => { setFinding(false); find(""); }}><CloseIcon /></button>
    </div>}
    <div ref={host} className="db-web-viewport" data-guest={live && owner === "main" ? "" : undefined}
      hidden={owner !== "main" || !live || !!error} />
    {owner === "detached" && <div className="db-web-empty" role="status">
      <WebIcon size={27} />请将此页及其上级窗口收回主窗后再浏览网页。
    </div>}
    {owner === "main" && (!live || error) && <div className="db-web-empty">
      <WebIcon size={27} />
      <strong>{error || title}</strong>
      {url ? <>
        <span>{new URL(url).hostname}</span>
        <button type="button" className="db-btn" onClick={() => navigate(url)}>{error ? "重新加载" : "恢复网页"}</button>
      </> : <span>在地址栏输入网址，或打开右上角菜单管理浏览资料。</span>}
    </div>}
    {quote && visible && <div role="group" aria-label="网页选文" className="db-web-selection">
      <button type="button" onClick={() => quoteAction(quote, false)}>问课题 Bot</button>
      <button type="button" onClick={() => quoteAction(quote, true)}>摘录原文</button>
      <button type="button" aria-label="收起选文操作" onClick={() => select(undefined)}><CloseIcon /></button>
    </div>}
  </div>;
}
