import React, { useLayoutEffect, useRef } from "react";
import type { PageMessage, PageState } from "../../page-chat-types.js";
import { route, type Change } from "./state.js";
import { ConversationFeed } from "../conversation/ConversationFeed.js";

type Props = {
  topicId: string;
  reference?: string;
  state: PageState;
  busy: boolean;
  preview?: boolean;
  emptySlot?: React.ReactNode;
  loadEarlier?: () => Promise<void>;
  act: (change: Change) => void;
};

function Proposal({ state, busy, act, message, reference }: Props & { message: PageMessage }) {
  const { expertProposal: task, proposal, assignedId, id: messageId } = message;
  const find = (id: string) => [...state.members, ...state.candidates].find(s => s.sessionId === id);
  const sender = find(message.sessionId);
  if (assignedId) return <div className="pc-proposal-done">{proposal ? "已询问 " : "已交给 "}{find(assignedId)?.title || "原会话"}</div>;
  if (task && !message.inherited) return (
    <details className="pc-proposal-card" open>
      <summary>建议派工 · {task.roleId} 独立会话</summary>
      <div className="pc-proposal-body">
        {sender && <div className="pc-meta">沿用 {sender.title} 的线路 · {route(sender)}</div>}
        <p>{task.task}</p>
        <div className="pc-meta">页面引用 · {reference} · 不含选段</div>
        {task.inputs?.map(path => <div key={path} className="pc-proposal-file">{path}</div>)}
        <button type="button" className="pc-proposal-cta" disabled={busy || !sender}
          onClick={() => act({ action: "dispatch", messageId })}>
          确认派给独立会话
        </button>
      </div>
    </details>
  );
  if (!proposal) return null;
  const { action, targetId, question } = proposal;
  const target = find(targetId);
  const invite = action === "invite";
  if (!target || target.archived) return <div className="pc-proposal-done">建议的会话暂不可用</div>;
  if (invite && state.members.some(m => m.sessionId === targetId)) return null;
  return (
    <details className="pc-proposal-card" open>
      <summary>建议{invite ? "邀请" : "私下问"} · {target.title}</summary>
      <div className="pc-proposal-body">
        <div className="pc-meta">{route(target)}</div>
        {question && <p>{question}</p>}
        <div className="pc-meta">{invite ? "仅邀请加入本页讨论，接话人不变。" : "仅发送上面的问题和页面引用 · " + reference}</div>
        <button type="button" className="pc-proposal-cta" disabled={busy || (!invite && !question?.trim())}
          onClick={() => act({ action, messageId, targetId, ...(!invite && question ? { text: question } : {}) })}>
          {invite ? "确认邀请加入" : "确认发送问题"}
        </button>
      </div>
    </details>
  );
}

export const Messages = React.memo(function Messages(props: Props) {
  const { topicId, state } = props;
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const members = new Map([...state.members, ...(state.observers || [])].map(m => [m.sessionId, m]));
  const showAuthor = state.members.length > 1 || (state.observers?.length ?? 0) > 0;
  const before = useRef<{ height: number; first?: string | undefined; top: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const node = log.current!;
    const saved = before.current;
    if (!saved) return;
    if (saved.first !== state.messages[0]?.id) {
      node.scrollTop = saved.top + node.scrollHeight - saved.height;
      before.current = undefined;
    } else if (!props.busy) before.current = undefined;
  }, [state.messages, props.busy]);
  useLayoutEffect(() => {
    const node = log.current!;
    const scroll = () => { if (follow.current) node.scrollTop = node.scrollHeight; };
    const resize = new ResizeObserver(scroll);
    resize.observe(node.firstElementChild!);
    scroll();
    return () => resize.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (props.preview) return;
    const node = log.current!;
    const pending = node.querySelectorAll<HTMLElement>("article[data-read]");
    if (!pending.length) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) {
        const item = entry.target as HTMLElement;
        observer.unobserve(item);
        const message = state.messages.find(m => m.id === item.dataset.read);
        if (message?.readSeq !== undefined)
          void window.dashbear.chat.markRead({ topicId, sessionId: message.sessionId, seq: message.readSeq }).catch(() => {});
      }
    }, { root: node });
    pending.forEach(item => observer.observe(item));
    return () => observer.disconnect();
  }, [topicId, state.messages, props.preview]);

  function decorate(m: PageMessage, _index: number, body: React.ReactNode) {
    const deliveryId = m.clientOperationId;
    const isGuest = m.sessionId !== state.members[0]?.sessionId;
    const needAuthor = showAuthor || isGuest;
    return (
      <article key={m.sessionId + ":" + m.id} data-kind={m.type} data-read={m.readSeq === undefined ? undefined : m.id}
        inert={props.preview && m.request?.state === "pending"}>
        {needAuthor && <div className="pc-msg-author">{m.type === "user" ? "你 → " + m.author : m.author}</div>}
        {m.pageSource && <div className="pc-source">来自 · {m.pageSource}</div>}
        {m.type === "user" ? <div className="pc-text">{body}</div> : body}
        <Proposal {...props} message={m} />
        {m.delivery === "stored" && deliveryId && <button type="button" className="pc-pill-btn" disabled={props.busy}
          onClick={() => props.act({ action: "dismiss", targetId: m.sessionId, messageId: deliveryId })}>
          放弃未投递消息
        </button>}
        {m.delivery === "dismissed" && <small className="pc-meta">已放弃投递</small>}
      </article>
    );
  }

  return (
    <div className="pc-log" ref={log} role="log" aria-label="讨论记录" onClickCapture={e => {
      if ((e.target as Element).closest(".ct-work summary, .ct-work > button")) follow.current = false;
    }} onScroll={e => {
      const node = e.currentTarget;
      follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 36;
    }}>
      <div className="pc-log-inner">
        {!state.messages.length && (props.emptySlot ?? (
          <p className="pc-hint">直接输入问题开始讨论。</p>
        ))}
        {state.hasEarlier && props.loadEarlier && (
          <button type="button" className="pc-load-earlier" disabled={props.busy || props.preview} onClick={() => {
            follow.current = false;
            before.current = { height: log.current!.scrollHeight, top: log.current!.scrollTop, first: state.messages[0]?.id };
            void props.loadEarlier!();
          }}>加载更早消息</button>
        )}
        <ConversationFeed
          messages={state.messages}
          earlier={!!state.hasEarlier}
          scope={m => ({ topicId, sessionId: m.sessionId })}
          active={m => !!m.turnId && members.get(m.sessionId)?.activeTurnId === m.turnId}
          topicLinksOnly
          decorate={decorate}
        />
        {state.queued?.map(({ sessionId: targetId, id: messageId, body, once }) => (
          <article key={messageId} data-kind="user" className="is-queued">
            <div className="pc-msg-author">排队发给 {[...state.members, ...(state.observers ?? [])].find(x => x.sessionId === targetId)?.title}</div>
            <div className="pc-text">{body}</div>
            <div className="pc-queued-ops">
              {once && <button type="button" className="pc-pill-btn" onClick={() => props.act({ action: "sendNext", targetId, messageId })}>立即发送</button>}
              <button type="button" className="pc-pill-btn" onClick={() => props.act({ action: "cancelQueue", targetId, messageId })}>撤回</button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
});
