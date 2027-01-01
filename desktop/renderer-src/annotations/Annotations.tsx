import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { watchDocumentSelection, type DocumentSelection } from "@dashbear/document-kit";
import { AnnotationBox, NoteImageStrip, type Anchor } from "./ReadingControls.js";
import { acceptSelection, parseAnnotations, sourceOf, type Note } from "./model.js";
import { useShelf } from "./store.js";
import { isImeKey } from "../ime.js";
import "./annotations.css";

export function CommentIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M5 3h10a3 3 0 013 3v6a3 3 0 01-3 3h-5l-4 2.5V15H5a3 3 0 01-3-3V6a3 3 0 013-3Z" />
      <path d="M6 7h8M6 10h5" />
    </svg>
  );
}

type Props = {
  topic: string;
  active: boolean;
  source: string;
  jump: (note: Note) => void;
  openBot: () => void;
  notify: (message: string) => void;
  children: React.ReactNode;
};
type State = ReturnType<typeof useShelf> & {
  topic: string;
  edit: (note: Note) => void;
  askWeb: (source: string, quote: string) => void;
  jump: Props["jump"];
  composerFocusSeq: number;
  takeComposerFocus: () => boolean;
  registerComposer: (mounted: boolean) => void;
};
const ReadingContext = createContext<State | null>(null);
export function useReading() {
  const state = useContext(ReadingContext);
  if (!state) throw Error("缺少课题批注上下文");
  return state;
}

// 同一课题的文件、报告和插件共用一份待发列表。进入主聊天和确认发送是两个动作。
export function ReadingAnnotations({ topic, active, source, jump, openBot, notify, children }: Props) {
  const store = useShelf(topic);
  const { shelf, ready, notes } = store;
  const [editor, edit] = useState<Note | null>(null);
  const [selection, setSelection] = useState<(DocumentSelection & { reply?: string; anchor: Anchor }) | null>(
    null,
  );
  const [anchor, place] = useState<Anchor>();
  const [composerFocusSeq, setComposerFocusSeq] = useState(0);
  const pendingFocusUntil = useRef(0);
  const composerCount = useRef(0);
  const registerComposer = useCallback((mounted: boolean) => {
    composerCount.current = Math.max(0, composerCount.current + (mounted ? 1 : -1));
  }, []);
  const requestComposerFocus = useCallback(() => {
    pendingFocusUntil.current = performance.now() + 1500;
    setComposerFocusSeq((n) => n + 1);
  }, []);
  const takeComposerFocus = useCallback(() => {
    const valid = pendingFocusUntil.current > performance.now();
    pendingFocusUntil.current = 0;
    return valid;
  }, []);
  useEffect(() => {
    setSelection(null);
    edit(null);
  }, [topic, active, source]);

  useEffect(() => {
    if (editor) return;
    const offer = (
      quote: (DocumentSelection & { top?: number; right?: number }) | null,
      element?: Element,
    ) => {
      const reply = element?.closest<HTMLElement>("[data-reply-source]")?.dataset.replySource;
      if (!acceptSelection(quote)) {
        setSelection(null);
        return;
      }
      const sel = element && document.getSelection();
      const range = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : undefined;
      const bounds = range?.getBoundingClientRect();
      const { top, right, ...ref } = quote;
      const anchor = {
        x: quote.x,
        bottom: quote.y,
        top: bounds?.top ?? top ?? quote.y - 24,
        right: bounds?.right ?? right ?? quote.x,
        range,
      };
      setSelection({ ...ref, reply: reply || "", anchor });
    };
    const stop = watchDocumentSelection(offer);
    const onPlugin = (event: Event) => {
      const data = (event as CustomEvent).detail;
      const frame = data?.frame as HTMLElement | undefined;
      if (active && data.topic === topic && frame?.matches?.("iframe,[data-plugin-surface]") &&
          frame.closest<HTMLElement>("[data-pane-page]")?.dataset.panePage === data.pageId) {
        offer(data.selection, frame);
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
  }, [topic, active, editor]);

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
    if (!editor && !selection) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeKey(event) || event.defaultPrevented) return;
      if (editor) edit(null);
      else setSelection(null);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [editor, selection]);
  useLayoutEffect(() => {
    const range = editor ? anchor?.range : selection?.anchor.range;
    if (!range || !CSS.highlights || typeof Highlight === "undefined") return;
    CSS.highlights.set("reading-quote", new Highlight(range));
    return () => {
      CSS.highlights.delete("reading-quote");
    };
  }, [editor, anchor, selection]);
  function begin(quick: boolean) {
    if (!selection || !ready) return;
    const { x, y, reply, anchor: position, ...ref } = selection;
    place(position);
    const note = { ...ref, id: crypto.randomUUID(), source: reply || source, comment: "", included: true };
    setSelection(null);
    if (quick) {
      shelf.put(note);
      requestComposerFocus();
      openBot();
    } else edit(note);
  }
  function save() {
    if (!editor?.quote.trim() || !ready) return;
    const isNew = !notes.some((n) => n.id === editor.id);
    const hasComposer = composerCount.current > 0;
    shelf.put(editor);
    edit(null);
    if (hasComposer) {
      requestComposerFocus();
    }
    if (isNew) {
      notify(
        hasComposer
          ? "批注已加入，按 Enter 可直接发送。"
          : "批注已保存，可在课题 Bot 主聊天中确认发送。",
      );
    }
  }
  return (
    <ReadingContext.Provider
      value={{
        ...store,
        topic,
        jump,
        askWeb: (source, quote) => {
          if (!ready) { notify("批注正在载入，请稍后再试"); return; }
          shelf.put({ id: crypto.randomUUID(), quote, source, comment: "", included: true });
          requestComposerFocus();
          openBot();
        },
        composerFocusSeq,
        takeComposerFocus,
        registerComposer,
        edit: (note) => {
          place(undefined);
          edit(note);
        },
      }}
    >
      {children}
      {(editor || selection) &&
        createPortal(
          <>
            {selection && !editor && (
              <div
                className="ld-picker"
                data-annotation-menu=""
                data-no-annotation=""
                onPointerDown={(e) => e.preventDefault()}
                style={{
                  left: Math.max(8, Math.min(innerWidth - 235, selection.x - 100)),
                  top:
                    selection.anchor.top > 100
                      ? selection.anchor.top - 50
                      : Math.min(innerHeight - 54, selection.y + 7),
                }}
              >
                <button disabled={!ready} onClick={() => begin(false)}>
                  <CommentIcon /> 添加批注
                </button>
                <button disabled={!ready} onClick={() => begin(true)}>
                  问课题 Bot
                </button>
              </div>
            )}
            {editor && (
              <AnnotationBox
                note={editor}
                existing={notes.some((n) => n.id === editor.id)}
                change={edit}
                cancel={() => edit(null)}
                save={save}
                number={
                  notes.some((n) => n.id === editor.id)
                    ? notes.findIndex((n) => n.id === editor.id) + 1
                    : notes.length + 1
                }
                anchor={notes.some((n) => n.id === editor.id) ? undefined : anchor}
              />
            )}
          </>,
          document.body,
        )}
    </ReadingContext.Provider>
  );
}

export function Batch({ state }: { state: State }) {
  const { notes, pending, shelf, warning, edit, jump } = state;
  const [expanded, setExpanded] = useState(false);
  const chosen = notes.filter((n) => n.included).length;
  if (!notes.length && !warning) return null;
  return (
    <div className="ld-batch" data-no-annotation="">
      {warning && <div role="alert">{warning}</div>}
      {!!notes.length && (
        <>
          <div className="ld-bar">
            <button aria-expanded={expanded} className="ld-count" onClick={() => setExpanded(!expanded)}>
              <CommentIcon /> {chosen ? chosen + " 条批注" : notes.length + " 条批注 · 暂不发送"}{" "}
              {expanded ? "⌃" : "⌄"}
            </button>
            <button
              disabled={pending}
              onClick={() => shelf.change(notes.map((n) => ({ ...n, included: chosen !== notes.length })))}
            >
              {chosen === notes.length ? "暂不附带" : "全部附带"}
            </button>
          </div>
          {expanded && (
            <div className="ld-list">
              {notes.map((note, i) => (
                <div className="ld-note" key={note.id}>
                  <div className="ld-bar">
                    <input
                      aria-label={"附带批注 " + (i + 1)}
                      type="checkbox"
                      checked={note.included}
                      disabled={pending}
                      onChange={() => shelf.put({ ...note, included: !note.included })}
                    />
                    <button
                      title={sourceOf(note)}
                      className="ld-reference"
                      disabled={!note.path}
                      onClick={() => jump(note)}
                    >
                      {sourceOf(note)}
                    </button>
                    <button disabled={pending} onClick={() => edit(note)}>
                      编辑
                    </button>
                    <button
                      disabled={pending}
                      aria-label={"移除批注 " + (i + 1)}
                      onClick={() => shelf.change(notes.filter((n) => n !== note))}
                    >
                      移除
                    </button>
                  </div>
                  <blockquote title={note.quote}>{note.quote}</blockquote>
                  {note.comment && <p>{note.comment}</p>}
                  <NoteImageStrip images={note.images} />
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function ReviewReading({
  content,
  title,
  text,
  confirm,
  cancel,
}: {
  content: Note[] | string;
  title: string;
  text: string;
  confirm: () => void;
  cancel: () => void;
}) {
  const notes = typeof content === "string"
    ? parseAnnotations(content)?.notes.map((n) => ({ ...n, images: undefined }))
    : content.map(note => ({ ...note, source: sourceOf(note) }));
  return (
    <dialog
      className="bc-confirm ld-review"
      data-no-annotation=""
      aria-label="确认发送课题批注"
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onCancel={cancel}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <h3>
        向{title === "课题 Bot" ? title : "课题 Bot「" + title + "」"}发送{notes ? " " + notes.length + " 条" : ""}批注？
      </h3>
      <section className="ld-list">
        {!notes && typeof content === "string" && <div className="ld-note"><p>{content}</p></div>}
        {notes?.map((n, index) => (
          <div className="ld-note" key={index}>
            <small>{n.source}</small>
            <blockquote>{n.quote}</blockquote>
            {n.comment && <p>{n.comment}</p>}
            <NoteImageStrip images={n.images} />
          </div>
        ))}
        {text && (
          <div className="ld-note">
            <small>补充要求</small>
            <p>{text}</p>
          </div>
        )}
      </section>
      <footer>
        <button autoFocus className="ld-cancel" onClick={cancel}>
          取消
        </button>
        <button className="ld-confirm" onClick={confirm}>
          确认发送
        </button>
      </footer>
    </dialog>
  );
}
