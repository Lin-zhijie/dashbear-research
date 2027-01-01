import { useWindows, windows, winKey } from "../../windows/manager.js";
import { isImeKey } from "../../ime.js";
import { RoleActions } from "./RoleActions.js";
import { RoleIcon } from "../RoleUI.js";
import { ChildTasks, TaskContext } from "./ChildTasks.js";
import { noteLabel } from "./Notes.js";
import { parseAnnotations } from "../../annotations/model.js";
import type { ChatNote } from "../../chat-types.js";
import { useHistory } from "./useHistory.js";
import { RevealHistoryContext } from "./SessionSurface.js";
import React, { useState, useEffect, useLayoutEffect, useRef, memo } from "react";
import {
  ArrowDownIcon,
  ChevronRightIcon,
  CloseIcon,
  ActivityIcon,
} from "../../icons.js";
import type { ChatMessage, ChatSnapshot, ChatScope, ChatAttachment, Quote } from "../../chat-types.js";
import { useConversationFeed } from "../conversation/ConversationFeed.js";
import { acceptedInput, dispatchPreview, DispatchWait } from "./DispatchWait.js";
import { isDispatchDetail } from "../conversation/work.js";
import { MessageActions, type Insert } from "./MessageActions.js";
import { providers, scopeOf, turns, replyGroup, branchName } from "./logic.js";
import { cachedPdfThumbnail, renderPdfThumbnail } from "./pdfThumbnail.js";
import { MessageTurnRail } from "./MessageTurnRail.js";
import { DecisionCard } from "./DecisionCard.js";
import "./attachment-card.css";
const chat = window.dashbear.chat;

export type OptimisticSend = {
  clientOperationId: string;
  text: string;
  attachments: ChatAttachment[];
  quote?: Quote;
  notes?: ChatNote[];
  reading?: string;
  resume?: boolean;
};

export function isImageAttachment(file: ChatAttachment) {
  return /^image\/(png|jpeg|webp|gif)$/.test(file.mime);
}

function isPdfAttachment(file: ChatAttachment) {
  return file.mime === "application/pdf" || /\.pdf$/i.test(file.name);
}

type AttachmentVisual = {
  kind: "pdf" | "doc" | "data" | "code" | "archive" | "other";
  badge: string;
  typeLabel: string;
};

function classifyAttachment(file: ChatAttachment): AttachmentVisual {
  const ext = file.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() ?? "";
  if (isPdfAttachment(file)) return { kind: "pdf", badge: "PDF", typeLabel: "PDF 文档" };
  if (["md", "markdown", "txt", "rtf", "doc", "docx", "odt", "tex", "bib", "pptx", "ppt"].includes(ext)) {
    const label =
      ext === "md" || ext === "markdown"
        ? "Markdown"
        : ext === "tex" || ext === "bib"
          ? "LaTeX"
          : ext === "doc" || ext === "docx"
            ? "Word 文档"
            : ext === "pptx" || ext === "ppt"
              ? "演示文稿"
              : "文本文档";
    return { kind: "doc", badge: (ext || "DOC").slice(0, 4).toUpperCase(), typeLabel: label };
  }
  if (["csv", "tsv", "xlsx", "xls", "ods", "parquet", "json", "jsonl", "yaml", "yml", "xml"].includes(ext)) {
    return { kind: "data", badge: ext.slice(0, 4).toUpperCase(), typeLabel: "数据文件" };
  }
  if (
    [
      "py", "ts", "tsx", "js", "jsx", "cjs", "mjs", "c", "cc", "cpp", "h", "hpp",
      "rs", "go", "java", "kt", "sh", "ps1", "bat", "sql", "css", "scss", "html", "htm", "ipynb", "toml", "ini",
    ].includes(ext)
  ) {
    return { kind: "code", badge: ext.slice(0, 4).toUpperCase(), typeLabel: "代码文件" };
  }
  if (["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz"].includes(ext)) {
    return { kind: "archive", badge: ext.slice(0, 4).toUpperCase(), typeLabel: "压缩包" };
  }
  return { kind: "other", badge: (ext || "FILE").slice(0, 4).toUpperCase(), typeLabel: "文件" };
}

function formatAttachmentSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

// 仅对可见的图片按需取得缩略图。文本作为纯文本显示，任意附件只允许用户主动保存。
export function FileChip({
  scope,
  file,
  gallery,
  compact,
  remove,
  annotate,
}: {
  annotate?: (() => void) | undefined;
  scope: ChatScope;
  file: ChatAttachment;
  gallery?: ChatAttachment[] | undefined;
  compact?: boolean;
  remove?: () => void;
}) {
  const [content, set] = useState<{ url: string; text?: string; modal: boolean }>();
  const [modalContent, setModalContent] = useState<{ url: string; text?: string; fileId: string }>();
  const [saving, lock] = useState(false);
  const ticket = useRef(0);
  const modalTicket = useRef(0);
  const [error, report] = useState("");
  const [modalError, setModalError] = useState("");
  const [open, show] = useState(false);
  const [visible, observe] = useState(false);
  const chip = useRef<HTMLSpanElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const picture = isImageAttachment(file);
  const pdf = isPdfAttachment(file);
  const pdfKey = file.sha256 || `${scope.sessionId}:${file.id}`;
  const [pdfThumb, setPdfThumb] = useState<string>(() => (pdf ? cachedPdfThumbnail(pdfKey) || "" : ""));
  const items = picture && gallery && gallery.length > 0 ? gallery : [file];
  const initialIndex = Math.max(0, items.findIndex((item) => item.id === file.id));
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const activeFile = open ? (items[activeIndex] || file) : file;
  const activePicture = isImageAttachment(activeFile);
  const textFile =
    /^text\/|^application\/json/.test(file.mime) || /\.(md|txt|csv|log|json)$/i.test(file.name);
  useEffect(() => {
    if (!picture && !pdf) return;
    if (typeof IntersectionObserver === "undefined") {
      observe(true);
      return;
    }
    const watcher = new IntersectionObserver(([entry]) => observe(entry.isIntersecting));
    if (chip.current) watcher.observe(chip.current);
    return () => watcher.disconnect();
  }, [picture, pdf]);
  // PDF 附件可见时异步生成首页缩略图，失败静默保留矢量纸页缩略图。
  useEffect(() => {
    if (!pdf || !visible) return;
    const hit = cachedPdfThumbnail(pdfKey);
    if (hit) {
      setPdfThumb(hit);
      return;
    }
    let alive = true;
    void read(file)
      .then((bytes) => (alive ? renderPdfThumbnail(Uint8Array.from(bytes), pdfKey) : ""))
      .then((url) => {
        if (alive && url) setPdfThumb(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [pdf, visible, pdfKey, scope.topicId, scope.sessionId, file.id, file.sha256]);
  // 缩略图、弹窗与另存分别按需核验。旧消息缺少摘要时显式传空，不以当前索引推断原件。
  function read(target: ChatAttachment = file) {
    return chat.readAttachment({ ...scope, id: target.id, expectedSha256: target.sha256 ?? null });
  }
  function errorText(e: unknown) {
    const reason = String(e);
    return reason.includes("附件未验证")
      ? "附件未验证 · 缺少原始摘要，无法预览或另存"
      : reason.includes("附件校验失败")
        ? "附件校验失败 · 本机副本与原件不一致，已停止预览和另存"
        : "附件不可用 · 本机副本缺失、已变化或没有读取权限";
  }
  function unavailable(e: unknown) {
    set(undefined);
    report(errorText(e));
  }
  const needed = (picture && visible) || open;
  useEffect(() => {
    if (!needed) return;
    const request = ++ticket.current;
    let url = "";
    report("");
    lock(false);
    void read(file)
      .then((bytes) => {
        if (request !== ticket.current) return;
        // 非图片只展示纯文本，绝不执行附件中的标记。
        if (picture) url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: file.mime }));
        set({
          modal: open,
          url,
          text: textFile && !picture ? new TextDecoder().decode(bytes.slice(0, 65536)) : undefined,
        });
      })
      .catch((e) => {
        if (request === ticket.current) unavailable(e);
      });
    return () => {
      ++ticket.current;
      if (url) URL.revokeObjectURL(url);
      set(undefined);
    };
  }, [scope.topicId, scope.sessionId, file.id, file.sha256, needed, open]);

  // 灯箱切换到画廊其他图片时，按需读取当前激活图片。
  useEffect(() => {
    if (!open) {
      setModalContent(undefined);
      setModalError("");
      return;
    }
    if (activeFile.id === file.id) {
      setModalContent(undefined);
      setModalError("");
      return;
    }
    const req = ++modalTicket.current;
    let url = "";
    setModalError("");
    void read(activeFile)
      .then((bytes) => {
        if (req !== modalTicket.current) return;
        if (activePicture) {
          url = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: activeFile.mime }));
        }
        setModalContent({ url, fileId: activeFile.id });
      })
      .catch((e) => {
        if (req === modalTicket.current) {
          setModalContent(undefined);
          setModalError(errorText(e));
        }
      });
    return () => {
      ++modalTicket.current;
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, activeFile.id, activeFile.sha256, scope.topicId, scope.sessionId]);

  const stepGallery = (delta: -1 | 1) => {
    if (items.length <= 1) return;
    setActiveIndex((prev) => (prev + delta + items.length) % items.length);
  };

  async function saveCopy() {
    if (saving) return;
    const request = ticket.current;
    lock(true);
    try {
      // 即便在预览后磁盘副本变化，也只下载本次核验通过的字节。
      const bytes = await read(activeFile);
      if (request !== ticket.current || !dialog.current?.open) return;
      const a = document.createElement("a");
      a.download = activeFile.name;
      a.href = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: "application/octet-stream" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      if (request === ticket.current) {
        if (activeFile.id === file.id) unavailable(e);
        else setModalError(errorText(e));
      }
    } finally {
      if (request === ticket.current) lock(false);
    }
  }
  const activeUrl = activeFile.id === file.id ? content?.url : modalContent?.fileId === activeFile.id ? modalContent.url : undefined;
  const activeErr = activeFile.id === file.id ? error : modalError;
  const activeReady = activeFile.id === file.id ? !!content?.modal : modalContent?.fileId === activeFile.id;

  const openModal = () => {
    setActiveIndex(initialIndex);
    show(true);
    dialog.current?.showModal();
  };

  const lightbox = (
    <dialog
      ref={dialog}
      className="bc-zoom"
      aria-label={activeFile.name}
      onClose={() => show(false)}
      onKeyDown={(e) => {
        if (items.length > 1 && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
          e.preventDefault();
          stepGallery(e.key === "ArrowLeft" ? -1 : 1);
        }
      }}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close();
      }}
    >
      <header>
        <b>{activeFile.name}</b>
        {items.length > 1 && (
          <span className="bc-zoom-counter">
            {activeIndex + 1} / {items.length}
          </span>
        )}
        <span>{activeFile.size.toLocaleString()} B</span>
        {activeReady && activePicture && !activeErr && annotate && activeFile.id === file.id && (
          <button
            className="bc-save-copy"
            onClick={() => {
              dialog.current?.close();
              annotate();
            }}
          >
            标记图片
          </button>
        )}
        {activeReady && (
          <button className="bc-save-copy" disabled={saving} onClick={() => void saveCopy()}>
            {saving ? "核验中…" : "另存为"}
          </button>
        )}
        <button aria-label="关闭预览" onClick={() => dialog.current?.close()}>
          <CloseIcon />
        </button>
      </header>
      <div className="bc-zoom-stage">
        {items.length > 1 && (
          <button
            type="button"
            className="bc-zoom-nav is-prev"
            aria-label="上一张"
            title="上一张 (←)"
            onClick={(e) => {
              e.stopPropagation();
              stepGallery(-1);
            }}
          >
            ‹
          </button>
        )}
        {activeErr ? (
          <p role="alert">{activeErr}</p>
        ) : !activeReady ? (
          <p>正在读取本机附件…</p>
        ) : activePicture && activeUrl ? (
          <img src={activeUrl} alt={activeFile.name} onClick={() => dialog.current?.close()} />
        ) : activeFile.id === file.id && content?.text !== undefined ? (
          <pre>
            {content.text}
            {file.size > 65536 && "\n…仅显示前 64 KiB"}
          </pre>
        ) : (
          <p>此类型不支持内嵌预览，可另存后用本机应用打开。</p>
        )}
        {items.length > 1 && (
          <button
            type="button"
            className="bc-zoom-nav is-next"
            aria-label="下一张"
            title="下一张 (→)"
            onClick={(e) => {
              e.stopPropagation();
              stepGallery(1);
            }}
          >
            ›
          </button>
        )}
      </div>
    </dialog>
  );

  // 图片统一以干净缩略图呈现，不再展示冗余的 image.png 文件名。
  if (picture) {
    return (
      <span className={`bc-img-tile ${compact ? "is-compact" : ""}`} ref={chip} title={error || file.name}>
        <button
          type="button"
          data-file-id={file.id}
          className="bc-img-open"
          aria-label={"预览 " + file.name}
          onClick={openModal}
        >
          {content && !error ? (
            <img src={content.url} alt="" onError={() => report("图片无法解码，可另存原件")} />
          ) : (
            <span className="bc-img-placeholder">{error ? "!" : "…"}</span>
          )}
        </button>
        {remove && (
          <button
            type="button"
            className="bc-img-remove"
            aria-label={"移除 " + file.name}
            title="移除图片"
            onClick={(e) => {
              e.stopPropagation();
              remove();
            }}
          >
            <CloseIcon size={11} />
          </button>
        )}
        {lightbox}
      </span>
    );
  }

  const visual = classifyAttachment(file);
  const sizeText = formatAttachmentSize(file.size);
  const metaText = error
    ? "无法预览"
    : [visual.typeLabel, sizeText].filter(Boolean).join(" · ");
  const thumb = (
    <span
      className={`bc-file-thumb${pdfThumb ? " has-preview" : ""}`}
      aria-hidden="true"
    >
      {pdfThumb ? (
        <img className="bc-file-thumb-img" src={pdfThumb} alt="" />
      ) : (
        <span className="bc-file-thumb-lines">
          <i />
          <i />
          <i />
        </span>
      )}
      <span className="bc-file-thumb-ext">{visual.badge}</span>
    </span>
  );
  const cardBody = (
    <>
      {thumb}
      <span className="bc-file-meta">
        <span className="bc-file-name">{file.name}</span>
        {metaText && <span className="bc-file-sub">{metaText}</span>}
      </span>
    </>
  );

  return (
    <span
      className={`bc-file-card${error ? " has-error" : ""}`}
      data-file-kind={visual.kind}
      ref={chip}
      title={error ? `${file.name} · ${error}` : file.name}
    >
      {remove ? (
        <span className="bc-file-card-main">{cardBody}</span>
      ) : (
        <button
          type="button"
          data-file-id={file.id}
          className="bc-file-card-main bc-file-open"
          aria-label={"预览 " + file.name}
          onClick={openModal}
        >
          {cardBody}
        </button>
      )}
      {remove && (
        <button
          type="button"
          className="bc-file-remove"
          aria-label={"移除 " + file.name}
          title="移除附件"
          onClick={remove}
        >
          <CloseIcon size={12} />
        </button>
      )}
      {!remove && lightbox}
    </span>
  );
}

export const SessionMessage = memo(function SessionMessage({
  children,
  m,
  scope,
  insert,
  locate,
}: {
  children: React.ReactNode;
  m: ChatMessage;
  scope: ChatScope;
  insert?: (v: Insert) => void;
  locate?: (note: ChatNote) => void;
}) {
  const imageAttachments = (m.attachments || []).filter(isImageAttachment);
  const otherAttachments = (m.attachments || []).filter((f) => !isImageAttachment(f));
  const chip = (file: ChatAttachment) => (
    <FileChip
      key={file.id}
      scope={scope}
      file={file}
      gallery={isImageAttachment(file) ? imageAttachments : undefined}
      compact={imageAttachments.length > 6}
      annotate={insert && (() => {
        insert({ note: { target: { kind: "image", messageId: m.id, source: file, x: -1, y: -1 } } });
      })}
    />
  );
  if (m.type === "media")
    return (
      <div className="bc-media-grid">
        {imageAttachments.length > 0 && <div className="bc-user-img-grid is-left">{imageAttachments.map(chip)}</div>}
        {otherAttachments.length > 0 && <div className="bc-user-file-row is-left">{otherAttachments.map(chip)}</div>}
      </div>
    );
  if (m.agent) {
    const a = m.agent;
    return (
      <details className="bc-activity">
        <summary>
          <ChevronRightIcon />
          <ActivityIcon />
          <span title={a.id}>
            {a.name === "子代理" ? "" : "子代理 · "}
            {a.name} · {a.id.slice(0, 12)}
          </span>
          <small data-state={a.status}>
            {
              { running: "执行中", completed: "已完成", failed: "失败或中止", unknown: "未收到终态" }[
                a.status
              ]
            }
          </small>
        </summary>
        <div>
          执行标识 · {a.id}
          {a.taskId && <p>原生任务 · {a.taskId}</p>}
          {a.parent && <p>上级执行者 · {a.parent}</p>}
          {!!a.omitted && <p>仅保留最近 40 条摘要，已省略 {a.omitted} 条。</p>}
          {a.entries.map((line, i) => (
            <p key={i}>{line}</p>
          ))}
          {!a.entries.length && <p>上游没有提供公开详情。</p>}
        </div>
      </details>
    );
  }
  if (m.type === "user") {
    const batch = m.reading && parseAnnotations(m.reading);
    const hasMeta = !!(
      m.attachments?.length ||
      batch ||
      m.reading ||
      m.notes?.length ||
      m.quote ||
      m.omitted
    );
    const hasText = !!(m.text && m.text.trim());
    return (
      <div className="bc-user-group">
        {hasMeta && (
          <div className="bc-user-meta">
            {imageAttachments.length > 0 && (
              <div className="bc-user-img-grid">{imageAttachments.map(chip)}</div>
            )}
            {otherAttachments.length > 0 && (
              <div className="bc-user-file-row">{otherAttachments.map(chip)}</div>
            )}
            {batch ? (
              <details className="ld-sent" data-no-annotation="">
                <summary>{batch.notes.length} 条批注</summary>
                <div className="ld-sent-list">
                  {batch.notes.map((note, i) => (
                    <div className="ld-note" key={i}>
                      <small>{note.source}</small>
                      <blockquote>{note.quote}</blockquote>
                      {note.comment && <p>{note.comment}</p>}
                    </div>
                  ))}
                </div>
              </details>
            ) : m.reading && <div className="bc-user-reading">{m.reading}</div>}
            {!!m.notes?.length && (
              <details className="bc-note-batch">
                <summary>{m.notes.length} 条批注</summary>
                {m.notes.map((n, i) => (
                  <div className="bc-note-sent" key={i}>
                    {locate && <button onClick={() => locate(n.messageId ? n : { ...n, messageId: m.id })}>
                      批注 {i + 1} · 定位原消息
                    </button>}
                    {n.kind === "image" && <FileChip scope={scope} file={n.marked} />}
                    <small>{noteLabel(n)}</small>
                    <div>{n.comment}</div>
                  </div>
                ))}
              </details>
            )}
            {m.quote && <blockquote className="bc-user-quote">{m.quote.text}</blockquote>}
            {m.omitted && <small>原附件或批注未带入</small>}
          </div>
        )}
        {(hasText || !hasMeta) && <div className="bc-user">{children}</div>}
      </div>
    );
  }
  return children;
});

type HistoryView = ReturnType<typeof useHistory>;

export function HistorySearch({ history }: { history: HistoryView }) {
  const { find, search, position, move, matches, looking, dismissSearch } = history;
  if (find === null) return null;
  return (
    <div className="bc-find">
      <input
        autoFocus
        maxLength={1000}
        placeholder="在会话中查找"
        value={find}
        onChange={(e) => {
          search(e.target.value);
          move(0);
        }}
        onKeyDown={(e) => {
          if (!isImeKey(e) && e.key === "Escape") dismissSearch();
          if (!isImeKey(e) && e.key === "Enter" && matches.length) move((position + 1) % matches.length);
        }}
      />
      {looking ? "查找中…" : (matches.length ? position + 1 : 0) + " / " + matches.length}
      <button
        disabled={!matches.length}
        onClick={() => move((position + matches.length - 1) % matches.length)}
      >
        ↑
      </button>
      <button disabled={!matches.length} onClick={() => move((position + 1) % matches.length)}>
        ↓
      </button>
      <button onClick={dismissSearch}>关闭</button>
    </div>
  );
}

// 普通会话和归档共用滚动边界与消息窗口。只在接近边界时请求下一页。
export function useHistoryEdges(history: HistoryView, scope: ChatScope) {
  const { page, busy, pane, follow, loadError, load } = history;
  const reader = useRef(load);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);
  const underfillRef = useRef({ sessionId: "", pages: 0 });
  useLayoutEffect(() => {
    reader.current = load;
  });
  useEffect(() => {
    const root = pane.current;
    if (!root || busy || typeof IntersectionObserver === "undefined") return;
    if (underfillRef.current.sessionId !== scope.sessionId) {
      underfillRef.current = { sessionId: scope.sessionId, pages: 0 };
    }
    const cleanups: Array<() => void> = [];
    if (page.earlier && loadError !== "before" && topSentinelRef.current) {
      let triggered = false;
      const obs = new IntersectionObserver(
        (entries) => {
          if (triggered || !entries.at(-1)?.isIntersecting) return;
          if (follow.current) {
            if (root.scrollHeight > root.clientHeight + 64 || underfillRef.current.pages >= 2) return;
            underfillRef.current.pages += 1;
          }
          triggered = true;
          void reader.current("before");
        },
        { root, rootMargin: "520px 0px 0px 0px" },
      );
      obs.observe(topSentinelRef.current);
      cleanups.push(() => obs.disconnect());
    }
    if (page.later && loadError !== "after" && bottomSentinelRef.current) {
      let triggered = false;
      const obs = new IntersectionObserver(
        (entries) => {
          if (triggered || !entries.at(-1)?.isIntersecting) return;
          triggered = true;
          void reader.current("after");
        },
        { root, rootMargin: "0px 0px 520px 0px" },
      );
      obs.observe(bottomSentinelRef.current);
      cleanups.push(() => obs.disconnect());
    }
    return () => cleanups.forEach((fn) => fn());
  }, [page.earlier, page.later, busy, loadError, scope.sessionId]);
  return { topSentinelRef, bottomSentinelRef, reader };
}

export function Timeline({
  children,
  snapshot: s,
  optimistic,
  offline = false,
  onOptimisticSettled,
  listener,
  insert,
  branch,
  jump,
  anchor,
  pendingJump,
  title,
  fail,
}: {
  children?: React.ReactNode;
  snapshot: ChatSnapshot;
  optimistic?: OptimisticSend;
  offline?: boolean;
  onOptimisticSettled?: (clientOperationId: string) => void;
  listener: Parameters<typeof useHistory>[3];
  insert: (v: Insert) => void;
  branch: (id: string) => void;
  jump: (id: string, anchor: string) => void;
  anchor?: string;
  pendingJump?: object;
  title: string;
  fail: (e: unknown) => void;
}) {
  const taskView = React.useContext(TaskContext);
  const roleActions = React.useContext(RoleActions);
  const proposals = React.useMemo(() => new Map(taskView.sessions
    .filter(item => item.proposalId && item.topicId === s.session.topicId && item.parentSessionId === s.session.sessionId)
    .map(item => [item.proposalId, item])), [taskView.sessions, s.session.topicId, s.session.sessionId]);
  const scope = React.useMemo(() => scopeOf(s.session), [s.session.sessionId]);
  useWindows();
  const owner = windows.get(winKey("session", scope.topicId, scope.sessionId))
    ?? windows.get(winKey("topic", scope.topicId)) ?? window;
  const history = useHistory(s, scope, anchor, listener, fail);
  const {
    page,
    reveal,
    pane,
    body,
    follow,
    away,
    pin,
    bottom,
    load,
    busy,
    loadError,
  } = history;
  // 队首在主 Bot 交接时可见。用户行和队列快照分帧送达时也只保留一份。
  const box = s.draft?.outbox;
  const accepted = children ? acceptedInput(box) : undefined;
  const acceptedId = accepted?.clientOperationId;
  const previousAccepted = useRef(acceptedId);
  useLayoutEffect(() => {
    const prev = previousAccepted.current;
    previousAccepted.current = acceptedId;
    if (acceptedId && acceptedId !== prev && (page.later || !follow.current)) bottom();
  }, [acceptedId]);
  const preview = React.useMemo(() =>
    accepted && !page.later && !page.messages.some(m => m.clientOperationId === acceptedId)
      ? dispatchPreview(accepted) : undefined, [accepted, page.messages, page.later]);
  const optimisticMatched =
    !!optimistic && page.messages.some((m) => m.clientOperationId === optimistic.clientOperationId);
  const showOptimistic = !!optimistic && !page.later && !optimisticMatched;
  useEffect(() => {
    if (optimisticMatched && optimistic) {
      onOptimisticSettled?.(optimistic.clientOperationId);
    }
  }, [optimisticMatched, optimistic?.clientOperationId, onOptimisticSettled]);
  const messages = React.useMemo<ChatMessage[]>(() => {
    if (preview) return [...page.messages, preview];
    if (!showOptimistic || !optimistic || optimistic.resume) return page.messages;
    const synthetic: ChatMessage = {
      id: "opt-" + optimistic.clientOperationId,
      turnId: "opt-" + optimistic.clientOperationId,
      type: "user",
      internalDispatch: false,
      text: optimistic.text,
      attachments: optimistic.attachments.length ? optimistic.attachments : undefined,
      quote: optimistic.quote,
      notes: optimistic.notes,
      reading: optimistic.reading,
      clientOperationId: optimistic.clientOperationId,
      delivery: "stored",
      createdAt: Date.now(),
    };
    return [...page.messages, synthetic];
  }, [page.messages, showOptimistic, optimistic, preview]);
  useLayoutEffect(() => {
    if (!showOptimistic) return;
    const el = pane.current;
    if (!el) return;
    suppressUnpinUntil.current = Date.now() + 600;
    pin(true);
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    const raf = requestAnimationFrame(() => {
      if (follow.current && pane.current === el) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [showOptimistic, optimistic?.clientOperationId]);
  // 保持历史行的回调稳定，流式更新时只刷新发生变化的消息。
  const { topSentinelRef, bottomSentinelRef, reader } = useHistoryEdges(history, scope);
  const suppressUnpinUntil = useRef(0);
  const userScrollUpUntil = useRef(0);
  const userPointerScrollUntil = useRef(0);
  const lastScrollTopRef = useRef(0);
  const locateNote = React.useCallback(
    (note: ChatNote) => void reader.current("around", { id: note.messageId!, note }),
    [],
  );
  const locateCrossPage = React.useCallback(
    (id: string) => void reader.current("around", { id, alignTop: true }),
    [],
  );
  const unpinView = React.useCallback(() => pin(false), []);

  const turn =
    s.session.activeTurnId ||
    s.messages
      .slice()
      .reverse()
      .find((m) => m.type === "user")?.turnId;
  const request = s.messages.find((m) => m.request?.state === "pending")?.request;
  const waiting = s.session.status === "needs_you";
  // 导航只传递一次定位意图。切入后复用活动订阅的快照，后台课题无需读取消息。
  useEffect(() => {
    if (pendingJump && waiting) void goToRequest(s.pendingAnchor);
  }, [pendingJump]);
  async function goToRequest(initial?: string) {
    try {
      const id = request?.requestId || initial || (await chat.getSnapshot(scope)).pendingAnchor;
      if (id && pane.current?.isConnected && !document.querySelector("dialog:modal"))
        await load("around", { id, focusRequest: true });
    } catch (err) {
      fail(err);
    }
  }
  useEffect(() => {
    if (!waiting) return;
    const window = owner;
    const document = owner.document;
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        isImeKey(e) ||
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.code !== "KeyJ" ||
        document.querySelector("dialog:modal") ||
        !pane.current?.offsetHeight || pane.current?.closest("[inert]")
      )
        return;
      e.preventDefault();
      void goToRequest();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [waiting, request, load, owner]);
  const groups = React.useMemo(() => turns(messages), [messages]);
  const boundary = messages
    .map((m) => !!m.boundary || (m.type === "notice" && m.text === "已清空模型上下文，以上记录仅供查阅"))
    .lastIndexOf(true);
  const source = s.session.source;
  // 已选中不能证明已看见。只有渲染完成、贴底、前台可见才确认本次水位。
  useEffect(() => {
    if (!s.session.unread || away || history.dispatchView.key) return;
    const window = owner;
    const document = owner.document;
    const seen = () => {
      if (
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        follow.current &&
        pane.current?.offsetHeight
      )
        void chat.markRead({ ...scope, seq: s.session.seq }).catch(fail);
    };
    const frame = requestAnimationFrame(seen);
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("focus", seen);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("focus", seen);
    };
  }, [s.session.seq, away, history.dispatchView.key, owner]);
  function decorate(m: ChatMessage, i: number, content: React.ReactNode) {
    const body = m.type === "user" || m.type === "media" || m.agent
      ? <SessionMessage m={m} scope={scope} {...(m !== preview && { insert })} locate={locateNote}>{content}</SessionMessage>
      : content;
    const assigned =
      m.expertProposal &&
      ((m.dispatchedSessionId && (taskView.sessions.find((x) => x.sessionId === m.dispatchedSessionId) ??
        { sessionId: m.dispatchedSessionId, title: m.expertProposal.roleId, roleIcon: s.session.roleIcon })) ||
        proposals.get(m.id));
    const canCheckLimit =
      !!s.session.serviceLimit || s.session.provider === "codex";
    if (m.type === "user" && m.synthetic === "resume") {
      return null;
    }
    if (m.type === "notice" && typeof m.text === "string" && m.text.startsWith("已按角色提交工作台工具")) {
      return null;
    }
    if (m.type !== "user" && m.type !== "assistant") {
      const isRecoveryNotice =
        m.type === "notice" &&
        (!!m.recovery || /连接已结束|连接中断|未决请求已失效/.test(m.text || ""));
      const isLatestItem = !page.later && i === messages.length - 1;
      const resumedNext = messages[i + 1]?.type === "user" && messages[i + 1]?.synthetic === "resume";
      if (isRecoveryNotice && (resumedNext || (isLatestItem && showOptimistic && optimistic?.resume))) {
        return null;
      }
      const mcodeLogin = m.recovery === "auth" && s.session.provider === "mcode";
      const recoveryLabel =
        m.recovery === "stopped"
          ? "已停止生成"
          : m.recovery === "quota"
            ? "当前线路额度受限"
            : m.recovery === "auth"
              ? "账号登录状态需要核对"
              : m.recovery === "context"
                ? "上下文接近上限"
                : m.recovery === "output"
                  ? "单轮输出已达上限"
                  : m.recovery === "invalid_request"
                    ? m.repairFailed
                      ? "重建后仍被拒绝，请检查输入和附件或稍后再试"
                      : "请求被拒，下次发送将用原模型重建上下文"
                    : "连接已中断";
      return (
        <div key={m.id} data-history={m.id}>
          {m.type === "notice" && m.decision ? (
            <DecisionCard
              scope={scope}
              decision={m.decision}
              sessionStatus={s.session.status}
              activeTurnId={s.session.activeTurnId}
              onError={fail}
            />
          ) : m.type === "notice" && m.switchDivider ? (
            <div className="bc-switch-divider" role="status">
              <span className="bc-switch-line" />
              <span className="bc-switch-pill">
                {m.switchDivider.restored
                  ? `已切回 ${m.switchDivider.toLabel} · 原线程已恢复`
                  : `${m.switchDivider.fromLabel} → ${m.switchDivider.toLabel} · 已交接上下文`}
              </span>
              <span className="bc-switch-line" />
            </div>
          ) : m.type === "notice" && m.expertProposal && !m.inherited && roleActions && (roleActions.home || s.session.residentPage) ? (
            assigned ? (
              <div className="bc-proposal is-dispatched">
                <RoleIcon icon={assigned.roleIcon || s.session.roleIcon} size={16} />
                <span className="bc-proposal-meta">
                  <small>已派发</small>
                  <strong>{assigned.title}</strong>
                  {m.dispatchedRoute?.label && (
                    <span
                      className="bc-proposal-route"
                      title={m.dispatchedRoute.fallbackReason || `执行线路：${m.dispatchedRoute.label}`}
                    >
                      {m.dispatchedRoute.label}
                      {m.dispatchedRoute.fallbackReason ? "（已回退）" : ""}
                    </span>
                  )}
                </span>
                <button className="bc-proposal-open" onClick={() => roleActions.open(assigned.sessionId)}>
                  查看 ↗
                </button>
              </div>
            ) : (
              <div className="bc-proposal">
                <RoleIcon icon={s.session.roleIcon} size={26} />
                {body}
                <button onClick={() => roleActions.create({ ...m.expertProposal, requestId: m.id })}>
                  确认并启动
                </button>
              </div>
            )
          ) : isRecoveryNotice ? (
            <div className="bc-ended-divider" role="status" title={m.text}>
              <span className="bc-switch-line" />
              <span className="bc-ended-pill">
                <span>
                  {recoveryLabel}
                  {isLatestItem && !mcodeLogin && !m.repairFailed && s.session.status === "idle" ? " · 点击右下角 ▶ 继续" : ""}
                </span>
                {isLatestItem && mcodeLogin && (
                  <button type="button" className="bc-ended-action"
                    onClick={() => window.dispatchEvent(new Event("dashbear:mcode-configure"))}>
                    前往登录
                  </button>
                )}
                {isLatestItem && m.recovery === "quota" && canCheckLimit && (
                  <button type="button" className="bc-ended-action" onClick={() => insert({ service: true })}>
                    查看限额
                  </button>
                )}
                {isLatestItem &&
                  m.recovery === "context" &&
                  s.session.nativeId &&
                  ["claude", "codex"].includes(s.session.provider) &&
                  !s.draft.text &&
                  !s.draft.attachmentIds.length &&
                  !s.draft.notes?.length &&
                  !s.draft.quote && (
                    <button type="button" className="bc-ended-action" onClick={() => insert({ append: "/compact" })}>
                      压缩上下文
                    </button>
                  )}
              </span>
              <span className="bc-switch-line" />
            </div>
          ) : (
            <>
              {body}
              {m.agent && (
                <button
                  className="bc-agent-link"
                  onClick={() => taskView.open({ sessionId: scope.sessionId, card: m.id })}
                >
                  查看子历史
                </button>
              )}
              {m.agent?.canStop &&
                m.agent.status === "running" &&
                m.agent.runId &&
                m.agent.taskId &&
                m.turnId === s.session.activeTurnId && (
                  <button
                    className="bc-agent-link"
                    disabled={m.agent.stopping}
                    onClick={() => {
                      const a = m.agent!;
                      if (window.confirm("仅停止子任务「" + a.name + "」？已执行的操作不会撤销。"))
                        void chat
                          .stopAgent({
                            ...scope,
                            agentID: a.id,
                            taskId: a.taskId!,
                            runId: a.runId!,
                            turnId: m.turnId,
                          })
                          .catch(fail);
                    }}
                  >
                    {m.agent.stopping ? "停止已请求，等待终态" : "停止此子任务"}
                  </button>
                )}
              {m.agent?.requestId && (
                <button
                  className="bc-agent-link"
                  onClick={() =>
                    void load("around", { id: m.agent!.requestId!, focusRequest: true })
                  }
                >
                  查看关联请求
                </button>
              )}
              {m.request?.agentMessageId && (
                <button
                  className="bc-agent-link"
                  onClick={() => void load("around", { id: m.request!.agentMessageId! })}
                >
                  查看执行记录
                </button>
              )}
            </>
          )}
        </div>
      );
    }
    const group = groups.get(replyGroup(m)),
      user = m.type === "user";
    const turnHasFollowup =
      user && i >= 0 &&
      messages.slice(i + 1).some((next) => next.turnId === m.turnId && next.type !== "user");
    const controls =
      i >= 0 && (user || (group?.last === m.id && !(turn === m.turnId && s.session.status !== "idle")));
    const reason =
      s.session.status !== "idle"
        ? "请先停止或等待当前轮结束"
        : i < boundary
          ? "此消息早于清空边界"
          : !user && m.settled === false
            ? "本轮未正常完成"
            : "";
    return (
      <MessageActions
        scope={scope}
        key={m.type === "user" && m.clientOperationId ? "op:" + m.clientOperationId : m.id}
        m={m}
        controls={controls && m !== preview}
        transient={m === preview}
        text={!user && controls && group ? group.text : m.text}
        first={user ? m.id : group?.first || m.id}
        reason={m.steer ? "请从开轮消息回退" : reason}
        insert={insert}
        branch={branch}
      >
        {body}
        {m === preview && accepted && box && (
          <DispatchWait scope={scope} id={accepted.clientOperationId} version={box.version}
            turnId={s.session.internalDispatchBusy ? s.session.activeTurnId : undefined}
            offline={offline} fail={fail} />
        )}
        {m.steer && (
          <small className="bc-steered">
            轮内插话 ·{" "}
            {m.delivery === "completed"
              ? "本轮已接收"
              : m.delivery === "unknown"
                ? "未确认"
                : "确认中"}
          </small>
        )}
        {m.delivery === "unknown" && !turnHasFollowup && (
          <small
            className="bc-delivery-muted"
            role="status"
            title="投递结果未收到明确回执，系统未自动重发"
          >
            发送未确认
          </small>
        )}
        {m.delivery === "superseded" && !turnHasFollowup && (
          <small
            className="bc-delivery-muted"
            role="status"
            title={
              m.mergedIntoNext
                ? "上一条尚未回复，已自动合并正文与附图随下一条一并发出"
                : "已由紧接着的新消息接续处理"
            }
          >
            {m.mergedIntoNext ? "已并入下条发送" : "已由下条接续"}
          </small>
        )}
        {m.delivery === "dismissed" && <small className="bc-delivery-muted">已取消发送</small>}
      </MessageActions>
    );
  }

  const revealHistory = React.useContext(RevealHistoryContext);
  const { feed, dock, drawer } = useConversationFeed({
    messages, session: s.session, reveal, earlier: page.earlier, later: page.later,
    scope: () => scope,
    active: m => !!m.turnId && m.turnId === s.session.activeTurnId,
    canUpgradePermission: s.session.permission !== "fullAccess",
    decorate, dispatchView: history.dispatchView,
    dispatchDock: {
      anchors: s.session.activeDispatches, tail: s.messages, reveal: revealHistory,
      locate: id => void load("around", { id }),
    },
    sessionTitle: id => taskView.sessions.find(item => item.sessionId === id)?.title,
  });
  // 浮窗在按下时就会展开。只收起详情，不把焦点还给横条，让浏览器按点击位置放置光标。
  const dismissFromComposer = drawer ? (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    if (e.defaultPrevented || e.button !== 0 || !e.currentTarget.contains(target)) return;
    // 工具按钮自行处理点击和菜单焦点，收起派工时不要把焦点移到输入框。
    if (target.closest(".bc-composer-area :is(.bc-tools, .bc-status-bar) button:enabled") && !target.closest(".bc-popup")) {
      history.dispatchView.select(undefined);
      return;
    }
    const box = target.closest(".bc-composer-area .bc-box");
    if (!box) return;
    const input = box.querySelector<HTMLTextAreaElement>(":scope > textarea");
    if (!input) return;
    if (target !== input) {
      // 只有卡片留白需要手动聚焦。
      if (e.type !== "click" || !(target === box || target.matches(".bc-tools, .bc-tools-spacer"))) return;
      input.focus({ preventScroll: true });
    }
    history.dispatchView.select(undefined);
  } : undefined;
  // 搜索留在上方，详情与消息、输入区共用同一块会话空间。
  const conversation = (
    <div className="bc-conversation" onPointerDown={dismissFromComposer} onClick={dismissFromComposer}>
      <div className="bc-stream">
        <div
          className="bc-scroller"
          ref={pane}
          onClick={history.dismissOnChatClick}
          onWheel={(e) => {
            if (e.deltaY < 0) userScrollUpUntil.current = Date.now() + 500;
          }}
          onPointerDown={(e) => {
            // 仅在点击滚动条区域或触摸滑动时视为用户手动控制滚动位置
            const el = e.currentTarget;
            const onScrollbar = e.clientX >= el.getBoundingClientRect().right - 20;
            if (onScrollbar || e.pointerType === "touch") {
              userPointerScrollUntil.current = Date.now() + 1200;
            }
          }}
          onTouchMove={() => {
            userPointerScrollUntil.current = Date.now() + 600;
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") {
              userScrollUpUntil.current = Date.now() + 500;
            }
          }}
          onClickCapture={event => {
            const trigger = (event.target as Element).closest(
              ".ct-work summary, .ct-work > button, .bc-request-record > summary, .ct-receipt > summary",
            );
            if (!trigger) return;
            const el = event.currentTarget;
            const wasNearBottom = !page.later && el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            const details = trigger.closest("details");
            const willOpen = details ? !details.open : trigger.getAttribute("aria-expanded") !== "true";
            if (!willOpen) return;
            // 展开底部最新项时保持贴底并平滑滚出展开内容；展开中间项时若底部被遮挡则做最小滚入视口。
            requestAnimationFrame(() => {
              if (pane.current !== el) return;
              if (wasNearBottom) {
                suppressUnpinUntil.current = Date.now() + 360;
                pin(true);
                el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                return;
              }
              const targetEl = details || trigger.parentElement;
              if (!targetEl) return;
              const containerRect = el.getBoundingClientRect();
              const targetRect = targetEl.getBoundingClientRect();
              const overflowBottom = targetRect.bottom - (containerRect.bottom - 16);
              if (overflowBottom > 0) {
                const maxShift = Math.max(0, targetRect.top - containerRect.top - 12);
                const shift = Math.min(overflowBottom, maxShift);
                if (shift > 0) el.scrollBy({ top: shift, behavior: "smooth" });
              }
            });
          }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const now = Date.now();
            const nearBottom = !page.later && el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            if (!nearBottom) {
              if (now < suppressUnpinUntil.current) {
                lastScrollTopRef.current = el.scrollTop;
                return;
              }
              // 已处于吸底跟随态时，内容撑高/图片加载/思考条出现也会触发 scroll 但用户并未上滚：
              // 只有检测到用户主动向上滚动或拖动滚动条才解除吸底，否则立刻贴回底部。
              const scrolledUp = el.scrollTop < lastScrollTopRef.current - 1;
              const userIntent =
                now < userPointerScrollUntil.current ||
                (now < userScrollUpUntil.current && scrolledUp);
              if (follow.current && !userIntent && !page.later) {
                el.scrollTop = el.scrollHeight;
                lastScrollTopRef.current = el.scrollTop;
                return;
              }
            }
            lastScrollTopRef.current = el.scrollTop;
            pin(nearBottom);
            if (!busy) {
              if (page.earlier && loadError !== "before" && !nearBottom && el.scrollTop < 480) {
                void reader.current("before");
              } else if (
                page.later &&
                loadError !== "after" &&
                el.scrollHeight - el.scrollTop - el.clientHeight < 480
              ) {
                void reader.current("after");
              }
            }
          }}
        >
          <div ref={body} className="bc-feed">
            {!messages.length && (
              <div className="bc-welcome">
                <div className="bc-welcome-badge">
                  <RoleIcon icon={s.session.roleIcon} size={36} />
                </div>
                <h2>{s.session.role === "home" || s.session.role === "parallel" ? title : s.session.roleName || s.session.title}</h2>
                <p>
                  {s.session.role === "home" || s.session.role === "parallel"
                    ? "告诉我目标，由课题 Bot 统筹拆解并调度合适专家并行推进。"
                    : s.session.assignment
                      ? "请核对下方派工草稿，可在顶栏「工作区」查看材料来源或切换当前任务。"
                      : "可直接开始讨论，或在顶栏「工作区」关联任务与成果目录。"}
                </p>
                {!s.session.assignment && (
                  <div className="bc-starters">
                    {[
                      {
                        title: "盘点进展",
                        desc: "梳理任务、成果与待确认事项",
                        prompt: "请盘点本课题当前进展、近期任务与待确认事项，给我一份简明清单。",
                      },
                      {
                        title: "拆解新任务",
                        desc: "对齐目标与验收标准，按需并行派工",
                        prompt: "我想推进一项新任务，请先帮我拆解方案并说明适合并行派工的部分：",
                      },
                      {
                        title: "核查证据",
                        desc: "定位关键文档、数据或代码逐项核验",
                        prompt: "请帮我核查本课题中以下文件与结论的依据是否一致：",
                      },
                    ].map((card) => (
                      <button
                        key={card.title}
                        type="button"
                        className="bc-starter-card"
                        onClick={() => insert({ append: card.prompt })}
                      >
                        <strong>{card.title}</strong>
                        <span>{card.desc}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {page.earlier && (
              <div
                ref={topSentinelRef}
                className="bc-history-sentinel"
                data-busy={busy ? "1" : "0"}
                data-error={loadError === "before" ? "1" : "0"}
              >
                {loadError === "before" ? (
                  <button
                    type="button"
                    className="bc-history-retry"
                    onClick={() => void load("before")}
                  >
                    加载更早消息失败 · 点击重试
                  </button>
                ) : busy ? (
                  <span>正在加载更早消息…</span>
                ) : null}
              </div>
            )}
            {feed}
            {!preview && (showOptimistic ||
              (s.session.status === "replying" &&
                !page.later &&
                messages[messages.length - 1]?.type === "user" &&
                !isDispatchDetail(messages[messages.length - 1]!))) && (
              <div className="bc-thinking-row" role="status" aria-live="polite">
                正在思考
              </div>
            )}
            {page.later && (
              <div
                ref={bottomSentinelRef}
                className="bc-history-sentinel"
                data-busy={busy ? "1" : "0"}
                data-error={loadError === "after" ? "1" : "0"}
              >
                {loadError === "after" ? (
                  <button
                    type="button"
                    className="bc-history-retry"
                    onClick={() => void load("after")}
                  >
                    加载较新消息失败 · 点击重试
                  </button>
                ) : busy ? (
                  <span>正在加载较新消息…</span>
                ) : null}
              </div>
            )}
          </div>
        </div>
        <MessageTurnRail
          scope={scope}
          messages={preview ? page.messages : messages}
          hasLater={page.later}
          scrollerRef={pane}
          bodyRef={body}
          onLocateCrossPage={locateCrossPage}
          onUnpin={unpinView}
        />
        {away && (
          <button
            type="button"
            className="bc-bottom"
            aria-label="回到底部"
            title="回到底部"
            onClick={bottom}
          >
            <ArrowDownIcon size={16} />
          </button>
        )}
      </div>
      {waiting && (
        <div className="bc-running">
          <button
            className="bc-go-request"
            aria-keyshortcuts="Alt+J"
            title={request?.title || "转到待答"}
            onClick={() => void goToRequest()}
          >
            <span className="bc-dot" data-state="needs_you" />
            <b>待答 · Alt J</b>
            <span>{request?.title}</span>
          </button>
        </div>
      )}
      {dock}
      {children}
      {drawer}
    </div>
  );
  return (
    <>
      {taskView.target && (
        <ChildTasks
          current={s.session}
          go={(id, anchor) => {
            if (id === scope.sessionId) void load("around", { id: anchor });
            else jump(id, anchor);
          }}
        />
      )}
      {source && (
        <button
          className="bc-source"
          title="返回来源消息"
          onClick={() => jump(s.session.parentSessionId!, source.anchor)}
        >
          ⑂ {source.aside ? "旁问 · " : source.rewind ? "回退 · " : ""}
          {branchName[source.mode]} · {source.title} / 第 {source.turn} 轮 ↗
        </button>
      )}
      <HistorySearch history={history} />
      {conversation}
    </>
  );
}
