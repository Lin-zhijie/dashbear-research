import React, { useLayoutEffect, useRef, useState } from "react";
import { sourceOf, type Note } from "./model.js";

export interface Anchor {
  x: number; top: number; right: number; bottom: number; range?: Range | undefined;
}
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));

export function usePanelSize(ref: React.RefObject<HTMLElement | null>, topic: string) {
  const key = "dashbear.leader.size." + topic;
  const [size, setSize] = useState(() => {
    try {
      const data = JSON.parse(localStorage.getItem(key) || "null");
      if (Number.isFinite(data?.width) && Number.isFinite(data.height))
        return { width: Number(data.width), height: Number(data.height) };
    } catch { /* Auto size when the preference is unavailable. */ }
    return undefined;
  });
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const persist = () => {
    if (!drag.current || !ref.current) return;
    drag.current = null;
    const {width, height} = ref.current.getBoundingClientRect();
    setSize({width, height});
    try { localStorage.setItem(key, JSON.stringify({width,height})); } catch { /* In memory only. */ }
  };
  const handles = ["w","n","nw"].map(edge => <div key={edge} data-edge={edge} className="ld-resize"
    title="拖动调整大小，双击恢复默认" onDoubleClick={() => {
      setSize(undefined);
      try { localStorage.removeItem(key); } catch { /* In memory only. */ }
    }}
    onPointerDown={e => {
      if (e.button !== 0 || !ref.current) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const {width, height} = ref.current.getBoundingClientRect();
      drag.current = { x:e.clientX, y:e.clientY, w:width, h:height };
    }}
    onPointerMove={e => {
      const start = drag.current;
      if (!start || !ref.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      if (edge.includes("w")) ref.current.style.width = clamp(start.w+start.x-e.clientX, 340, innerWidth-32) + "px";
      if (edge.includes("n")) ref.current.style.height = clamp(start.h+start.y-e.clientY, 310, innerHeight-72) + "px";
    }}
    onLostPointerCapture={persist} onPointerUp={persist}/>);
  return { style:size, handles };
}

export function AnnotationBox({note, anchor, number, change, save, cancel}: {
  note: Note; anchor: Anchor | undefined; number: number;
  change: (note: Note) => void; save: () => void; cancel: () => void;
}) {
  const box = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [details, setDetails] = useState(false);
  const [origin] = useState(() => {
    const rect = document.activeElement?.getBoundingClientRect();
    return anchor ?? (rect?.width && rect.width < innerWidth ? {
      x:rect.left+rect.width/2, top:rect.top, bottom:rect.bottom, right:rect.right
    } : {x:innerWidth/2,top:innerHeight/2,bottom:innerHeight/2,right:innerWidth/2});
  });
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll:true });
    const node = box.current!;
    function place() {
      const rect = origin.range?.startContainer.isConnected && origin.range.getBoundingClientRect();
      const at = rect && rect.width ? { x:rect.left+rect.width/2, top:rect.top, bottom:rect.bottom, right:rect.right } : origin;
      const w = node.offsetWidth, h = node.offsetHeight;
      const top = at.top - h - 14;
      const x = clamp(at.x - w/2, 12, innerWidth - w - 12);
      const y = clamp(top > 46 ? top : at.bottom + 16, 46, innerHeight - h - 12);
      node.style.left = x + "px";
      node.style.top = y + "px";
      node.style.setProperty("--pin-x", clamp(at.right-x-8, 21, innerWidth-20-x) + "px");
      node.style.setProperty("--pin-y", (top > 46 ? h-6 : -19) + "px");
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [origin]);
  useLayoutEffect(() => {
    const node = input.current!;
    node.style.height = "0px";
    node.style.height = Math.min(130,node.scrollHeight) + "px";
  }, [note.comment]);
  return <form ref={box} data-annotation-menu="" data-no-annotation="" className="ld-editor"
    onSubmit={e => { e.preventDefault(); save(); }}>
    <button type="button" title={sourceOf(note) + " · 查看引用"} aria-label="查看引用" aria-expanded={details}
      className="ld-pin" onClick={() => setDetails(!details)}>{number}</button>
    {details && <div className="ld-edit-reference">
      <small title={sourceOf(note)}>{sourceOf(note)}</small>
      <textarea rows={3} aria-label="引用原文" value={note.quote} onChange={e => change({...note,quote:e.target.value})}/>
    </div>}
    <div className="ld-input">
      <textarea ref={input} rows={1} placeholder="添加可选评论…" aria-label="批注内容" value={note.comment}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); }
          if (e.key === "Escape") { e.preventDefault(); cancel(); }
        }}
        onChange={e => change({...note,comment:e.target.value})}/>
      <button type="button" aria-label="取消批注" title="取消 (Esc)" onClick={cancel} className="ld-dismiss">
        <svg width="15" height="15" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.4" fill="none"><path d="m4 4 8 8m0-8-8 8"/></svg>
      </button>
      <button type="submit" aria-label="保存批注" title="保存 (Enter) · Shift+Enter 换行" className="ld-check" disabled={!note.quote.trim()}>
        <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" fill="none"><path d="m3 8 3 3 7-7"/></svg>
      </button>
    </div>
  </form>;
}
