import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { watchDocumentSelection, type DocumentSelection } from "@dashbear/document-kit";
import { CloseIcon } from "../icons.js";
import type { Page } from "../views/session-pages.js";
import { acceptSelection, identity, resolveLeader, sourceOf, type Note } from "./model.js";
import { panelMemory, useShelf } from "./store.js";
import "./leader.css";

export function Flag({ filled = false }: {filled?: boolean}) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 21V4m0 1c5-5 9 4 15-1v11c-6 5-10-4-15 1Z" fill={filled ? "currentColor" : "none"}/>
  </svg>;
}

export function useLeader(topic: string, rows: Page[], active: boolean, source: string, jump: (note: Note) => void) {
  const key = "dashbear.leader." + topic;
  const [preferred, setPreferred] = useState(() => localStorage.getItem(key));
  const [storageWarning, setStorageWarning] = useState("");
  const leader = resolveLeader(rows, preferred);
  const target = leader ? identity(leader) : "";
  const [shown, setShown] = useState(() => panelMemory.has(topic));
  const [selection, setSelection] = useState<DocumentSelection | null>(null);
  const [editor, edit] = useState<Note | null>(null);
  const store = useShelf(topic);
  const show = useCallback((next: boolean) => {
    if (next) panelMemory.add(topic);
    else panelMemory.delete(topic);
    setShown(next);
  }, [topic]);
  useEffect(() => {
    if (!target) return;
    if (preferred !== target) setPreferred(target);
    try {
      if (localStorage.getItem(key) !== target) localStorage.setItem(key, target);
    } catch {
      setStorageWarning("本次 Leader 选择仅在当前页面有效，本机存储空间不足。");
    }
  }, [target,key,preferred]);

  useEffect(() => {
    if (active) show(false);
    setSelection(null);
    if (active) edit(null);
  }, [active,source,show]);
  useEffect(() => {
    if (active || editor) return;
    const offer = (quote: DocumentSelection | null) => setSelection(acceptSelection(quote) ? quote : null);
    const stop = watchDocumentSelection(offer);
    const onPlugin = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (data.topic === topic) offer(data.selection);
    };
    const clear = () => setSelection(null);
    window.addEventListener("dashbear:document-selection", onPlugin);
    window.addEventListener("resize", clear);
    return () => {
      stop();
      window.removeEventListener("dashbear:document-selection", onPlugin);
      window.removeEventListener("resize", clear);
    };
  }, [topic, active, editor]);
  useEffect(() => {
    if (active || !(editor || selection || shown)) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (editor) edit(null);
      else if (selection) setSelection(null);
      else show(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, editor, selection, shown, show]);
  return { ...store, warning: store.warning || storageWarning, topic, leader, selection, editor, edit, setSelection, show, shown: shown && !active, source,
    choose: (p: Page) => setPreferred(identity(p)), jump };
}
export type LeaderState = ReturnType<typeof useLeader>;

export function Batch({ state }: {state: LeaderState}) {
  const { notes, pending, shelf, warning, edit, jump } = state;
  const [expanded, setExpanded] = useState(false);
  const chosen = notes.filter(n => n.included).length;
  if (!notes.length && !warning) return null;
  return <div className="ld-batch" data-no-annotation="">
    {warning && <div role="alert">{warning}</div>}
    {!!notes.length && <>
      <div className="ld-bar">
        <button aria-expanded={expanded} className="ld-count" onClick={() => setExpanded(!expanded)}>
          <Flag/> {chosen ? "随消息发送 " + chosen + " 条批注" : "待发批注 " + notes.length} {expanded ? "⌃" : "⌄"}
        </button>
        <button disabled={pending} onClick={() => shelf.change(notes.map(n => ({...n, included: chosen !== notes.length})))}>
          {chosen === notes.length ? "暂不附带" : "全部附带"}
        </button>
      </div>
      {expanded && <div className="ld-list">
        {notes.map((note,i) => <div className="ld-note" key={note.id}>
          <div className="ld-bar">
            <input aria-label={"附带批注 " + (i+1)} type="checkbox" checked={note.included} disabled={pending}
              onChange={() => shelf.put({...note,included:!note.included})}/>
            <button title={sourceOf(note)} className="ld-reference" disabled={!note.path}
              onClick={() => jump(note)}>{sourceOf(note)}</button>
            <button disabled={pending} onClick={() => edit(note)}>编辑</button>
            <button disabled={pending} aria-label={"移除批注 " + (i+1)}
              onClick={() => shelf.change(notes.filter(n => n !== note))}>移除</button>
          </div>
          <blockquote title={note.quote}>{note.quote}</blockquote>
          {note.comment && <p>{note.comment}</p>}
        </div>)}
      </div>}
    </>}
  </div>;
}

// Only one chat surface mounts. The native terminal always stays on its own page.
export function LeaderOverlay({state, active, topicName, status, visit, children}: {
  state: LeaderState; active: boolean; topicName: string; status: string; visit: () => void; children: React.ReactNode;
}) {
  const { leader, selection, setSelection, editor, edit, shown, show, notes, shelf, ready } = state;
  const title = leader?.title ?? "选择会话";
  const dock = useRef<HTMLElement>(null);
  const begin = (quick: boolean) => {
    if (!selection) return;
    const { x, y, ...ref } = selection;
    const note = { ...ref, id: crypto.randomUUID(), source: state.source, comment: "", included: true };
    setSelection(null);
    if (quick) {
      shelf.put(note); show(true);
      requestAnimationFrame(() => dock.current?.querySelector("textarea")?.focus());
    } else edit(note);
  };
  const save = (review: boolean) => {
    if (!editor?.quote.trim() || !ready) return;
    shelf.put(editor);
    edit(null);
    if (review && !active) show(true);
  };
  const ball = !active && !shown && !editor && (leader || notes.length > 0);
  return createPortal(<>
    {ball && <button className="ld-ball" data-no-annotation="" aria-label={"打开 Leader " + title}
      title={topicName + " · " + title} onClick={() => show(true)}>
      <Flag filled/>{!!notes.length && <span>{notes.length}</span>}
    </button>}
    {shown && <aside ref={dock} className="wb wb-page ld-panel" data-no-annotation="" aria-label="Leader 聊天">
      <div className="ld-header">
        <Flag filled/><div className="ld-name"><strong>Leader · {title}</strong>
          <small>{topicName}{status && " · " + status}</small></div>
        <button className="db-btn db-btn-ghost sm" onClick={visit} title="返回完整会话">进入会话 ↗</button>
        <button className="db-icon-btn" aria-label="收起 Leader" onClick={() => show(false)}><CloseIcon size={17}/></button>
      </div>
      <div className="wb-layout">
        {leader ? children : <>
          <div className="ld-empty"><p>已在本课题保存批注。请先创建或恢复一个 AI 会话。</p>
            <button className="db-btn" onClick={visit}>前往会话</button></div>
          <Batch state={state}/>
        </>}
      </div>
    </aside>}
    {!active && selection && !editor && <div className="ld-picker" data-annotation-menu="" data-no-annotation=""
      style={{left: Math.max(8,Math.min(innerWidth-217, selection.x-100)), top: Math.max(8, Math.min(innerHeight-54, selection.y+7))}}>
      <button disabled={!ready} onClick={() => begin(false)}>＋ 添加批注</button>
      <button disabled={!ready} onClick={() => begin(true)}><Flag/> 问 Leader</button>
    </div>}
    {editor && <form data-annotation-menu="" data-no-annotation="" className="ld-editor"
      onSubmit={e => { e.preventDefault(); save(false); }}>
      <div className="ld-bar"><strong>阅读批注</strong><span>{title}</span></div>
      <small title={sourceOf(editor)}>{sourceOf(editor)}</small>
      <textarea className="ld-quote" aria-label="引用原文" rows={3} value={editor.quote} required
        onChange={e => edit({...editor, quote:e.target.value})}/>
      <textarea autoFocus rows={3} placeholder="写下问题或修改意见…" aria-label="批注内容" value={editor.comment}
        onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) save(false); }}
        onChange={e => edit({...editor, comment: e.target.value})}/>
      <div className="ld-actions">
        <button type="button" className="db-btn db-btn-ghost" onClick={() => edit(null)}>取消</button>
        <button type="submit" className="db-btn">保存批注</button>
        <button type="button" className="db-btn db-btn-primary" onClick={() => save(true)}>保存并查看</button>
      </div>
    </form>}
  </>, document.body);
}
