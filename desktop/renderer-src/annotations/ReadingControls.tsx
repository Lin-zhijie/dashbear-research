import { isImeKey } from "../ime.js";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { extractClipboardImages, sourceOf, type Note, type NoteImage } from "./model.js";

export function NoteImageStrip({
  images,
  onRemove,
}: {
  images?: NoteImage[];
  onRemove?: (id: string) => void;
}) {
  const [urls, setUrls] = useState<Array<{ id: string; name: string; url: string }>>([]);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  useEffect(() => {
    if (!images?.length) {
      setUrls([]);
      setPreviewIdx(null);
      return;
    }
    const created = images.map((img) => ({
      id: img.id,
      name: img.name || "截图.png",
      url: URL.createObjectURL(new Blob([Uint8Array.from(img.bytes)], { type: img.mime || "image/png" })),
    }));
    setUrls(created);
    setPreviewIdx((prev) => (prev !== null && prev >= created.length ? created.length - 1 : prev));
    return () => {
      for (const item of created) URL.revokeObjectURL(item.url);
    };
  }, [images]);

  useEffect(() => {
    if (previewIdx === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setPreviewIdx(null);
      } else if (e.key === "ArrowLeft" && urls.length > 1) {
        e.preventDefault();
        setPreviewIdx((idx) => (idx === null ? null : (idx - 1 + urls.length) % urls.length));
      } else if (e.key === "ArrowRight" && urls.length > 1) {
        e.preventDefault();
        setPreviewIdx((idx) => (idx === null ? null : (idx + 1) % urls.length));
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [previewIdx, urls.length]);

  if (!urls.length) return null;
  const active = previewIdx !== null ? urls[previewIdx] : undefined;
  return (
    <>
      <div className={onRemove ? "ld-ed-images" : "ld-note-images"} data-testid="annotation-images">
        {urls.map((item, idx) => (
          <div className="ld-ed-thumb" key={item.id} title={`${item.name}（点击查看大图）`}>
            <button
              type="button"
              className="ld-ed-thumb-open"
              aria-label={`查看大图 ${item.name}`}
              onClick={() => setPreviewIdx(idx)}
            >
              <img src={item.url} alt={item.name} />
            </button>
            {onRemove && (
              <button
                type="button"
                className="ld-ed-thumb-rm"
                aria-label={`移除图片 ${item.name}`}
                title="移除图片"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(item.id);
                }}
              >
                ×
              </button>
            )}
          </div>
        ))}
      </div>
      {active &&
        createPortal(
          <div
            className="ld-img-lightbox"
            data-annotation-menu=""
            data-no-annotation=""
            role="dialog"
            aria-modal="true"
            aria-label={active.name}
            onClick={() => setPreviewIdx(null)}
          >
            <div className="ld-img-lightbox-bar" onClick={(e) => e.stopPropagation()}>
              <span title={active.name}>
                {active.name}
                {urls.length > 1 ? ` · ${(previewIdx ?? 0) + 1} / ${urls.length}` : ""}
              </span>
              <button
                type="button"
                className="ld-img-lightbox-close"
                aria-label="关闭预览"
                title="关闭 (Esc)"
                onClick={() => setPreviewIdx(null)}
              >
                ×
              </button>
            </div>
            <div className="ld-img-lightbox-stage">
              {urls.length > 1 && (
                <button
                  type="button"
                  className="ld-img-lightbox-nav is-prev"
                  aria-label="上一张"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPreviewIdx((idx) => (idx === null ? 0 : (idx - 1 + urls.length) % urls.length));
                  }}
                >
                  ‹
                </button>
              )}
              <img
                src={active.url}
                alt={active.name}
                onClick={(e) => e.stopPropagation()}
              />
              {urls.length > 1 && (
                <button
                  type="button"
                  className="ld-img-lightbox-nav is-next"
                  aria-label="下一张"
                  onClick={(e) => {
                    e.stopPropagation();
                    setPreviewIdx((idx) => (idx === null ? 0 : (idx + 1) % urls.length));
                  }}
                >
                  ›
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

export interface Anchor {
  x: number; top: number; right: number; bottom: number; range?: Range | undefined;
}
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(n, hi));

function compactQuote(quote: string) {
  const flat = quote.replace(/\s+/g, " ").trim();
  return flat.length > 44 ? flat.slice(0, 43) + "…" : flat;
}

export function AnnotationBox({ note, anchor, number, existing, change, save, cancel }: {
  note: Note;
  anchor: Anchor | undefined;
  number: number;
  existing?: boolean;
  change: (note: Note) => void;
  save: () => void;
  cancel: () => void;
}) {
  const box = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef(note);
  noteRef.current = note;
  const [details, setDetails] = useState(false);
  const [pasteError, setPasteError] = useState("");
  const [origin] = useState(() => {
    if (anchor) return anchor;
    const width = typeof window !== "undefined" ? window.innerWidth : 1024;
    const height = typeof window !== "undefined" ? window.innerHeight : 768;
    const rect = typeof document !== "undefined" ? document.activeElement?.getBoundingClientRect() : undefined;
    return rect?.width && rect.width < width ? {
      x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom, right: rect.right,
    } : { x: width / 2, top: height / 2, bottom: height / 2, right: width / 2 };
  });
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    const node = box.current!;
    function place() {
      const rect = origin.range?.startContainer.isConnected && origin.range.getBoundingClientRect();
      const at = rect && rect.width
        ? { x: rect.left + rect.width / 2, top: rect.top, bottom: rect.bottom, right: rect.right }
        : origin;
      const w = node.offsetWidth, h = node.offsetHeight;
      const above = at.top - h - 12;
      const placeAbove = above > 46;
      const x = clamp(at.x - w / 2, 12, innerWidth - w - 12);
      const y = clamp(placeAbove ? above : at.bottom + 12, 46, innerHeight - h - 12);
      node.style.left = x + "px";
      node.style.top = y + "px";
      node.dataset.placement = placeAbove ? "above" : "below";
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
    node.style.height = Math.min(132, Math.max(24, node.scrollHeight)) + "px";
  }, [note.comment]);

  const source = sourceOf(note);
  const preview = compactQuote(note.quote);

  async function addPastedImages(files: File[]) {
    if (!files.length) return;
    setPasteError("");
    const added: NoteImage[] = [];
    for (const file of files) {
      if (!file.size) {
        setPasteError("粘贴的图片为空，无法添加");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      added.push({
        id: crypto.randomUUID(),
        name: file.name || "截图.png",
        mime: file.type || "image/png",
        bytes,
      });
    }
    const latest = noteRef.current;
    change({ ...latest, images: [...(latest.images ?? []), ...added] });
  }

  function handlePaste(e: React.ClipboardEvent) {
    const pastedImages = extractClipboardImages(e.clipboardData);
    if (!pastedImages.length) return;
    e.preventDefault();
    const mixedText = e.clipboardData?.getData("text/plain");
    if (mixedText && e.target === input.current && input.current) {
      const el = input.current;
      const start = el.selectionStart ?? noteRef.current.comment.length;
      const end = el.selectionEnd ?? start;
      const nextComment =
        noteRef.current.comment.slice(0, start) + mixedText + noteRef.current.comment.slice(end);
      const nextNote = { ...noteRef.current, comment: nextComment };
      noteRef.current = nextNote;
      change(nextNote);
    }
    void addPastedImages(pastedImages);
  }

  function removeImage(id: string) {
    setPasteError("");
    const remaining = (noteRef.current.images ?? []).filter((img) => img.id !== id);
    change({ ...noteRef.current, images: remaining.length ? remaining : undefined });
  }

  return (
    <form
      ref={box}
      data-annotation-menu=""
      data-no-annotation=""
      className="ld-editor"
      onPaste={handlePaste}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="ld-ed-head">
        <span className="ld-ed-badge">批注 {number}</span>
        <button
          type="button"
          className="ld-ed-quote-btn"
          title={(source ? source + " · " : "") + "点击查看或编辑引用原文"}
          aria-label="查看引用"
          aria-expanded={details}
          onClick={() => setDetails(!details)}
        >
          <span className="ld-ed-quote-preview">“{preview || source || "引用选文"}”</span>
          <svg
            className={`ld-ed-chevron${details ? " is-open" : ""}`}
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m4.5 6 3.5 4 3.5-4" />
          </svg>
        </button>
        <button
          type="button"
          aria-label="取消批注"
          title="取消 (Esc)"
          onClick={cancel}
          className="ld-dismiss"
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
            aria-hidden="true"
          >
            <path d="m4 4 8 8m0-8-8 8" />
          </svg>
        </button>
      </div>
      {details && (
        <div className="ld-edit-reference">
          {source && <small title={source}>{source}</small>}
          <textarea
            rows={3}
            aria-label="引用原文"
            value={note.quote}
            onChange={(e) => change({ ...note, quote: e.target.value })}
          />
        </div>
      )}
      <div className="ld-ed-body">
        <textarea
          ref={input}
          rows={1}
          placeholder="写下批注或追问，支持 Ctrl+V 粘贴图片…"
          aria-label="批注内容"
          value={note.comment}
          onKeyDown={(e) => {
            if (isImeKey(e)) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              save();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              cancel();
            }
          }}
          onChange={(e) => change({ ...note, comment: e.target.value })}
        />
        <NoteImageStrip images={note.images} onRemove={removeImage} />
        {pasteError && <div className="ld-ed-error" role="alert">{pasteError}</div>}
      </div>
      <div className="ld-ed-foot">
        <span className="ld-ed-hint">
          <kbd>Enter</kbd> {existing ? "保存" : "加入"} · <kbd>Ctrl+V</kbd> 贴图
        </span>
        <div className="ld-ed-actions">
          <button type="button" className="ld-ed-cancel" onClick={cancel}>
            取消
          </button>
          <button
            type="submit"
            aria-label="保存批注"
            title={existing ? "保存批注 (Enter)" : "加入批注 (Enter) · Shift+Enter 换行"}
            className="ld-check"
            disabled={!note.quote.trim()}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 16 16"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              aria-hidden="true"
            >
              <path d="m3 8.5 3.2 3.2L13 4.8" />
            </svg>
            <span>{existing ? "保存" : "加入"}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
