import { ArtifactSearch } from "./RunPicker.js";
import { acceptedInput } from "./DispatchWait.js";
import { isImeKey } from "../../ime.js";
// 自动队列由宿主按会话管理。旧手动草稿与授权续发分开呈现。
import React, { useContext, useEffect, useState } from "react";
import { sessionRuns } from "./RoleActions.js";
import { TaskContext } from "./ChildTasks.js";
import type {
  ChatScope,
  ChatSession,
  Outbox,
  QueueAction,
  QueuedInput,
  QueuedReport,
  BranchOffer,
} from "../../chat-types.js";

function LegacyDrafts({
  scope,
  text,
  change,
  locked,
  fail,
}: {
  scope: ChatScope;
  text: string;
  change: (s: string) => void;
  locked: boolean;
  fail: (e: unknown) => void;
}) {
  const key = JSON.stringify(["chat.queue", scope.topicId, scope.sessionId]);
  const [items, set] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "[]");
    } catch {
      return [];
    }
  });
  function store(next: string[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      set(next);
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }
  function move(from: number, to: number) {
    if (from < 0 || from >= items.length || to < 0 || to >= items.length) return;
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    store(next);
  }
  if (!items.length) return null;
  return (
    <div className="bc-queue">
      {items.map((item, i) => (
        <div
          key={i}
          draggable
          onDragStart={(e) => e.dataTransfer.setData("application/x-chat-queue", String(i))}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            const id = e.dataTransfer.getData("application/x-chat-queue");
            if (id) move(Number(id), i);
          }}
        >
          <span title={item}>
            手动草稿 {i + 1} · {item}
          </span>
          <button onClick={() => move(i, i - 1)} disabled={!i}>
            上移
          </button>
          <button
            disabled={locked}
            onClick={() => {
              const next = items.slice();
              next.splice(i, 1, ...(text ? [text] : []));
              if (store(next)) change(item);
            }}
          >
            取出编辑
          </button>
          <button onClick={() => store(items.filter((_, index) => index !== i))}>撤销</button>
        </div>
      ))}
    </div>
  );
}

// 文件只插入可审阅路径，跨会话只插入用户看到的预览。目录读取复用课题文件台的范围检查。
export function Mentions({
  session,
  scope,
  insert,
  fail,
}: {
  scope: ChatScope;
  session: ChatSession;
  insert: (v: string) => void;
  fail: (e: unknown) => void;
}) {
  const [folder, open] = useState(""),
    [artifacts, showArtifacts] = useState(false),
    [files, list] = useState<{ name: string; directory: boolean }[]>([]);
  const sessions = useContext(TaskContext).sessions.filter(
    (s) => s.topicId === scope.topicId && s.sessionId !== scope.sessionId && !!s.preview,
  );
  useEffect(() => {
    let live = true;
    list([]);
    void window.dashbear
      .listTopicFiles({ topicId: scope.topicId, relativePath: folder || "." })
      .then((x) => {
        if (live) list(x.filter((f) => !f.link));
      })
      .catch((error) => {
        if (live) fail(error);
      });
    return () => {
      live = false;
    };
  }, [folder, scope.topicId]);
  if (artifacts) return <>
    <button type="button" onClick={() => showArtifacts(false)}>返回资料列表</button>
    <ArtifactSearch cite topicId={scope.topicId} selected={[]} add={a => {
      const address = a.readmeExists ? a.readmePath : a.relativeDir || a.id;
      insert("产物「" + a.title + "」" + JSON.stringify(address));
    }} />
  </>;
  return (
    <>
      <button type="button" onClick={() => showArtifacts(true)}>引用课题产物…</button>
      {session.role === "subchat" && session.inputRunId && !!session.inputs?.length &&
        sessionRuns(session).runs.some((run) => run.id === session.inputRunId && !run.unavailable) && <>
          <p>派工材料 · 原任务 {session.inputRunId}</p>
          {session.inputs.map((file) => (
            <button
              key={file}
              onClick={() => insert("任务 " + session.inputRunId + " 的文件 " + JSON.stringify("artifacts/" + file))}
            >
              <span>artifacts/{file}</span>
            </button>
          ))}
        </>}
      <p>课题文件 · 仅插入相对路径</p>
      {folder && <button onClick={() => open(folder.split("/").slice(0, -1).join("/"))}>返回上级</button>}
      {files.map((f) => {
        const path = [folder, f.name].filter(Boolean).join("/");
        const prefix = session.role === "subchat" ? "课题根目录下的文件 " : "文件：";
        return (
          <button
            key={path}
            onClick={() => (f.directory ? open(path) : insert(prefix + JSON.stringify(path)))}
          >
            <span>
              {path}
              {f.directory ? "/" : ""}
            </span>
          </button>
        );
      })}
      {!!sessions.length && <p>其他会话 · 只引用预览</p>}
      {sessions.map((s) => (
        <button
          key={s.sessionId}
          title={s.preview}
          onClick={() => insert("会话「" + s.title + "」摘录：" + s.preview)}
        >
          <span>{s.title}</span>
          <small>{s.preview}</small>
        </button>
      ))}
    </>
  );
}

// 失败跟随原项移动；队列头只表达调度状态，不猜测哪个待发项需要处理。
function issueText(failure: NonNullable<QueuedInput["failure"]>) {
  if (failure.reason === "prepare") return "发送准备失败，请检查连接后重试此项。";
  const reason = {
    changed: "本机副本与原件不一致",
    unverified: "缺少可信的原始摘要",
    missing: "找不到本机副本",
    unavailable: "副本已变或无法读取",
  }[failure.reason];
  return "附件 " + failure.attachment + " · " + reason + "。请撤回此项并重选原件。";
}

// 只有宿主队列拥有续发授权。历史 localStorage 文本始终只能手动取出。
/** 有来源的回报、代审和代答已在派工条内展示。 */
export function ReportQueue({
  items,
  needsYou,
}: {
  items?: QueuedReport[];
  needsYou: boolean;
}) {
  const legacy = items?.filter((item) => !item.dispatchId);
  if (!legacy?.length) return null;
  return <LegacyReportQueue items={legacy} needsYou={needsYou} />;
}

function LegacyReportQueue({ items, needsYou }: { items: QueuedReport[]; needsYou: boolean }) {
  const [expand, show] = useState(false);
  return (
    <section className="bc-queue bc-report-queue" aria-label="回报队列">
      <div className="bc-queue-status">
        <button type="button" aria-expanded={expand} onClick={() => show(!expand)}>
          {expand ? "⌄" : "›"} 回报队列 · {items.length}
        </button>
        <span role="status">
          {needsYou ? "等待审批或回答后自动交接" : "本轮结束后自动交接 · 只读"}
        </span>
      </div>
      {expand && items.map((item) => (
        <div
          key={item.id}
          className="bc-report-item"
          title={[item.title, item.preview].filter(Boolean).join("\n")}
        >
          <em className={`bc-report-badge ${item.kind === "approval" ? "is-approval" : ""}`}>
            {item.kind === "approval" ? "审批" : item.kind === "question" ? "提问" : "回报"}
          </em>
          <span className="bc-report-item-title">{item.title}</span>
        </div>
      ))}
    </section>
  );
}

export function Queue({
  scope,
  text,
  box,
  legacyLocked,
  change,
  locked,
  running,
  canSteer,
  needsYou,
  dispatch,
  fail,
}: {
  scope: ChatScope;
  text: string;
  box?: Outbox;
  legacyLocked: boolean;
  change: (s: string) => void;
  locked: boolean;
  running: boolean;
  canSteer: boolean;
  needsYou: boolean;
  dispatch: (
    action: QueueAction | "steer",
    id?: string,
    to?: number,
    replacement?: string,
  ) => Promise<boolean>;
  fail: (e: unknown) => void;
}) {
  const [editingId, setEditingId] = useState<string>();
  const [editDraft, setEditDraft] = useState("");
  const [expand, show] = useState(true);
  const offset = acceptedInput(box) ? 1 : 0;
  const items = box?.items.slice(offset) ?? [];
  const paused = box?.paused;
  const hiddenIssue = !expand && items.slice(2).some((item) => item.failure);
  const [index, setIndex] = useState(0);

  async function beginInlineEdit(m: QueuedInput) {
    if (paused || (await dispatch("pause"))) {
      setEditingId(m.clientOperationId);
      setEditDraft(m.text);
    }
  }
  async function commitInlineEdit(id: string) {
    const clean = editDraft.trim();
    if (!clean) return;
    if (await dispatch("edit", id, undefined, editDraft)) {
      setEditingId(undefined);
      setEditDraft("");
    }
  }

  return (
    <>
      <LegacyDrafts scope={scope} text={text} locked={legacyLocked} change={change} fail={fail} />
      {items.length > 0 && (
        <section className="bc-queue bc-outbox" aria-label="自动发送队列">
          <div className="bc-queue-status">
            <button type="button" aria-expanded={expand} onClick={() => show(!expand)}>
              {expand ? "⌄" : "›"} 待发队列 · {items.length}
              {hiddenIssue && " · 有异常"}
            </button>
            <span role="status" title={paused || ""}>
              {paused || (needsYou ? "等待审批或回答" : offset ? "上一条消息处理后按序发送" : "完成本轮后按序发送 · Ctrl+Enter 可引导发出")}
            </span>
            <button type="button" disabled={locked} onClick={() => void dispatch(paused ? "resume" : "pause")}>
              {paused ? "继续自动发" : "暂停"}
            </button>
            {paused && !running && (
              <button type="button" disabled={locked} onClick={() => void dispatch("once")}>
                仅发首条
              </button>
            )}
            <button type="button" disabled={locked} onClick={() => void dispatch("clear")}>
              清空
            </button>
          </div>
          {items.slice(0, expand ? items.length : 2).map((m, i) => {
            const isEditing = editingId === m.clientOperationId;
            return (
              <React.Fragment key={m.clientOperationId}>
                <div
                  className={`bc-waiting ${isEditing ? "is-editing" : ""}`}
                  tabIndex={isEditing ? -1 : 0}
                  draggable={!locked && !isEditing}
                  onKeyDown={(e) => {
                    if (isEditing || locked) return;
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && running && !offset) {
                      e.preventDefault();
                      void dispatch("steer", m.clientOperationId);
                    }
                  }}
                  onDragStart={(e) => {
                    setIndex(i);
                    e.dataTransfer.setData("application/x-dashbear-order", m.clientOperationId);
                  }}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (
                      e.dataTransfer.getData("application/x-dashbear-order") ===
                      items[index]?.clientOperationId
                    )
                      void dispatch("move", items[index]!.clientOperationId, i + offset);
                  }}
                >
                  {isEditing ? (
                    <div className="bc-waiting-editor">
                      <textarea
                        rows={2}
                        autoFocus
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (isImeKey(e)) return;
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingId(undefined);
                          } else if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            void commitInlineEdit(m.clientOperationId);
                          }
                        }}
                      />
                      <div className="bc-waiting-editor-actions">
                        <button type="button" onClick={() => setEditingId(undefined)}>
                          取消
                        </button>
                        <button
                          type="button"
                          className="is-primary"
                          disabled={locked || !editDraft.trim()}
                          onClick={() => void commitInlineEdit(m.clientOperationId)}
                        >
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <span
                        className="bc-waiting-text"
                        title={[m.text, m.quote?.text, ...m.attachments.map((f) => f.name)]
                          .filter(Boolean)
                          .join("\n")}
                      >
                        <em className="bc-waiting-idx">{i + 1}</em>
                        {m.quote ? "引用 · " : ""}
                        {m.attachments.length ? m.attachments.length + " 附件 · " : ""}
                        {m.text}
                      </span>
                      <div className="bc-waiting-actions">
                        {running && !offset && (
                          <button
                            type="button"
                            className="bc-steer-btn"
                            disabled={locked}
                            title={
                              canSteer
                                ? "Ctrl+Enter · 立即插入当前轮引导"
                                : "Ctrl+Enter · 暂停当前生成并立即引导发出此条"
                            }
                            onClick={() => void dispatch("steer", m.clientOperationId)}
                          >
                            引导
                          </button>
                        )}
                        {items.length > 1 && (
                          <>
                            <button
                              type="button"
                              aria-label="上移"
                              disabled={!i || locked}
                              onClick={() => void dispatch("move", m.clientOperationId, i + offset - 1)}
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              aria-label="下移"
                              disabled={i === items.length - 1 || locked}
                              onClick={() => void dispatch("move", m.clientOperationId, i + offset + 1)}
                            >
                              ↓
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          disabled={locked}
                          onClick={() => void beginInlineEdit(m)}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          aria-label="删除"
                          disabled={locked}
                          onClick={() => void dispatch("remove", m.clientOperationId)}
                        >
                          ×
                        </button>
                      </div>
                    </>
                  )}
                </div>
                {m.failure && (
                  <p role="alert" className="bc-queue-issue">
                    {issueText(m.failure)}
                  </p>
                )}
              </React.Fragment>
            );
          })}
        </section>
      )}
    </>
  );
}

// 旁问只建公开文本分线。提交一次后由宿主负责首发及异常恢复。
export function Aside({
  offer,
  question,
  session,
  close,
  open,
}: {
  offer: BranchOffer;
  question: string;
  session: ChatSession;
  close: () => void;
  open: (text: string) => Promise<void>;
}) {
  const [value, set] = useState(question),
    [busy, lock] = useState(false);
  return (
    <dialog
      className="bc-confirm"
      aria-label="旁问"
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => (busy ? e.preventDefault() : close())}
    >
      <form
        className="bc-config"
        onSubmit={async (e) => {
          e.preventDefault();
          lock(true);
          try {
            await open(value);
          } finally {
            lock(false);
          }
        }}
      >
        <strong>旁问 · 第 {offer.turn} 轮</strong>
        <p>
          另开独立会话，只带本次清空后至该回答的公开对话{offer.truncated ? "（末尾 32,000 字符）" : ""}
          。不继承附件、工具或审批。
          {session.provider === "codex"
            ? "使用只读权限。"
            : "沿用原服务默认权限，共用课题目录，磁盘变更仍可影响主线。"}
        </p>
        <textarea
          aria-label="旁问内容"
          rows={4}
          maxLength={100000}
          value={value}
          onChange={(e) => set(e.target.value)}
          autoFocus
        />
        <div>
          <button type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button disabled={busy || !value.trim()}>仅在旁问中发送</button>
        </div>
      </form>
    </dialog>
  );
}
