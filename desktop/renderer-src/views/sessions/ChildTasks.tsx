import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChildPage, ChildTask, ChatSession, HistoryPage } from "../../chat-types.js";
import { scopeOf, status } from "./logic.js";

type Target = { sessionId: string; card?: string };
export const TaskContext = createContext<{
  sessions: ChatSession[];
  target?: Target;
  open: (to?: Target) => void;
}>({ sessions: [], open: () => {} });
const label = (state: string) =>
  (
    ({
      running: "进行中",
      completed: "已完成",
      failed: "失败或中止",
      pending: "曾待答",
      answered: "已回答",
      expired: "已失效",
    }) as Record<string, string>
  )[state] || "未收到终态";

// 只有明确的 worker 记录可以组成跨聊天层级。相同标题、关联任务与普通分支均不能代替父级标识。
export function workerTree(items: ChatSession[], topic: string) {
  const index = new Map(items.filter((s) => s.topicId === topic).map((s) => [s.sessionId, s]));
  return [...index.values()]
    .filter((s) => s.role === "worker")
    .map((s) => {
      const seen = new Set<string>();
      let p: ChatSession | undefined = s;
      while (p?.role === "worker") {
        if (p.source || !p.parentSessionId || seen.has(p.sessionId)) {
          p = undefined;
          break;
        }
        seen.add(p.sessionId);
        p = index.get(p.parentSessionId);
      }
      return { s, parent: p ? index.get(s.parentSessionId!) : undefined, root: p, depth: p ? seen.size : 0 };
    });
}
function outline(items: ChildTask[]) {
  const children = new Map<string, ChildTask[]>();
  for (const item of items) {
    const key = item.parentId || "";
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(item);
  }
  const stack = (children.get("") || []).map((item) => ({ item, depth: 0 })).reverse();
  const result: typeof stack = [];
  while (stack.length) {
    const row = stack.pop()!;
    result.push(row);
    for (const item of [...(children.get(row.item.id) || [])].reverse())
      stack.push({ item, depth: row.depth + 1 });
  }
  return result;
}

export function ChildTasks({ current, go }: { current: ChatSession; go: (sid: string, id: string) => void }) {
  const { sessions, target } = useContext(TaskContext);
  const session = sessions.find((s) => s.sessionId === target?.sessionId && s.topicId === current.topicId);
  if (!target || !session) return null;
  return <Panel key={JSON.stringify(target)} session={session} card={target.card} go={go} />;
}
function Panel({
  session,
  card,
  go,
}: {
  session: ChatSession;
  card: string | undefined;
  go: (sid: string, id: string) => void;
}) {
  const { sessions, open } = useContext(TaskContext);
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, set] = useState<ChildTask[]>(),
    [error, warn] = useState(""),
    [refresh, bump] = useState(0);
  const workers = workerTree(sessions, session.topicId);
  const linked = workers.find((w) => w.s === session);
  const item = items?.find((m) => m.id === card);
  const parent = item?.parentId && items?.find((m) => m.id === item.parentId);
  const sid = session.sessionId;
  const select = (id?: string) => open(id ? { sessionId: sid, card: id } : { sessionId: sid });
  const visit = (id: string) => {
    open();
    go(sid, id);
  };
  const jump = !session.archived && !linked ? visit : undefined;
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    warn("");
    void window.dashbear.chat
      .listChildTasks(scopeOf(session))
      .then((rows) => {
        if (active) set(rows);
      })
      .catch((e) => {
        if (active) warn(String(e));
      });
    return () => {
      active = false;
    };
  }, [sid, refresh]);
  return (
    <dialog
      className="bc-zoom bc-children"
      aria-label="子任务记录"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        open();
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        {card && <button onClick={() => select()}>‹ 任务列表</button>}
        <b>{card ? "子历史" : "子任务记录"}</b>
        <button onClick={() => bump((x) => x + 1)}>刷新</button>
        <button onClick={() => open()}>关闭</button>
      </header>
      <section className="bc-child-main">
        <label>
          来源聊天{" "}
          <select aria-label="来源聊天" value={sid} onChange={(e) => open({ sessionId: e.target.value })}>
            {sessions
              .filter((s) => s.topicId === session.topicId)
              .map((s) => (
                <option key={s.sessionId} value={s.sessionId}>
                  {s.title} · {s.sessionId.slice(0, 8)}
                  {s.archived ? " · 已归档" : s.role === "worker" ? " · 工作会话" : ""}
                </option>
              ))}
          </select>
        </label>
        {error && <p role="alert">{error}</p>}
        {!items && !error && <p>读取本机记录…</p>}
        {card ? (
          item ? (
            <>
              <h3>
                {item.name} · {label(item.status)}
              </h3>
              <small>
                执行者 {item.agentId} {item.taskId && " · 任务 " + item.taskId}{" "}
                {item.runId && " · 运行 " + item.runId}
              </small>
              {item.unresolved && <p>上级未确认 · {item.parent || "关系冲突"}</p>}
              <nav>
                {parent && <button onClick={() => select(parent.id)}>上级 · {parent.name}</button>}
                {jump && <button onClick={() => visit(item.id)}>返回来源消息</button>}
                {item.requestId && jump && <button onClick={() => visit(item.requestId!)}>定位原请求</button>}
              </nav>
              {items
                ?.filter((t) => t.parentId === card)
                .map((t) => (
                  <button key={t.id} onClick={() => select(t.id)}>
                    下级 · {t.name} · {t.agentId}
                  </button>
                ))}
              <Events key={refresh} session={session} card={card} jump={jump} />
            </>
          ) : (
            items && <p>来源记录缺失，无法打开子历史。</p>
          )
        ) : (
          <>
            {linked && (
              <>
                <h3>工作会话 · {status(session)}</h3>
                {linked.parent ? (
                  <button onClick={() => open({ sessionId: linked.parent!.sessionId })}>
                    返回上级 · {linked.parent.title} · {linked.parent.sessionId.slice(0, 8)}
                  </button>
                ) : (
                  <p>来源未确认，未关联到其它聊天。</p>
                )}
                <WorkerHistory key={refresh} session={session} />
              </>
            )}
            {!linked &&
              [
                {
                  title: "本聊天的工作会话",
                  rows: workers.filter((w) => w.root?.sessionId === sid).sort((a, b) => a.depth - b.depth),
                },
                { title: "本课题中来源未确认的工作会话", rows: workers.filter((w) => !w.root) },
              ].map(
                ({ title, rows }) =>
                  rows.length > 0 && (
                    <React.Fragment key={title}>
                      <h3>{title}</h3>
                      {rows.map((w) => (
                        <button
                          className="bc-child-row"
                          key={w.s.sessionId}
                          onClick={() => open({ sessionId: w.s.sessionId })}
                          style={{ paddingLeft: 8 + Math.min(6, Math.max(0, w.depth - 1)) * 15 }}
                        >
                          <span>
                            {w.parent && w.parent.title + " · " + w.parent.sessionId.slice(0, 8) + " › "}
                            {w.s.title} · {w.s.sessionId.slice(0, 8)}
                          </span>
                          <small>{status(w.s)}</small>
                        </button>
                      ))}
                    </React.Fragment>
                  ),
              )}
            {!workers.length && <small>本课题暂无独立工作会话记录。</small>}
            {items && (
              <>
                <h3>本会话子任务 · {items.length}</h3>
                {!items.length && <p>上游没有提供可核实的子任务记录。</p>}
                {outline(items).map(({ item: t, depth }) => (
                  <button
                    className="bc-child-row"
                    data-card={t.id}
                    key={t.id}
                    style={{ paddingLeft: 8 + Math.min(6, depth) * 15 }}
                    onClick={() => select(t.id)}
                  >
                    <span>
                      {depth > 0 ? "↳ " : ""}
                      {t.unresolved ? "上级未确认 · " : ""}
                      {t.name}
                      <small>
                        {t.agentId} · {new Date(t.createdAt).toLocaleString()} · {t.runId || t.id.slice(0, 8)}
                      </small>
                    </span>
                    <small data-state={t.status}>{label(t.status)}</small>
                  </button>
                ))}
              </>
            )}
          </>
        )}
      </section>
      <footer>只读 · 仅显示本机收到的公开记录。刷新可查看最新进展。</footer>
    </dialog>
  );
}

// 方向改变或任务切换时丢弃迟到结果。每次只保留一页，阅读旧页时不跳到实时尾部。
function usePage<T extends { earlier: boolean; later: boolean }>(
  read: (page: T | undefined, direction?: boolean) => Promise<T>,
) {
  const [page, set] = useState<T>(),
    [error, warn] = useState(""),
    [busy, lock] = useState(false);
  const ticket = useRef(0),
    root = useRef<HTMLDivElement>(null);
  async function load(direction?: boolean) {
    const id = ++ticket.current;
    warn("");
    lock(true);
    try {
      const result = await read(page, direction);
      if (ticket.current !== id) return;
      set(result);
      if (root.current) root.current.scrollTop = 0;
    } catch (e) {
      if (ticket.current === id) warn(String(e));
    } finally {
      if (ticket.current === id) lock(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      ticket.current++;
    };
  }, []);
  return {
    page,
    root,
    nav: (
      <nav>
        <button disabled={busy || !page?.earlier} onClick={() => void load(false)}>
          更早记录
        </button>
        <button disabled={busy || !page?.later} onClick={() => void load(true)}>
          较新记录
        </button>
        {busy && <small>正在读取…</small>}
        {error && <span role="alert">{error}</span>}
      </nav>
    ),
  };
}
function Events({
  session,
  card,
  jump,
}: {
  session: ChatSession;
  card: string;
  jump: ((id: string) => void) | undefined;
}) {
  const { page, root, nav } = usePage<ChildPage>((page, direction) =>
    window.dashbear.chat.readChildHistory({
      ...scopeOf(session),
      card,
      ...(direction === undefined || !page?.events.length
        ? {}
        : direction
          ? { after: page.events.at(-1)!.seq }
          : { before: page.events[0]!.seq }),
    }),
  );
  return (
    <>
      {nav}
      {page?.legacy && <p>旧记录仅有摘要，无法补回完整历史。已省略 {page.omitted} 条。</p>}
      <div ref={root} className="bc-child-log" tabIndex={0}>
        {page?.events.map((e) => (
          <div key={e.seq} data-event={e.seq}>
            <small>
              {e.time && new Date(e.time).toLocaleTimeString()}{" "}
              {e.request ? label(e.request) : e.status ? label(e.status) : ""} {e.continued && " · 续"}
            </small>
            {e.requestId && jump && <button onClick={() => jump(e.requestId!)}>定位请求</button>}
            {e.text && <p>{e.text}</p>}
          </div>
        ))}
        {page && !page.events.length && <p>没有可回看的公开事件。</p>}
      </div>
    </>
  );
}
function WorkerHistory({ session }: { session: ChatSession }) {
  const { page, root, nav } = usePage<HistoryPage>((page, direction) =>
    window.dashbear.chat.readHistory({
      ...scopeOf(session),
      ...(direction === undefined || !page?.messages.length
        ? {}
        : direction
          ? { after: page.messages.at(-1)!.id }
          : { before: page.messages[0]!.id }),
    }),
  );
  return (
    <>
      {nav}
      <div ref={root} className="bc-child-log" tabIndex={0}>
        {page?.messages.map((m) => (
          <div key={m.id}>
            <small>
              {new Date(m.createdAt).toLocaleTimeString()} ·{" "}
              {m.type === "user" ? "用户" : m.type === "assistant" ? "助手" : "活动"}
            </small>
            <p>{m.type === "thinking" ? "推理活动" : m.text}</p>
            {m.attachments?.map((f) => (
              <small key={f.id}>{f.name}</small>
            ))}
            {m.notes?.map((n, i) => (
              <p key={i}>批注 · {n.comment}</p>
            ))}
          </div>
        ))}
        {page && !page.messages.length && <p>没有可回看的消息。</p>}
      </div>
    </>
  );
}
