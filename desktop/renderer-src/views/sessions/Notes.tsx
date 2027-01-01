import { isImeKey } from "../../ime.js";
import { extractClipboardImages } from "../../annotations/model.js";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatNote, NoteTarget, ChatScope } from "../../chat-types.js";

const chat = window.dashbear.chat;
// Markdown 会隐藏部分原文。只有可见文本与原文的出现次数一致，才按次序映射重复选文。
// 跨格式或歧义选文改由用户在原文中确认范围，绝不猜第一处。
function rawOffset(raw: string, pos: number) {
  let i = 0;
  while (i < raw.length && pos-- > 0) {
    if (raw[i] === "\r" && raw[i + 1] === "\n") i++;
    i++;
  }
  return i;
}
function offsets(text: string, part: string) {
  const out: number[] = [];
  if (part) for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) out.push(at);
  return out;
}
function visible(root: Element) {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode())
    if (!walker.currentNode.parentElement?.closest("button,.bc-codebar,.db-md-code-bar,[data-no-annotation]"))
      nodes.push(walker.currentNode as Text);
  return { nodes, value: nodes.map((n) => n.data).join("") };
}
export function selectionStart(root: Element | null, raw: string, sel: Selection | null) {
  if (!root || !sel?.rangeCount) return;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
  const part = range.toString();
  if (!part.trim()) return;
  const { nodes, value } = visible(root);
  const shown = offsets(value, part),
    source = offsets(raw, part);
  if (source.length === 1 && shown.length === 1) return source[0];
  if (source.length !== shown.length) return -1;
  let pos = 0;
  for (const n of nodes) {
    if (n === range.startContainer) return source[shown.indexOf(pos + range.startOffset)] ?? -1;
    pos += n.length;
  }
  return -1;
}
// 利用原有历史分页完成消息定位，再恢复跨文本节点的选区。
export function revealSelection(el: HTMLElement, raw: string, note: ChatNote) {
  if (note.kind === "image") {
    const source = el.querySelector<HTMLButtonElement>('[data-file-id="' + CSS.escape(note.source.id) + '"]');
    source?.focus({ preventScroll: true });
    source?.scrollIntoView({ block: "nearest" });
    return;
  }
  const root = el.querySelector("[data-note-body]");
  if (!root) return;
  const { nodes, value } = visible(root),
    source = offsets(raw, note.text),
    shown = offsets(value, note.text);
  const begin = shown[source.indexOf(note.start)];
  if (begin === undefined || shown.length !== source.length) {
    // 排版抹掉了 Markdown 语法或链接目标，直接展示锚点两侧原始文本。
    // 对话框随来源行卸载，原文作为文本节点插入，避免解释其中的标记。
    if (raw.slice(note.start, note.start + note.text.length) !== note.text) return;
    const modal = document.createElement("dialog"),
      pre = document.createElement("pre"),
      mark = document.createElement("mark"),
      close = document.createElement("button");
    modal.className = "bc-zoom";
    modal.setAttribute("aria-label", "批注原文");
    const end = note.start + note.text.length;
    mark.textContent = note.text;
    pre.append(raw.slice(Math.max(0, note.start - 100), note.start), mark, raw.slice(end, end + 100));
    close.textContent = "关闭原文";
    close.onclick = () => modal.close();
    modal.onclose = () => modal.remove();
    modal.append(pre, close);
    el.append(modal);
    modal.showModal();
    return;
  }
  let pos = 0;
  const range = document.createRange();
  for (const n of nodes) {
    const end = pos + n.length;
    if (pos <= begin && begin < end) range.setStart(n, begin - pos);
    if (pos < begin + note.text.length && end >= begin + note.text.length) {
      range.setEnd(n, begin + note.text.length - pos);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      const pane = el.closest(".bc-scroller, .ct-dispatch-scroll");
      if (pane)
        pane.scrollTop +=
          range.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
      return;
    }
    pos = end;
  }
}
export type NoteEdit = {
  anchor?: { x: number; y: number };
  target: NoteTarget;
  index?: number;
  raw?: string;
};
// 只画在单独画布上。预览画布与最终 PNG 共用像素，原件始终只读。
type PictureTarget = Extract<NoteTarget, { kind: "image" }>;
function point(e: React.PointerEvent<HTMLCanvasElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
}
function markAt(
  source: PictureTarget,
  from: { x: number; y: number },
  e: React.PointerEvent<HTMLCanvasElement>,
): PictureTarget {
  const to = point(e),
    rect = e.currentTarget.getBoundingClientRect();
  const width = Math.abs(to.x - from.x),
    height = Math.abs(to.y - from.y);
  if (width * rect.width < 5 || height * rect.height < 5) return { ...source, ...to, box: undefined };
  return { ...source, x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), box: { width, height } };
}
function paint(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  { x, y, box }: PictureTarget,
  num: string,
) {
  const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const c = canvas.getContext("2d")!;
  c.drawImage(image, 0, 0, canvas.width, canvas.height);
  if (x < 0) return;
  const r = Math.max(2, Math.min(canvas.width, canvas.height) * 0.038);
  c.lineWidth = Math.max(1, r * 0.14);
  c.fillStyle = "#b42318";
  c.strokeStyle = "white";
  if (box) {
    c.strokeStyle = "white";
    c.lineWidth = r * 0.34;
    c.strokeRect(canvas.width * x, canvas.height * y, canvas.width * box.width, canvas.height * box.height);
    c.strokeStyle = c.fillStyle;
    c.lineWidth = r * 0.2;
    c.strokeRect(canvas.width * x, canvas.height * y, canvas.width * box.width, canvas.height * box.height);
    c.strokeStyle = "white";
    c.lineWidth = r * 0.14;
  }
  c.beginPath();
  c.arc(canvas.width * x, canvas.height * y, r, 0, Math.PI * 2);
  c.fill();
  c.stroke();
  c.fillStyle = "white";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.font = "bold " + r * 1.45 + "px sans-serif";
  c.fillText(num, canvas.width * x, canvas.height * y);
}
export function NoteEditor({
  edit,
  notes,
  scope,
  onPasteImages,
  close,
  save,
}: {
  edit: NoteEdit;
  notes: ChatNote[];
  scope: ChatScope;
  onPasteImages?: (files: File[]) => Promise<void> | void;
  close: () => void;
  save: (n: ChatNote) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  // 只记录坐标变化，画布始终从同一张核验过的原图重绘，文字编辑沿用输入框撤销。
  const past = useRef<NoteTarget[]>([]),
    future = useRef<NoteTarget[]>([]);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const previous = edit.index === undefined ? undefined : notes[edit.index];
  const [target, choose] = useState(edit.target),
    [comment, type] = useState(previous?.comment || "");
  const [image, loaded] = useState<HTMLImageElement>(),
    [error, report] = useState(""),
    [pasteNotice, setPasteNotice] = useState(""),
    [busy, lock] = useState(false);
  const num =
    previous?.kind === "image"
      ? previous.marked.name.slice(3, -4)
      : String(
          [1, 2, 3, 4, 5, 6, 7, 8].find(
            (i) => !notes.some((n) => n.kind === "image" && n.marked.name === "标记图" + i + ".png"),
          ),
        );
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // 首次添加紧随选区，编辑草稿时居中。窗口缩放后仍把操作留在可见区。
    function place() {
      if (!edit.anchor) return;
      el.style.margin = "0";
      el.style.left = Math.max(8, Math.min(edit.anchor.x, innerWidth - el.offsetWidth - 8)) + "px";
      el.style.top = Math.max(8, Math.min(edit.anchor.y + 8, innerHeight - el.offsetHeight - 8)) + "px";
    }
    place();
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
      el.close();
    };
  }, []);
  useEffect(() => {
    if (edit.target.kind !== "image") return;
    const file = edit.target.source;
    let alive = true,
      url = "";
    void chat
      .readAttachment({ ...scope, id: file.id, expectedSha256: file.sha256 ?? null })
      .then(async (bytes) => {
        if (!alive) return;
        url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: file.mime }));
        const img = new Image();
        img.src = url;
        await img.decode();
        if (alive) loaded(img);
      })
      .catch(() => {
        if (alive) report("原图不可用或未通过校验，无法添加标记。");
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, []);
  useLayoutEffect(() => {
    if (image && target.kind === "image") paint(canvas.current!, image, target, num);
  }, [image, target, num]);
  const invalid =
    target.kind === "image"
      ? !image || target.x < 0
      : target.start < 0 || !target.text.trim() || target.text.length > 8000;
  async function accept() {
    if (busy || invalid || drag.current || !comment.trim()) return;
    if (target.kind === "text") return save({ ...target, comment });
    lock(true);
    try {
      const blob = await new Promise<Blob | null>((ok) => canvas.current!.toBlob(ok, "image/png"));
      if (!blob) throw Error("无法生成标记图");
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const marked = await chat.uploadAttachment({
        ...scope,
        name: "标记图" + num + ".png",
        mime: "image/png",
        bytes,
      });
      if (dialog.current?.open) save({ ...target, comment, marked });
      else void chat.removeAttachment({ ...scope, id: marked.id }).catch(() => {});
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }
  return (
    <dialog
      className="bc-zoom bc-note-editor"
      aria-label="会话批注"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <b>{target.kind === "image" ? "标记图片 · " + target.source.name : "批注选文"}</b>
        <button disabled={busy} onClick={close}>
          取消
        </button>
      </header>
      {target.kind === "image" ? (
        <>
          <p>
            单击放置标记 {num}，拖动框选区域。
            {target.messageId ? "发送时将附上这张静态副本。" : "发送时会附上原图和标记图。"}
          </p>
          <canvas
            ref={canvas}
            aria-label="标记位置"
            hidden={!image}
            onPointerDown={(e) => {
              if (busy || e.button !== 0 || !e.isPrimary) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = point(e);
            }}
            onPointerMove={(e) => {
              if (image && drag.current && e.isPrimary)
                paint(e.currentTarget, image, markAt(target, drag.current, e), num);
            }}
            onPointerCancel={(e) => {
              drag.current = null;
              if (image) paint(e.currentTarget, image, target, num);
            }}
            onPointerUp={(e) => {
              if (!drag.current || !e.isPrimary) return;
              past.current.push(target);
              future.current = [];
              choose(markAt(target, drag.current, e));
              drag.current = null;
            }}
          />
          <button
            disabled={busy || !past.current.length}
            onClick={() => {
              future.current.push(target);
              choose(past.current.pop()!);
            }}
          >
            撤销标记
          </button>
          <button
            disabled={busy || !future.current.length}
            onClick={() => {
              past.current.push(target);
              choose(future.current.pop()!);
            }}
          >
            重做
          </button>
        </>
      ) : (
        <>
          {edit.raw !== undefined && (
            <>
              <p>排版后的选区无法唯一对应，请在原文中重新选择。</p>
              <textarea
                aria-label="消息原文"
                readOnly
                value={edit.raw}
                onSelect={(e) => {
                  const t = e.currentTarget;
                  choose({
                    ...target,
                    // textarea 把 CRLF 映射为单个换行，存储偏移仍以消息原文为准。
                    start: rawOffset(edit.raw!, t.selectionStart),
                    text: edit.raw!.slice(
                      rawOffset(edit.raw!, t.selectionStart),
                      rawOffset(edit.raw!, t.selectionEnd),
                    ),
                  });
                }}
              />
            </>
          )}
          {target.start >= 0 && <blockquote>{target.text}</blockquote>}
          {target.text.length > 8000 && <p>选文最多 8000 字符</p>}
        </>
      )}
      <textarea
        autoFocus
        disabled={busy}
        aria-label="批注意见"
        placeholder="写下你的意见，支持 Ctrl+V 粘贴图片…"
        value={comment}
        maxLength={2000}
        onPaste={(e) => {
          if (!onPasteImages) return;
          const pastedImages = extractClipboardImages(e.clipboardData);
          if (!pastedImages.length) return;
          e.preventDefault();
          const mixed = e.clipboardData?.getData("text/plain");
          if (mixed) {
            const el = e.currentTarget;
            const start = el.selectionStart ?? comment.length;
            const end = el.selectionEnd ?? start;
            type(comment.slice(0, start) + mixed + comment.slice(end));
          }
          setPasteNotice(`已添加 ${pastedImages.length} 张图片到本条消息附件`);
          void onPasteImages(pastedImages);
        }}
        onKeyDown={(e) => {
          if (isImeKey(e)) return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void accept();
          }
        }}
        onChange={(e) => type(e.target.value)}
      />
      {pasteNotice && <p>{pasteNotice}</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <small>只加入本会话草稿</small>
        <button disabled={busy || invalid || !comment.trim()} onClick={() => void accept()}>
          {previous ? "保存修改" : "加入批注"}
        </button>
      </footer>
    </dialog>
  );
}
export function noteLabel(n: ChatNote) {
  return n.kind === "text"
    ? "「" + n.text + "」"
    : n.source.name +
        " · 右 " +
        (100 * n.x).toFixed(1) +
        "% 下 " +
        (100 * n.y).toFixed(1) +
        "%" +
        (n.box ? " · 框选" : "");
}
