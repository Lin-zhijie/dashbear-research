// 行内按钮始终操作整条消息，只有右键菜单使用选区。
import { selectionStart, type NoteEdit } from "./Notes.js";
import React, { useRef, useState, useEffect } from "react";
import type { ChatMessage, Quote, ChatScope, BranchOffer, BranchMode } from "../../chat-types.js";
import { formatLink } from "../../links.js";
import { markdownHref } from "../../markdown.js";
import { RoleActions } from "./RoleActions.js";
import { branchName } from "./logic.js";
const paths = {
  委派专家: "M3 4l18 8-18 8 4-8z M7 12h14",
  带回主聊天草稿: "M5 9l-3 3 3 3 M2 12h12a5 5 0 0 0 0-10 M10 20h10",
  复制消息: "M8 8h12v13H8z M15 5V3H4v13h1",
  回复: "M10 5l-7 6 7 6v-4q7 0 11 6-1-11-11-10z",
  从此处分支: "M6 3a3 3 0 1 0 .1 0 M6 9v6m0 0a3 3 0 1 0 .1 0 M6 14q12 0 12-5m0-6a3 3 0 1 0 .1 0",
  回退到此处: "M4 5v6h6M4 11a8 8 0 1 1 2 7",
  回到本条顶部: "M5 4h14M6 14l6-6 6 6m-6-6v13",
};
export type Insert = { note?: NoteEdit; quote?: Quote; append?: string; service?: boolean };
export function MessageActions({
  scope,
  m,
  controls,
  transient,
  text,
  first,
  reason,
  children,
  insert,
  branch,
}: {
  scope: ChatScope;
  m: ChatMessage;
  controls: boolean;
  transient?: boolean;
  text: string;
  first: string;
  reason: string;
  children: React.ReactNode;
  insert: (x: Insert) => void;
  branch: (id: string) => void;
}) {
  const actionsForRole = React.useContext(RoleActions);
  const user = m.type === "user",
    date = new Date(m.createdAt);
  const [feedback, tell] = useState(""),
    [menu, show] = useState<{
      left: number;
      top: number;
      selection: string;
      start?: number;
      anchor?: { x: number; y: number };
      code?: string;
      link?: string;
    }>();
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    if (feedback) {
      const t = setTimeout(() => tell(""), 1800);
      return () => clearTimeout(t);
    }
  }, [feedback]);
  useEffect(() => {
    if (!menu) return;
    const close = () => show(undefined);
    document.addEventListener("pointerdown", close);
    document.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [menu]);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      tell("已复制");
    } catch {
      tell("复制失败，请选中文本");
    }
  }
  function reply(value: string) {
    insert({ quote: { messageId: m.id, text: value.length > 8000 ? value.slice(0, 7999) + "…" : value } });
  }
  function actions(context?: typeof menu) {
    function button(label: keyof typeof paths, click: () => void, disabled = "") {
      return (
        <button key={label} aria-label={label} disabled={!!disabled} title={disabled || label} onClick={click}>
          {context ? (
            label
          ) : (
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              strokeWidth="1.7"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={paths[label]} />
            </svg>
          )}
        </button>
      );
    }
    const value = context?.selection || text;
    return (
      <>
        {text.trim() && button("复制消息", () => void copy(text))}
        {text.trim() && button("回复", () => reply(value))}
        {actionsForRole && !user && text.trim() && (actionsForRole.home
          ? button("委派专家", () => actionsForRole.create({ task: value }))
          : button("带回主聊天草稿", () => actionsForRole.bringBack(value)))}
        {controls && button(user ? "回退到此处" : "从此处分支", () => branch(m.id), reason)}
        {!user &&
          button("回到本条顶部", () => {
            const start = document.getElementById("msg-" + first);
            (start?.closest("[hidden]") ? root.current : start)?.scrollIntoView({ block: "start" });
          })}
      </>
    );
  }
  return (
    <article
      ref={root}
      className="bc-message"
      data-history={transient ? undefined : m.id}
      id={transient ? undefined : "msg-" + m.id}
      data-user={user}
      onContextMenu={(e) => {
        if (transient) return;
        e.preventDefault();
        const target = e.target as HTMLElement,
          sel = window.getSelection();
        const selection =
          sel && root.current?.contains(sel.anchorNode) && root.current?.contains(sel.focusNode)
            ? sel.toString()
            : "";
        show({
          selection,
          anchor: sel?.rangeCount
            ? {
                x: sel.getRangeAt(0).getBoundingClientRect().left,
                y: sel.getRangeAt(0).getBoundingClientRect().bottom,
              }
            : undefined,
          start: selectionStart(root.current?.querySelector("[data-note-body]") ?? null, m.text, sel),
          left: Math.max(8, Math.min(innerWidth - 210, e.clientX)),
          top: Math.max(8, Math.min(innerHeight - 310, e.clientY)),
          code:
            (target.closest("pre")?.querySelector(":scope > code") ?? target.closest("pre"))?.textContent || undefined,
          link: markdownHref(target),
        });
      }}
    >
      {children}
      {controls && (
        <div className="bc-actions">
          {actions()}
          {feedback && (
            <span role="status" className="bc-feedback">
              {feedback}
            </span>
          )}
          <time
            dateTime={date.toISOString()}
            aria-label={date.toLocaleString()}
            title={date.toLocaleString()}
          >
            {date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
          </time>
        </div>
      )}
      {!controls && feedback && (
        <span role="status" className="bc-feedback">
          {feedback}
        </span>
      )}
      {menu && (
        <div
          className="bc-menu"
          style={{ left: menu.left, top: menu.top }}
          tabIndex={-1}
          ref={(el) => {
            el?.focus({ preventScroll: true });
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => show(undefined)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) show(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              show(undefined);
              root.current?.querySelector<HTMLButtonElement>(".bc-actions button")?.focus({ preventScroll: true });
            }
          }}
        >
          {menu.selection && (
            <>
              {menu.start !== undefined && (
                <button
                  onClick={() =>
                    insert({
                      note: {
                        anchor: menu.anchor,
                        target: { kind: "text", messageId: m.id, start: menu.start!, text: menu.selection },
                        raw: menu.start! < 0 ? m.text : undefined,
                      },
                    })
                  }
                >
                  批注选文
                </button>
              )}
              <button onClick={() => void copy(menu.selection)}>复制选区</button>
              <button onClick={() => insert({ append: menu.selection })}>选区加入输入框</button>
            </>
          )}
          {menu.code && <button onClick={() => void copy(menu.code!)}>复制代码</button>}
          {menu.link && <button onClick={() => void copy(menu.link!)}>复制链接</button>}
          <button onClick={() => void copy(formatLink({ type: "session", ...scope, messageId: m.id }))}>
            复制这条消息的链接
          </button>
          {actions(menu)}
        </div>
      )}
    </article>
  );
}

// 分支条件由宿主在确认前和执行时各核对一次。结果未知时只查询同一操作。
export function BranchDialog({
  offer,
  scope,
  provider,
  close,
  select,
}: {
  offer: BranchOffer & { slash: boolean };
  scope: ChatScope;
  provider: string;
  close: () => void;
  select: (id: string) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, report] = useState(""),
    [busy, lock] = useState(false);
  const intentKey = JSON.stringify(["chat.branch", scope.sessionId, offer.anchor]);
  const op = useRef(sessionStorage.getItem(intentKey) || crypto.randomUUID());
  const chat = window.dashbear.chat;
  // React 卸载原生对话框前显式关闭。右键菜单的按钮会被卸载，
  // 此时回到同一条消息的行内动作，不能把焦点丢给页面或下一条消息。
  React.useLayoutEffect(() => {
    const el = dialog.current!;
    const origin = offer.slash
      ? document.querySelector<HTMLElement>(".bc-box textarea")
      : document
          .getElementById("msg-" + offer.anchor)
          ?.querySelector<HTMLElement>(
            '.bc-actions [aria-label="' + (offer.rewind ? "回退到此处" : "从此处分支") + '"]',
          );
    el.showModal();
    return () => {
      el.close();
      if (origin?.isConnected) {
        origin.focus({ preventScroll: true });
        origin.scrollIntoView({ block: "nearest" });
      }
    };
  }, []);
  async function confirm(mode: BranchMode) {
    if (busy) return;
    lock(true);
    const input = { ...scope, clientOperationId: op.current };
    try {
      sessionStorage.setItem(intentKey, op.current);
      let result = await chat.getReceipt(input);
      if (!result)
        result = await chat.branchSession({ ...input, mode, messageId: offer.anchor, slash: offer.slash });
      sessionStorage.removeItem(intentKey);
      close();
      await select(result.sessionId);
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }
  return (
    <dialog
      className="bc-confirm"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <strong>
        {offer.rewind ? "回退到此处 · 另开副本" : "从此处分支"} · 第 {offer.turn} 轮
      </strong>
      <p>
        {provider} ·{" "}
        {offer.rewind
          ? "保留此前对话并回填原文，附件和批注需重新选择，不会自动发送。"
          : "保留截至本轮的对话。"}
        原会话和草稿保留，不撤销文件或继承待审批请求。
      </p>
      {offer.mode !== "public" && (
        <p>
          {branchName[offer.mode]}
          会复制服务端历史，可能包含工具与附件上下文。若服务拒绝，请检查原生记录后选择副本。
        </p>
      )}
      <p>
        公开副本首轮只发送用户和助手文本{offer.truncated ? "，开头已截断，只发送末尾 32,000 字符" : ""}
        。不传工具、附件或批注{offer.attachments ? "（涉及 " + offer.attachments + " 条）" : ""}。
      </p>
      {error && <p role="alert">{error}</p>}
      <div>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button disabled={busy} onClick={() => void confirm("public")}>
          另开公开副本
        </button>
        {offer.mode !== "public" && (
          <button disabled={busy} onClick={() => void confirm(offer.mode)}>
            创建原生分支
          </button>
        )}
      </div>
    </dialog>
  );
}
