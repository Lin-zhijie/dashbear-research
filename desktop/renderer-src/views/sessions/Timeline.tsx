import { RoleActions } from "./RoleActions.js";
import { RoleIcon } from "../RoleUI.js";
import { ChildTasks, TaskContext } from "./ChildTasks.js";
import { noteLabel } from "./Notes.js";
import { parseAnnotations } from "../../annotations/model.js";
import type { ChatNote } from "../../chat-types.js";
import { useHistory } from "./useHistory.js";
import React, { useState, useEffect, useLayoutEffect, useRef, memo } from "react";
import {
  ChevronRightIcon,
  WrenchIcon,
  FileIcon,
  CloseIcon,
  ActivityIcon,
  ShieldFileIcon,
} from "../../icons.js";
import type { ChatMessage, ChatSnapshot, ChatRequest, ChatScope, ChatAttachment } from "../../chat-types.js";
import { renderMarkdown } from "../../markdown.js";
import { MessageActions, type Insert } from "./MessageActions.js";
import { providers, scopeOf, turns, branchName } from "./logic.js";
const chat = window.dashbear.chat;

// 仅对可见的图片按需取得缩略图。文本作为纯文本显示，任意附件只允许用户主动保存。
export function FileChip({
  scope,
  file,
  remove,
  annotate,
}: {
  annotate?: () => void;
  scope: ChatScope;
  file: ChatAttachment;
  remove?: () => void;
}) {
  const [content, set] = useState<{ url: string; text?: string; modal: boolean }>();
  const [saving, lock] = useState(false);
  const ticket = useRef(0);
  const [error, report] = useState("");
  const [open, show] = useState(false);
  const [visible, observe] = useState(false);
  const chip = useRef<HTMLSpanElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const picture = /^image\/(png|jpeg|webp|gif)$/.test(file.mime);
  const textFile =
    /^text\/|^application\/json/.test(file.mime) || /\.(md|txt|csv|log|json)$/i.test(file.name);
  useEffect(() => {
    if (!picture) return;
    const watcher = new IntersectionObserver(([entry]) => observe(entry.isIntersecting));
    watcher.observe(chip.current!);
    return () => watcher.disconnect();
  }, [picture]);
  // 缩略图、弹窗与另存分别按需核验。旧消息缺少摘要时显式传空，不以当前索引推断原件。
  function read() {
    return chat.readAttachment({ ...scope, id: file.id, expectedSha256: file.sha256 ?? null });
  }
  function unavailable(e: unknown) {
    set(undefined);
    const reason = String(e);
    report(
      reason.includes("附件未验证")
        ? "附件未验证 · 缺少原始摘要，无法预览或另存"
        : reason.includes("附件校验失败")
          ? "附件校验失败 · 本机副本与原件不一致，已停止预览和另存"
          : "附件不可用 · 本机副本缺失、已变化或没有读取权限",
    );
  }
  const needed = visible || open;
  useEffect(() => {
    if (!needed) return;
    const request = ++ticket.current;
    let url = "";
    report("");
    lock(false);
    void read()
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
  async function saveCopy() {
    if (saving) return;
    const request = ticket.current;
    lock(true);
    try {
      // 即便在预览后磁盘副本变化，也只下载本次核验通过的字节。
      const bytes = await read();
      if (request !== ticket.current || !dialog.current?.open) return;
      const a = document.createElement("a");
      a.download = file.name;
      a.href = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: "application/octet-stream" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      if (request === ticket.current) unavailable(e);
    } finally {
      if (request === ticket.current) lock(false);
    }
  }
  // 草稿区的普通文件仍只有移除动作，不改变输入区的 Tab 顺序。
  if (remove && !picture)
    return (
      <span className="bc-chip" title={file.name}>
        <FileIcon />
        <span>{file.name}</span>
        <button aria-label={"移除 " + file.name} onClick={remove}>
          <CloseIcon />
        </button>
      </span>
    );
  return (
    <span className="bc-chip" ref={chip} title={error || file.name}>
      <button
        data-file-id={file.id}
        className="bc-file-open"
        aria-label={"预览 " + file.name}
        onClick={() => {
          show(true);
          dialog.current?.showModal();
        }}
      >
        {picture && content && !error ? (
          <img src={content.url} alt="" onError={() => report("图片无法解码，可另存原件")} />
        ) : (
          <FileIcon />
        )}
        <span>
          {error ? "无法预览 · " : ""}
          {file.name}
        </span>
      </button>
      {remove && (
        <button aria-label={"移除 " + file.name} onClick={remove}>
          <CloseIcon />
        </button>
      )}
      <dialog
        ref={dialog}
        className="bc-zoom"
        aria-label={file.name}
        onClose={() => show(false)}
        onClick={(e) => {
          if (e.target === dialog.current) dialog.current.close();
        }}
      >
        <header>
          <b>{file.name}</b>
          <span>{file.size.toLocaleString()} B</span>
          {content?.modal && picture && !error && annotate && (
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
          {content?.modal && (
            <button className="bc-save-copy" disabled={saving} onClick={() => void saveCopy()}>
              {saving ? "核验中…" : "另存为"}
            </button>
          )}
          <button aria-label="关闭预览" onClick={() => dialog.current?.close()}>
            <CloseIcon />
          </button>
        </header>
        {error ? (
          <p role="alert">{error}</p>
        ) : !content?.modal ? (
          <p>正在读取本机附件…</p>
        ) : picture ? (
          <img src={content.url} alt={file.name} onClick={() => dialog.current?.close()} />
        ) : content.text !== undefined ? (
          <pre>
            {content.text}
            {file.size > 65536 && "\n…仅显示前 64 KiB"}
          </pre>
        ) : (
          <p>此类型不支持内嵌预览，可另存后用本机应用打开。</p>
        )}
      </dialog>
    </span>
  );
}

// 代码由 document-kit 转义，语言标签只写 textContent，避免插入原始 HTML。
const Markdown = memo(function Markdown({ text }: { text: string }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current!;
    node.innerHTML = renderMarkdown(text);
    const fences = text
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => /^(`{3,}|~{3,})/.test(x));
    node.querySelectorAll("pre").forEach((pre, i) => {
      const bar = document.createElement("div"),
        copy = document.createElement("button");
      bar.className = "bc-codebar";
      bar.textContent = fences[2 * i]?.slice(3).trim().split(/\s/)[0] || "代码";
      copy.textContent = "复制";
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent || "");
          copy.textContent = "已复制";
        } catch {
          copy.textContent = "复制失败";
        }
      };
      bar.append(copy);
      pre.before(bar);
    });
  }, [text]);
  return <div className="bc-md" data-note-body="" ref={root} />;
});

type Answers = Record<string, string[]>;
function RequestCard({ scope, request: r }: { scope: ChatScope; request: ChatRequest }) {
  const key = JSON.stringify(["dashbear.question", scope.topicId, scope.sessionId, r.requestId]);
  const [answers, set] = useState<Answers>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "{}");
    } catch {
      return {};
    }
  });
  const [busy, lock] = useState(false),
    [error, report] = useState("");
  const pending = r.state === "pending";
  useEffect(() => {
    if (!pending) {
      localStorage.removeItem(key);
      set({});
    }
  }, [key, r.state]);
  function change(id: string, value: string[]) {
    const next = { ...answers, [id]: value };
    set(next);
    localStorage.setItem(key, JSON.stringify(next));
  }
  async function respond(optionId?: string) {
    if (!pending || busy) return;
    lock(true);
    try {
      await chat.respond({ ...scope, requestId: r.requestId, ...(r.questions ? { answers } : { optionId }) });
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }
  return (
    <section className="bc-request" data-state={r.state} data-request={r.requestId}>
      <div className="bc-line" tabIndex={-1} role="heading" aria-level={3} aria-label={r.title}>
        <ShieldFileIcon size={16} />
        <b>{r.kind === "approval" ? "操作确认" : "需要回答"}</b>
        <span>
          {r.state === "answered"
            ? r.decision
              ? "已选择 · " + r.decision
              : "已回答"
            : pending
              ? "待处理"
              : "请求已失效 · 未重试"}
        </span>
      </div>
      {r.agentID && (
        <small>
          {r.agentName || "子代理"} · {r.agentID}
          {r.nativeAgentID && r.nativeAgentID !== r.agentID && " · 任务 " + r.nativeAgentID}
        </small>
      )}
      <p>{r.title}</p>
      {pending &&
        r.questions?.map((q) => (
          <fieldset key={q.id} disabled={!pending || busy}>
            <legend>{q.text}</legend>
            {q.options.map((v) => (
              <label key={v}>
                <input
                  type={q.multiple ? "checkbox" : "radio"}
                  name={key + q.id}
                  checked={!!answers[q.id]?.includes(v)}
                  onChange={(e) =>
                    change(
                      q.id,
                      !q.multiple
                        ? [v]
                        : e.target.checked
                          ? [...(answers[q.id] || []), v]
                          : (answers[q.id] || []).filter((x) => x !== v),
                    )
                  }
                />
                {v}
              </label>
            ))}
            {!q.options.length && (
              <textarea
                aria-label={q.text}
                value={answers[q.id]?.[0] || ""}
                onChange={(e) => change(q.id, [e.target.value])}
              />
            )}
          </fieldset>
        ))}
      {pending && (
        <div className="bc-choices">
          {r.questions ? (
            <button
              disabled={busy || r.questions.some((q) => !answers[q.id]?.some((a) => a.trim()))}
              onClick={() => void respond()}
            >
              提交回答
            </button>
          ) : (
            r.options.map((o) => (
              <button disabled={busy} key={o.id} onClick={() => void respond(o.id)}>
                {o.label}
              </button>
            ))
          )}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
const Message = memo(function Message({
  m,
  scope,
  insert,
  locate,
}: {
  m: ChatMessage;
  scope: ChatScope;
  insert: (v: Insert) => void;
  locate: (note: ChatNote) => void;
}) {
  const chip = (file: ChatAttachment) => (
    <FileChip
      key={file.id}
      scope={scope}
      file={file}
      annotate={() =>
        insert({ note: { target: { kind: "image", messageId: m.id, source: file, x: -1, y: -1 } } })
      }
    />
  );
  if (m.request) return <RequestCard request={m.request} scope={scope} />;
  if (m.type === "media") return <div>{m.attachments?.map(chip)}</div>;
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
    return (
      <div className="bc-user">
        {m.attachments?.map(chip)}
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
        ) : m.reading && <div>{m.reading}</div>}
        {!!m.notes?.length && (
          <details className="bc-note-batch">
            <summary>{m.notes.length} 条批注</summary>
            {m.notes.map((n, i) => (
              <div className="bc-note-sent" key={i}>
                <button onClick={() => locate(n.messageId ? n : { ...n, messageId: m.id })}>
                  批注 {i + 1} · 定位原消息
                </button>
                {n.kind === "image" && <FileChip scope={scope} file={n.marked} />}
                <small>{noteLabel(n)}</small>
                <div>{n.comment}</div>
              </div>
            ))}
          </details>
        )}
        {m.quote && <blockquote>{m.quote.text}</blockquote>}
        {m.omitted && <small>原附件或批注未带入</small>}
        <span data-note-body="">{m.text}</span>
      </div>
    );
  }
  if (m.type === "assistant") return <Markdown text={m.text} />;
  if (m.tool || m.type === "thinking") {
    const t = m.tool;
    return (
      <details className="bc-activity">
        <summary>
          <ChevronRightIcon />
          {t ? <WrenchIcon /> : <ActivityIcon />}
          <span>{t?.name || "推理活动"}</span>
          {t && (
            <small data-state={t.status}>
              {{ running: "执行中", failed: "× 失败", completed: "✓ 已完成" }[t.status]}{" "}
              {t.durationMs != null &&
                (t.durationMs < 1000 ? t.durationMs + " ms" : (t.durationMs / 1000).toFixed(1) + " s")}
            </small>
          )}
        </summary>
        <div>
          {t
            ? t.detail || "工具未提供公开参数或结果摘要。"
            : "模型报告了推理活动，私有推理内容不保存在会话中。"}
          {t?.diff && (
            <pre>
              变更摘要 · 最多 2000 字符{"\n"}
              {t.diff}
            </pre>
          )}
        </div>
      </details>
    );
  }
  return (
    <div className="bc-notice" role={m.type === "error" ? "alert" : "status"}>
      {m.text}
    </div>
  );
});

export function Timeline({
  snapshot: s,
  listener,
  insert,
  branch,
  jump,
  anchor,
  pendingJump,
  title,
  fail,
}: {
  snapshot: ChatSnapshot;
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
  const {
    page,
    pane,
    body,
    follow,
    away,
    pin,
    bottom,
    load,
    busy,
    find,
    search,
    position,
    move,
    matches,
    looking,
    dismissSearch,
  } = useHistory(s, scope, anchor, listener, fail);
  const messages = page.messages;
  // 保持历史行的回调稳定，流式更新时只刷新发生变化的消息。
  const reader = useRef(load);
  useLayoutEffect(() => {
    reader.current = load;
  });
  const locateNote = React.useCallback(
    (note: ChatNote) => void reader.current("around", { id: note.messageId!, note }),
    [],
  );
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
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.code !== "KeyJ" ||
        document.querySelector("dialog:modal") ||
        pane.current?.closest("[inert]")
      )
        return;
      e.preventDefault();
      void goToRequest();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [waiting, request, load]);
  const groups = React.useMemo(() => turns(messages), [messages]);
  const latest = s.messages
    .slice()
    .reverse()
    .find((m) => m.type === "assistant" && m.settled !== false);
  const boundary = messages
    .map((m) => !!m.boundary || (m.type === "notice" && m.text === "已清空模型上下文，以上记录仅供查阅"))
    .lastIndexOf(true);
  const source = s.session.source;
  // 已选中不能证明已看见。只有渲染完成、贴底、前台可见才确认本次水位。
  useEffect(() => {
    if (!s.session.unread || away) return;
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
  }, [s.session.seq, away]);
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
      {find !== null && (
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
              if (e.key === "Escape") dismissSearch();
              if (e.key === "Enter" && matches.length) move((position + 1) % matches.length);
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
      )}
      <div className="bc-stream">
        <div
          className="bc-scroller"
          ref={pane}
          onScroll={(e) => {
            const el = e.currentTarget;
            pin(!page.later && el.scrollHeight - el.scrollTop - el.clientHeight < 48);
          }}
        >
          <div ref={body} className="bc-feed">
            {!messages.length && (
              <div className="bc-welcome">
                <RoleIcon icon={s.session.roleIcon} size={54} />
                <h2>{s.session.role === "home" ? title : s.session.roleName || s.session.title}</h2>
                <p>
                  {s.session.role === "home"
                    ? "课题 Bot 可以统筹课题，按需委派子任务。"
                    : s.session.assignment
                      ? "请核对下方派工草稿。可在工作区查看材料来源或更改当前任务。"
                      : "可直接开始对话，也可在工作区关联任务、选择成果目录。"}
                </p>
                {["梳理研究问题", "核对已有证据"].map((label) => (
                  <button key={label} onClick={() => insert({ append: label })}>
                    {label}
                  </button>
                ))}
              </div>
            )}
            {page.earlier && (
              <button disabled={busy} onClick={() => void load("before")}>
                加载更早消息
              </button>
            )}
            {messages.map((m, i) => {
              const body = <Message key={m.id} m={m} scope={scope} insert={insert} locate={locateNote} />;
              const assigned = m.expertProposal && proposals.get(m.id);
              const canCheckLimit =
                !!s.session.serviceLimit || (s.session.provider === "codex" && !s.session.profileId);
              if (m.type !== "user" && m.type !== "assistant")
                return (
                  <div key={m.id} data-history={m.id}>
                    {m.type === "notice" && m.expertProposal && !m.inherited && roleActions?.home ? (
                      <div className="bc-proposal">
                        <RoleIcon icon={assigned?.roleIcon || s.session.roleIcon} size={26} />
                        {assigned ? <>
                          <button onClick={() => roleActions.open(assigned.sessionId)}>
                            打开派工会话 · {assigned.roleName || assigned.title} ↗
                          </button>
                          {assigned.activeTurnId && <button onClick={() => {
                            if (window.confirm("停止此会话当前轮次？已执行的操作不会撤销。"))
                              void chat.stopTurn({ ...scopeOf(assigned), turnId: assigned.activeTurnId! }).catch(fail);
                          }}>停止</button>}
                        </> : <>
                          {body}
                          <button onClick={() => roleActions.create({ ...m.expertProposal, requestId: m.id })}>
                            查看派工建议
                          </button>
                        </>}
                      </div>
                    ) : m.type === "notice" &&
                    !page.later &&
                    i === messages.length - 1 &&
                    (m.recovery || /连接已结束|连接中断/.test(m.text)) ? (
                      <div key={m.id}>
                        {body}
                        <p className="bc-resume-note">
                          {providers[s.session.provider]} · {s.session.title} ·{" "}
                          {s.session.nativeId ? "沿用原会话" : "无原生接续标识，请补充上下文"}
                          {m.recovery === "quota" &&
                            (canCheckLimit ? " · 在服务状态中核对限额" : " · 请在原客户端查看限额")}
                        </p>
                        {m.recovery === "quota" && canCheckLimit && (
                          <button onClick={() => insert({ service: true })}>核对限额与重置时间</button>
                        )}
                        {m.recovery === "context" &&
                          s.session.nativeId &&
                          ["claude", "codex"].includes(s.session.provider) &&
                          !s.draft.text &&
                          !s.draft.attachmentIds.length &&
                          !s.draft.notes?.length &&
                          !s.draft.quote && (
                            <button onClick={() => insert({ append: "/compact" })}>填入压缩命令</button>
                          )}
                        <button
                          onClick={() =>
                            insert({
                              append:
                                m.recovery === "output"
                                  ? "请核对上轮进度，只继续下一个未完成的步骤，简短汇报后暂停。"
                                  : m.recovery === "stopped"
                                    ? "先汇报停止前已完成的步骤和待确认事项，等我确认后再执行。"
                                    : m.recovery === "context"
                                      ? "请仅列出已完成的步骤和剩余事项，暂不执行新操作。"
                                      : "请核对上轮已完成的步骤，从中断的位置继续，不要重复执行已完成的操作。",
                            })
                          }
                        >
                          继续 · 填入草稿
                        </button>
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
              const group = groups.get(m.turnId),
                user = m.type === "user";
              const controls =
                user || (group?.last === m.id && !(turn === m.turnId && s.session.status !== "idle"));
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
                  key={m.id}
                  m={m}
                  latest={m.id === latest?.id}
                  controls={controls}
                  text={!user && controls && group ? group.text : m.text}
                  first={user ? m.id : group?.first || m.id}
                  reason={m.steer ? "请从开轮消息回退" : reason}
                  insert={insert}
                  branch={branch}
                >
                  {body}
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
                  {m.delivery === "unknown" && (
                    <small role="status">投递结果未知，请核对服务记录，未重发</small>
                  )}
                  {m.delivery === "dismissed" && <small>已放弃投递</small>}
                </MessageActions>
              );
            })}
            {page.later && (
              <button disabled={busy} onClick={() => void load("after")}>
                加载较新消息
              </button>
            )}
          </div>
        </div>
      </div>
      {(away || s.session.status !== "idle") && (
        <div className="bc-running">
          {away && (
            <button className="bc-bottom" onClick={bottom}>
              ↓ 回到底部
            </button>
          )}
          {s.session.status !== "idle" && (
            <>
              <span className="bc-dot" data-state={s.session.status} />
              {waiting ? (
                <button
                  className="bc-go-request"
                  aria-keyshortcuts="Alt+J"
                  title={request?.title || "转到待答"}
                  onClick={() => void goToRequest()}
                >
                  <b>待答 · Alt J</b>
                  <span>{request?.title}</span>
                </button>
              ) : (
                "正在生成"
              )}
              <button
                disabled={!turn}
                onClick={() => turn && void chat.stopTurn({ ...scope, turnId: turn }).catch(fail)}
              >
                ■ 停止生成
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
