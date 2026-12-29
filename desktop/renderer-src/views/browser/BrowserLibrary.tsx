import React, { useEffect, useState } from "react";
import type { BrowserAction, BrowserLibrary, BrowserSection, BrowserSite } from "../../browser-api.js";
import {
  ArrowLeftIcon, BookOpenIcon, CloseIcon, CopyIcon, ExternalLinkIcon, HistoryIcon, PencilIcon,
  PlusIcon, SearchIcon, SlidersIcon,
} from "../../icons.js";
import { libraryLabels, webAddress } from "./navigation.js";
import { isImeKey } from "../../ime.js";

function LineIcon({ path }: { path: string }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>;
}

export function StarIcon() {
  return <LineIcon path="m12 2 3.1 6.4 7 .9-5.1 5 1.3 7L12 18l-6.3 3.3 1.3-7-5.1-5 7-.9Z" />;
}

function KeyIcon() {
  return <LineIcon path="M21 8a5 5 0 0 1-6.6 4.7L11 16H8v3H5v2H2v-4l9.3-9.3A5 5 0 0 1 21 8Zm-4-1h.1" />;
}

export const libraryTabs = {
  bookmarks: { Icon: StarIcon, empty: "点击地址栏的星标，收藏当前网页。" },
  history: { Icon: HistoryIcon, empty: "还没有浏览记录。" },
  excerpts: { Icon: BookOpenIcon, empty: "在网页中选中文字，右键选择「摘录原文」。" },
  passwords: { Icon: KeyIcon, empty: "还没有保存密码。" },
  sites: { Icon: SlidersIcon, empty: "还没有站点记录。" },
};

type Link = BrowserLibrary["bookmarks"][number];
type Account = BrowserLibrary["passwords"][number];
type Editor =
  | { kind: "bookmark"; item: Pick<Link, "title" | "url"> & { id?: string } }
  | { kind: "password"; item: Pick<Account, "origin" | "username"> & { id?: string } }
  | { kind: "confirm"; heading: string; message: string; action: BrowserAction | { kind: "clear"; origin?: string } };

interface LibraryProps {
  tab: BrowserSection;
  topicId: string;
  library?: BrowserLibrary | null;
  url: string;
  title: string;
  canFill: boolean;
  change: (action: BrowserAction) => Promise<void>;
  onBack: () => void;
  onClose: () => void;
  onOpen: (url: string, separate: boolean) => void;
  notify: (message: string, error?: boolean) => void;
}

function originOf(url: string) {
  try { return new URL(url).origin; } catch { return ""; }
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function Action({ label, children, onClick, disabled }: {
  label: string; children: React.ReactNode; onClick: () => void; disabled?: boolean;
}) {
  return <button type="button" className="db-browser-action" title={label} aria-label={label}
    disabled={disabled} onClick={onClick}>{children}</button>;
}

export function LibraryPanel({ tab, topicId, library, url, title, canFill, change,
  onBack, onClose, onOpen, notify }: LibraryProps) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const [editor, setEditor] = useState<Editor>();
  const [sites, setSites] = useState<BrowserSite[] | null>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = libraryLabels[tab];
  const { empty } = libraryTabs[tab];
  const origin = originOf(url);
  const secureOrigin = origin.startsWith("https://") ? origin : "";

  useEffect(() => {
    if (tab !== "sites") return;
    let live = true;
    window.dashbear.browser.sites(topicId).then(
      result => { if (live) setSites(result); },
      () => { if (live) setSites(null); },
    );
    return () => { live = false; };
  }, [topicId, tab, refresh]);

  function edit(next?: Editor) {
    if (busy) return;
    setError("");
    setEditor(next);
  }

  async function run(action: BrowserAction | { kind: "clear"; origin?: string }) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (action.kind === "clear") {
        await window.dashbear.browser.clear(topicId, action.origin);
        setSites(undefined);
        setRefresh(n => n + 1);
        notify("已清除站点数据");
      } else {
        await change(action);
        if (action.kind === "fill") {
          onClose();
          notify("已填写，请检查后登录");
        }
      }
      edit();
    } catch {
      setError(action.kind === "fill" ? "请检查系统密钥和登录页。仅支持一个可见的同源 POST 登录表单。"
        : action.kind === "bookmark" ? "无法保存，请检查网址。"
        : action.kind === "password" ? "无法保存，请检查 HTTPS 站点、账号和新密码。"
        : "操作未完成，请重试。");
    } finally {
      setBusy(false);
    }
  }

  function clearSite(site?: string) {
    edit({ kind: "confirm", heading: site ? "清除该站点的登录状态？" : "清除所有登录状态？",
      message: (site ? `将清除 ${site} 的站点数据，以及同一注册域下其他子域的关联 Cookie。`
        : "将清除本课题所有网站的 Cookie 和站点数据。") + "已保存的密码和书签会保留。",
      action: { kind: "clear", origin: site } });
  }

  function remove(item: Link | Account) {
    if (tab === "sites") return;
    const action = { kind: "remove", collection: tab, id: item.id } as const;
    if (tab === "history" || tab === "bookmarks") void run(action);
    else edit({ kind: "confirm", heading: tab === "passwords" ? "删除已保存的密码？" : "删除这条摘录？",
      message: "username" in item ? `${item.username} · ${item.origin}` : item.text || item.title, action });
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editor) return;
    if (editor.kind === "confirm") return void run(editor.action);
    const data = new FormData(e.currentTarget);
    const value = (key: string) => String(data.get(key) || "").trim();
    if (editor.kind === "bookmark") {
      const link = webAddress(value("url"));
      if (!link) return setError("请输入有效的 HTTP 或 HTTPS 网址。");
      void run({ kind: "bookmark", id: editor.item.id, title: value("title") || link, url: link });
    } else {
      const site = originOf(webAddress(value("origin")));
      if (!site.startsWith("https://")) return setError("请输入以 https:// 开头的站点网址。");
      void run({ kind: "password", id: editor.item.id, origin: site,
        username: value("username"), password: String(data.get("password") || "") });
    }
  }

  const keyword = query.trim().toLowerCase();
  const has = (...fields: (string | undefined)[]) => !keyword || fields.some(field => field?.toLowerCase().includes(keyword));
  const entries = tab === "sites" ? sites : library?.[tab];
  const filtered = entries?.filter(item => "url" in item ? has(item.title, item.url, item.text)
    : has(item.origin, "username" in item ? item.username : ""));
  if (tab === "passwords" || tab === "sites") {
    const current = (item: Account | Link | BrowserSite) => Number("origin" in item && item.origin === origin);
    filtered?.sort((a, b) => current(b) - current(a));
  }

  const heading = !editor ? label : editor.kind === "confirm" ? editor.heading
    : (editor.item.id ? "编辑" : "添加") + (editor.kind === "password" ? "密码" : "书签");
  return <div className="db-browser-library" onKeyDown={e => {
    if (editor && e.key === "Escape" && !isImeKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      edit();
    }
  }}>
    <div className="db-browser-heading">
      <Action label="返回" onClick={() => editor ? edit() : onBack()}><ArrowLeftIcon /></Action>
      <strong>{heading}</strong>
      {!editor && tab === "bookmarks" &&
        <Action label="添加书签" onClick={() => edit({ kind: "bookmark", item: { title, url } })}><PlusIcon /></Action>}
      {!editor && tab === "passwords" && library?.passwordsAvailable &&
        <Action label="添加密码" onClick={() => edit({ kind: "password", item: { origin: secureOrigin, username: "" } })}><PlusIcon /></Action>}
      {!editor && tab === "history" && !!entries?.length &&
        <button type="button" onClick={() => edit({ kind: "confirm", heading: "清空历史记录？",
          message: "本课题的全部浏览记录将被删除。书签、摘录和登录状态会保留。",
          action: { kind: "clearHistory" } })}>清空历史</button>}
      {!editor && tab === "sites" && <button type="button" onClick={() => clearSite()}>全部清除</button>}
      <Action label="关闭" onClick={onClose}><CloseIcon /></Action>
    </div>
    {error && <div className="db-browser-error" role="alert">{error}</div>}
    {editor ? <form className="db-browser-form" onSubmit={submit} autoComplete="off">
      {editor.kind === "bookmark" ? <>
        <label>名称<input name="title" autoFocus defaultValue={editor.item.title} /></label>
        <label>网址<input name="url" required spellCheck={false} placeholder="https://"
          defaultValue={editor.item.url} /></label>
      </> : editor.kind === "password" ? <>
        <label>站点<input name="origin" type="url" placeholder="https://" spellCheck={false} required
          defaultValue={editor.item.origin} readOnly={!!editor.item.id} /></label>
        <label>账号<input name="username" spellCheck={false} required autoFocus defaultValue={editor.item.username} /></label>
        <label>{editor.item.id ? "新密码" : "密码"}<input name="password" type="password" required autoComplete="new-password" /></label>
      </> : <div className="db-browser-confirm">{editor.message}</div>}
      <div className="db-browser-buttons">
        <button type="button" autoFocus={editor.kind === "confirm"} onClick={() => edit()}>取消</button>
        <button type="submit" className={editor.kind === "confirm" ? "is-danger" : "is-primary"} disabled={busy}>
          {editor.kind !== "confirm" ? "保存" : editor.action.kind === "remove" ? "确认删除" : "确认清除"}
        </button>
      </div>
    </form> : <>
      <label className="db-browser-search"><SearchIcon />
        <input type="search" autoFocus placeholder={`搜索${label}`} aria-label={`搜索${label}`}
          value={query} onChange={e => { setQuery(e.target.value); setLimit(40); }} />
      </label>
      {tab === "passwords" && library && <div className="db-browser-hint">{library.passwordsAvailable
        ? "由系统加密保存。仅在同一 HTTPS 站点点击「填入」时使用。"
        : "系统加密不可用，暂时无法保存或填入密码。"}</div>}
      {tab === "sites" && origin && !sites?.some(site => site.origin === origin) &&
        <button type="button" className="db-browser-current" title={origin} onClick={() => clearSite(origin)}>清除当前站点数据</button>}
      <div className="db-browser-list" key={query}>
        {(entries === null || (tab !== "sites" && library === null)) ?
          <div className="db-browser-hint">读取失败，请重新打开。</div> : !filtered ?
          <div className="db-browser-hint">正在读取…</div> : !filtered.length ?
          <div className="db-browser-hint">{keyword ? "没有匹配的记录。" : empty}</div> :
          filtered.slice(0, limit).map(item => {
            if (!("url" in item)) return <div className="db-browser-row" key={"id" in item ? item.id : item.origin}>
              <div className="db-browser-summary">
                <span title={item.origin}>{item.origin}</span>
                <small>{"username" in item ? item.username : `${item.cookies} 个 Cookie`}</small>
              </div>
              {"username" in item ? <>
                {item.origin === secureOrigin && <button type="button" disabled={!canFill || busy || !library?.passwordsAvailable}
                  onClick={() => void run({ kind: "fill", id: item.id })}>填入</button>}
                <Action label="编辑密码" disabled={!library?.passwordsAvailable}
                  onClick={() => edit({ kind: "password", item })}><PencilIcon /></Action>
                <Action label="删除密码" disabled={busy} onClick={() => remove(item)}><CloseIcon /></Action>
              </> : <button type="button" onClick={() => clearSite(item.origin)}>清除</button>}
            </div>;
            return <div className="db-browser-record" key={item.id}>
              {tab === "excerpts" && <blockquote>{item.text}</blockquote>}
              <div className="db-browser-row">
                <button type="button" className="db-browser-summary" title={item.url}
                  onClick={e => onOpen(item.url, e.ctrlKey || e.metaKey)}>
                  <span>{item.title || item.url}</span>
                  <small>{tab !== "bookmarks" && dateFormat.format(item.createdAt) + " · "}{item.url}</small>
                </button>
                {tab === "bookmarks" && <Action label="编辑书签" onClick={() => edit({ kind: "bookmark", item })}><PencilIcon /></Action>}
                {tab === "excerpts" && <Action label="复制摘录和来源" onClick={() => {
                  void navigator.clipboard.writeText([item.text, "", item.title, item.url].join("\n"))
                    .then(() => notify("已复制摘录和来源"), () => notify("无法复制摘录", true));
                }}><CopyIcon /></Action>}
                <Action label="在新标签页打开" onClick={() => onOpen(item.url, true)}><ExternalLinkIcon /></Action>
                <Action label={`删除${label}`} disabled={busy} onClick={() => remove(item)}><CloseIcon /></Action>
              </div>
            </div>;
          })}
        {filtered && filtered.length > limit && <button type="button" onClick={() => setLimit(limit + 40)}>显示更多</button>}
      </div>
    </>}
  </div>;
}
