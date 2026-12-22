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
  return (
    <>
      {session.role === "subchat" && session.inputRunId && !!session.inputs?.length &&
        sessionRuns(session).runs.some((run) => run.id === session.inputRunId && run.status === "active") && <>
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
export function Queue({
  scope,
  text,
  box,
  legacyLocked,
  change,
  locked,
  running,
  ready,
  canSteer,
  needsYou,
  dispatch,
  interrupt,
  fail,
}: {
  scope: ChatScope;
  text: string;
  box?: Outbox;
  legacyLocked: boolean;
  change: (s: string) => void;
  locked: boolean;
  running: boolean;
  ready: boolean;
  canSteer: boolean;
  needsYou: boolean;
  dispatch: (
    action: QueueAction | "steer",
    id?: string,
    to?: number,
    replacement?: string,
  ) => Promise<boolean>;
  interrupt: () => void;
  fail: (e: unknown) => void;
}) {
  const [editing, edit] = useState<QueuedInput>();
  const [expand, show] = useState(false);
  const items = box?.items || [];
  const paused = box?.paused;
  const hiddenIssue = !expand && items.slice(1).some((item) => item.failure);
  const [index, setIndex] = useState(0);
  function insert(id?: string) {
    if (window.confirm("把这条内容插入当前轮？不会中断或新开一轮。")) void dispatch("steer", id);
  }
  return (
    <>
      <LegacyDrafts scope={scope} text={text} locked={legacyLocked} change={change} fail={fail} />
      {(items.length > 0 || (running && ready)) && (
        <section className="bc-queue bc-outbox" aria-label="自动发送队列">
          {items.length > 0 && (
            <>
              <div className="bc-queue-status">
                <button aria-expanded={expand} onClick={() => show(!expand)}>
                  {expand ? "⌄" : "›"} 待发 {items.length}
                  {hiddenIssue && " · 有异常"}
                </button>
                <span role="status" title={paused || ""}>
                  {paused || (needsYou ? "等待审批或回答" : "完成本轮后按序发送")}
                </span>
                <button disabled={locked} onClick={() => void dispatch(paused ? "resume" : "pause")}>
                  {paused ? "依次全发" : "暂停"}
                </button>
                {paused && !running && (
                  <button disabled={locked} onClick={() => void dispatch("once")}>
                    仅发首条
                  </button>
                )}
                <button
                  disabled={locked}
                  onClick={() => {
                    if (window.confirm("清空尚未发送的队列？保留输入框草稿。")) void dispatch("clear");
                  }}
                >
                  清空
                </button>
              </div>
              {items.slice(0, expand ? items.length : 1).map((m, i) => (
                <React.Fragment key={m.clientOperationId}>
                  <div
                    className="bc-waiting"
                    draggable={!locked}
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
                        void dispatch("move", items[index]!.clientOperationId, i);
                    }}
                  >
                    <span
                      title={[m.text, m.quote?.text, ...m.attachments.map((f) => f.name)]
                        .filter(Boolean)
                        .join("\n")}
                    >
                      {i + 1} · {m.quote ? "引用 · " : ""}
                      {m.attachments.length ? m.attachments.length + " 附件 · " : ""}
                      {m.text}
                    </span>
                    {canSteer && (
                      <button disabled={locked} onClick={() => insert(m.clientOperationId)}>
                        插话
                      </button>
                    )}
                    <button
                      aria-label="上移"
                      disabled={!i || locked}
                      onClick={() => void dispatch("move", m.clientOperationId, i - 1)}
                    >
                      ↑
                    </button>
                    <button
                      aria-label="下移"
                      disabled={i === items.length - 1 || locked}
                      onClick={() => void dispatch("move", m.clientOperationId, i + 1)}
                    >
                      ↓
                    </button>
                    <button
                      disabled={locked}
                      onClick={async () => {
                        if (paused || (await dispatch("pause"))) edit(m);
                      }}
                    >
                      编辑
                    </button>
                    <button disabled={locked} onClick={() => void dispatch("remove", m.clientOperationId)}>
                      撤回
                    </button>
                  </div>
                  {m.failure && (
                    <p role="alert" className="bc-queue-issue">
                      {issueText(m.failure)}
                    </p>
                  )}
                </React.Fragment>
              ))}
            </>
          )}
          {running && ready && (
            <div className="bc-send-options">
              <span
                title={
                  canSteer
                    ? "Alt + Enter 插入本轮"
                    : needsYou
                      ? "请先回答当前请求"
                      : "该连接没有确认轮内插话能力，可排队或停止后发送"
                }
              >
                {canSteer ? "本轮进行中" : needsYou ? "等待回应" : "本轮不可插话"}
              </span>
              {canSteer && (
                <button disabled={locked} onClick={() => insert()}>
                  插入本轮
                </button>
              )}
              <button
                disabled={locked}
                className="bc-enqueue"
                title="Ctrl + Enter · 当前轮完成后自动发送"
                onClick={() => void dispatch("add")}
              >
                {paused ? "加入暂停队列" : "排队续发"}
              </button>
              {!items.length && (
                <button disabled={locked} onClick={interrupt}>
                  停止后发送
                </button>
              )}
            </div>
          )}
        </section>
      )}
      {editing && (
        <dialog
          className="bc-confirm"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={() => edit(undefined)}
        >
          <form
            className="bc-config"
            onSubmit={async (e) => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get("body"));
              if (await dispatch("edit", editing.clientOperationId, undefined, value)) edit(undefined);
            }}
          >
            <strong>编辑待发消息 · 队列已暂停</strong>
            <textarea name="body" defaultValue={editing.text} rows={5} autoFocus />
            {editing.quote && <p>{editing.quote.text}</p>}
            {editing.attachments.map((f) => (
              <small key={f.id}>{f.name}</small>
            ))}
            <button type="button" onClick={() => edit(undefined)}>
              取消
            </button>
            <button disabled={locked}>保存</button>
          </form>
        </dialog>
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
