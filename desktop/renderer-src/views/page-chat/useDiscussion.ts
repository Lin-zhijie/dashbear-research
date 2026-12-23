import { useEffect, useRef, useState } from "react";
import type { PageChatProps, PageState } from "../../page-chat-types.js";
import type { ChatSession } from "../../chat-types.js";
import type { DiscussionMemory } from "./memory.js";
import { actionInput, deferredReads, draftKey, finished, type Change } from "./state.js";

// 读取只替换本对象的视图。写入回执仍归原对象，即使期间跳到别处也不重投。
export function useDiscussion(props: PageChatProps, memory: DiscussionMemory) {
  const [state, show] = useState(() => memory.latest);
  const [preview, setPreview] = useState(!!state);
  const [busy, lock] = useState(!!memory.pending);
  const [error, report] = useState("");
  const [attempt, retry] = useState(0);
  const latest = useRef(props);
  latest.current = props;
  const snapshot = useRef(state);
  const ticket = useRef(0);
  const refresh = useRef<ReturnType<typeof deferredReads> | undefined>(undefined);

  const expanded = useRef(false);
  const loadingHistory = useRef<Promise<PageState> | undefined>(undefined);
  function accept(data: PageState, earlier = false) {
    if (!earlier) setPreview(false);
    const previous = snapshot.current;
    if (!previous?.discussionId || previous.discussionId !== data.discussionId) expanded.current = false;
    else if (earlier || expanded.current) {
      // 合并只影响当前视图，不能改写供下次访问复用的末页和游标。
      data = { ...data };
      // 翻页与实时刷新各自只取一页。重复帧按消息 ID 替换，审批及跨页提醒只信最新快照。
      const messages = new Map(previous.messages
        .filter(m => !m.pageSource && m.request?.state !== "pending")
        .map(m => [m.id, m]));
      // 离开期间若新增超过整页，保留新窗口的游标，避免把中间的缺口误报为已加载。
      if (!earlier && [data.earlier?.body, data.earlier?.activity].some(id => id && !messages.has(id))) {
        expanded.current = false;
        snapshot.current = data;
        show(data);
        return;
      }
      for (const m of data.messages) messages.set(m.id, m);
      if (!earlier) {
        if (previous.earlier) data.earlier = previous.earlier;
        else delete data.earlier;
        data.hasEarlier = !!previous.hasEarlier;
      }
      data.messages = [...messages.values()].sort((a,b) => (a.order ?? 0) - (b.order ?? 0))
        .map(m => m.activityTruncated && m.id !== data.earlier?.activity
          ? { ...m, activityTruncated: false } : m);
      expanded.current = true;
    }
    snapshot.current = data;
    show(data);
  }

  async function loadEarlier() {
    const current = snapshot.current;
    if (!current?.earlier || memory.pending || loadingHistory.current) return;
    lock(true);
    const request = ++ticket.current;
    try {
      const input = actionInput(latest.current, current, { action: "read" });
      loadingHistory.current = window.dashbear.chat.pageChat({ ...input, before: current.earlier });
      const data = await loadingHistory.current;
      if (ticket.current === request) accept(data, true);
    } catch (e) {
      if (ticket.current === request) report(String(e));
    } finally {
      loadingHistory.current = undefined;
      lock(false);
    }
  }

  async function read() {
    if (loadingHistory.current) {
      const version = ticket.current;
      await loadingHistory.current.catch(() => {});
      if (version !== ticket.current) return;
    }
    const request = ++ticket.current;
    if (memory.pending) await memory.pending;
    if (request !== ticket.current) return;
    // 离开时的写回可能刚好在重新挂载和首次读取之间结束。
    if (memory.latest && memory.latest !== snapshot.current && !expanded.current) accept(memory.latest);
    lock(false);
    try {
      const data = await memory.read(latest.current, window.dashbear.chat.pageChat);
      if (data && ticket.current === request) accept(data);
    } catch (e) {
      if (ticket.current === request) report(String(e));
    }
  }

  // 首访、手动重试与进行中的读取立即接续。重访先显示已读内容，快速路过时取消补读。
  useEffect(() => {
    if (!props.visible) return;
    const updates = refresh.current = deferredReads(read);
    const current = snapshot.current;
    updates.schedule(!current || !!memory.pending || memory.reading || !!attempt ||
      current.messages.some(m => m.request?.state === "pending"));
    return () => { updates.stop(); ++ticket.current; };
  }, [props.visible, attempt, props.context.path, props.context.revision]);

  const ids = JSON.stringify(state && [...state.members, ...(state.observers ?? [])].map(m => m.sessionId).sort());
  useEffect(() => {
    if (!props.visible || !ids) return;
    const current = snapshot.current!;
    const members = new Map([...current.members, ...(current.observers ?? [])].map(s => [s.sessionId, s]));
    if (!members.size) return;
    const topicId = props.topicId;
    const chat = window.dashbear.chat;
    function changed(s: ChatSession) {
      const previous = members.get(s.sessionId);
      if (s.topicId !== topicId || !previous || s.seq <= previous.seq) return;
      members.set(s.sessionId, s);
      if (finished(previous, s)) latest.current.onResult();
      refresh.current?.schedule();
    }
    // 只接收变化信号。普通会话的 subscribe 会附带完整的私有消息快照。
    const unsubscribe = [
      chat.onSessionChanged(changed),
      chat.onPageActivity(scope => {
        if (scope.topicId === topicId && members.has(scope.sessionId)) refresh.current?.schedule();
      }),
    ];
    // 发送回执到首次订阅之间，模型可能已经完成。仅为活跃会话补读一次。
    if ([...members.values()].some(s => s.status !== "idle")) refresh.current?.schedule();
    return () => {
      for (const dispose of unsubscribe) dispose();
    };
  }, [props.visible, ids, attempt]);

  async function change(command: Change, draft?: string) {
    if (memory.pending || loadingHistory.current || !state) return false;
    const local = command.action === "new";
    const operation = JSON.stringify([state.discussionId, state.activeId, command, props.context.selection, props.context.revision]);
    const id = memory.operations.get(operation) ?? crypto.randomUUID();
    memory.operations.set(operation, id);
    ++ticket.current;
    memory.invalidateRead();
    lock(true);
    report("");
    try {
      const delivery = window.dashbear.chat.pageChat(local
        ? actionInput(props, undefined, { action: "read" })
        : actionInput(props, state, command, id));
      memory.pending = delivery.catch(() => {});
      const data = await delivery;
      memory.operations.delete(operation);
      memory.save(data);
      // 已记录的待发或待核对请求归宿主处理，避免把队列中同一条文字再次显示为未发草稿。
      if (draft && command.text) memory.drafts.sent(draft, command.text);
      // 首次邀请或私询会给本页讨论分配 ID，原接待人的未发文字随同一讨论保留。
      if (!state.discussionId && data.discussionId && (command.action === "invite" || command.action === "consult")
          && (!state.activeId || state.activeId === data.activeId)) {
        const previous = draftKey(props, state);
        const next = draftKey(props, data);
        const text = memory.drafts.get(previous);
        if (text && !memory.drafts.get(next)) {
          memory.drafts.set(next, text);
          memory.drafts.sent(previous, text);
        }
      }
      accept(data);
      return true;
    } catch (e) {
      report(String(e));
      return false;
    } finally {
      delete memory.pending;
      lock(false);
    }
  }
  return { state, preview, busy, error, change, loadEarlier, reload() { report(""); retry(n => n + 1); } };
}
