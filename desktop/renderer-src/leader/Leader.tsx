import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { watchDocumentSelection, type DocumentSelection } from "@dashbear/document-kit";
import { AnnotationBox, usePanelSize, type Anchor } from "./ReadingControls.js";
import { BrandMark, CloseIcon } from "../icons.js";
import type { Page } from "../views/session-pages.js";
import { acceptSelection, identity, resolveLeader, sourceOf, type Note } from "./model.js";
import { panelMemory, useShelf } from "./store.js";
import "./leader.css";

export function CommentIcon() {
  return <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
    <path d="M5 3h10a3 3 0 013 3v6a3 3 0 01-3 3h-5l-4 2.5V15H5a3 3 0 01-3-3V6a3 3 0 013-3Z"/><path d="M6 7h8M6 10h5"/>
  </svg>;
}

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
  const [selection, setSelection] = useState<(DocumentSelection & { reply?: string; anchor: Anchor }) | null>(null);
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
      setStorageWarning("本次 Bear 标记仅在当前页面有效，本机存储空间不足。");
    }
  }, [target,key,preferred]);

  useEffect(() => {
    if (active) show(false);
    setSelection(null);
    if (active) edit(null);
  }, [active,source,show]);
  useEffect(() => {
    if (editor) return;
    const offer = (quote: (DocumentSelection & { top?: number; right?: number }) | null, element?: Element) => {
      const reply = element?.closest<HTMLElement>("[data-reply-source]")?.dataset.replySource;
      if (!acceptSelection(quote)) { setSelection(null); return; }
      const sel = element && document.getSelection();
      const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : undefined;
      const bounds = range?.getBoundingClientRect();
      const { top, right, ...ref } = quote;
      const anchor = { x: quote.x, bottom: quote.y, top: bounds?.top ?? top ?? quote.y - 24, right: bounds?.right ?? right ?? quote.x, range };
      setSelection({ ...ref, reply: reply || "", anchor });
    };
    const stop = watchDocumentSelection(offer);
    const onPlugin = (event: Event) => {
      const data = (event as CustomEvent).detail;
      if (!active && data.topic === topic) {
        if (!data.selection) show(false);
        offer(data.selection);
      }
    };
    const clear = () => setSelection(null);
    window.addEventListener("dashbear:document-selection", onPlugin);
    window.addEventListener("resize", clear);
    return () => {
      stop();
      window.removeEventListener("dashbear:document-selection", onPlugin);
      window.removeEventListener("resize", clear);
    };
  }, [topic, active, editor, show]);

  // PDF page jumps and unrelated panes can deliver a pending scroll event
  // after pointerup. Dismiss only if the selected text actually moved.
  useEffect(() => {
    if (!selection) return;
    const { range, top, right } = selection.anchor;
    const moved = (event: Event) => {
      if (range && event.target instanceof Element && !event.target.contains(range.startContainer)) return;
      const rect = range?.getBoundingClientRect();
      if (!rect?.width || Math.abs(rect.top - top) > 1 || Math.abs(rect.right - right) > 1)
        setSelection(null);
    };
    document.addEventListener("scroll", moved, true);
    return () => document.removeEventListener("scroll", moved, true);
  }, [selection]);
  useEffect(() => {
    if (!(editor || selection || shown)) return;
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
          <CommentIcon/> {chosen ? chosen + " 条批注" : notes.length + " 条批注 · 暂不发送"} {expanded ? "⌃" : "⌄"}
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
export function LeaderOverlay({state, active, topicName, status, visit, children, saved}: {
  saved: () => void;
  state: LeaderState; active: boolean; topicName: string; status: string; visit: () => void; children: React.ReactNode;
}) {
  const { leader, selection, setSelection, editor, edit, shown, show, notes, shelf, ready } = state;
  const title = leader?.title ?? "选择会话";
  const panel = useRef<HTMLElement>(null);
  const dimensions = usePanelSize(panel, state.topic);
  const [anchor, place] = useState<Anchor>();
  useEffect(() => {
    if (!shown) return;
    const away = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest(".ld-panel,[data-annotation-menu],[data-leader-menu]")) show(false);
    };
    const blur = () => { if (document.activeElement instanceof HTMLIFrameElement) show(false); };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", blur);
    };
  }, [shown, show]);
  useLayoutEffect(() => {
    const range = editor ? anchor?.range : selection?.anchor.range;
    if (!range || !CSS.highlights || typeof Highlight === "undefined") return;
    CSS.highlights.set("reading-quote", new Highlight(range));
    return () => { CSS.highlights.delete("reading-quote"); };
  }, [editor, anchor, selection]);
  const reviewBatch = () => {
    if (active) visit();
    else show(true);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(
      active ? "[data-session-topic] .wb-composer textarea" : ".ld-panel .wb-composer textarea"
    )?.focus());
  };
  const begin = (quick: boolean) => {
    if (!selection) return;
    const { x, y, reply, anchor: position, ...ref } = selection;
    place(position);
    const note = { ...ref, id: crypto.randomUUID(), source: reply || state.source, comment: "", included: true };
    setSelection(null);
    if (quick) {
      shelf.put(note);
      reviewBatch();
    } else edit(note);
  };
  const save = () => {
    if (!editor?.quote.trim() || !ready) return;
    shelf.put(editor);
    edit(null);
    if (active) saved();
  };
  const bearLabel = "打开 Bear · " + title + (notes.length ? "，" + notes.length + " 条待发批注" : "");
  const ball = !active && !shown && !editor && (leader || notes.length > 0);
  return createPortal(<>
    {ball && <button className="ld-ball" data-no-annotation="" aria-label={bearLabel}
      title={topicName + " · " + bearLabel} onClick={() => show(true)}>
      <BrandMark size={30}/>{!!notes.length && <span aria-hidden="true">{notes.length > 99 ? "99+" : notes.length}</span>}
    </button>}
    {shown && <aside ref={panel} style={dimensions.style} className="wb wb-page ld-panel" aria-label="Bear 聊天">
      {dimensions.handles}
      <div className="ld-header">
        <BrandMark size={24}/><div className="ld-name"><strong>Bear · {title}</strong>
          <small>{topicName}{status && " · " + status}</small></div>
        <button className="db-btn db-btn-ghost sm" onClick={visit} title="返回完整会话">进入会话 ↗</button>
        <button className="db-icon-btn" aria-label="收起 Bear" onClick={() => show(false)}><CloseIcon size={17}/></button>
      </div>
      <div className="wb-layout">
        {leader ? children : <>
          <div className="ld-empty"><p>已在本课题保存批注。请先创建或恢复一个 AI 会话。</p>
            <button className="db-btn" onClick={visit}>前往会话</button></div>
          <Batch state={state}/>
        </>}
      </div>
    </aside>}
    {selection && !editor && <div className="ld-picker" data-annotation-menu="" data-no-annotation=""
      onPointerDown={e => e.preventDefault()}
      style={{left: Math.max(8,Math.min(innerWidth-217, selection.x-100)), top: selection.anchor.top > 100 ? selection.anchor.top-50 : Math.min(innerHeight-54, selection.y+7)}}>
      <button disabled={!ready} onClick={() => begin(false)}><CommentIcon/> 添加批注</button>
      <button disabled={!ready} onClick={() => begin(true)}><Flag/> 问 Bear</button>
    </div>}
    {editor && <AnnotationBox note={editor} change={edit} cancel={() => edit(null)} save={save}
      number={notes.some(n => n.id === editor.id) ? notes.findIndex(n => n.id === editor.id)+1 : notes.length+1}
      anchor={notes.some(n => n.id === editor.id) ? undefined : anchor}/>}
  </>, document.body);
}
