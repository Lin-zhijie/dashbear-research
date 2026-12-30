import React, { useEffect, useRef, useState } from "react";
import type { ChatFrame, ChatSession, HistoryPage } from "../../chat-types.js";
import { ConversationFeed } from "../conversation/ConversationFeed.js";
import { scopeOf } from "./logic.js";
import { previewSnapshot } from "./recentHistory.js";
import { HistorySearch, SessionMessage, useHistoryEdges } from "./Timeline.js";
import { useHistory } from "./useHistory.js";

// 只读历史，不建立实时订阅，也不读取草稿或改变宿主选中的会话。
export default function ArchivedConversation({ session }: { session: ChatSession }) {
  const [tail, setTail] = useState<HistoryPage>();
  const [error, warn] = useState("");
  const [retry, reload] = useState(0);
  useEffect(() => {
    let live = true;
    warn("");
    void window.dashbear.chat.readHistory(scopeOf(session)).then(
      result => { if (live) setTail(result); },
      reason => { if (live) warn(String(reason)); },
    );
    return () => { live = false; };
  }, [session.topicId, session.sessionId, retry]);
  if (!tail) return error ? (
    <div className="bc-center" role="alert">{error}<button onClick={() => reload(retry + 1)}>重试</button></div>
  ) : <div className="bc-center">正在读取归档…</div>;
  return <ArchiveReader session={session} tail={tail} />;
}

export function ArchiveReader({ session, tail }: { session: ChatSession; tail: HistoryPage }) {
  const scope = scopeOf(session);
  const listener = useRef<((frame: ChatFrame) => void) | null>(null);
  const [error, warn] = useState("");
  const history = useHistory(previewSnapshot(session, tail), scope, undefined, listener, e => warn(String(e)));
  const { pane, body, page, reveal, pin, loadError, busy } = history;
  const { topSentinelRef, bottomSentinelRef, reader } = useHistoryEdges(history, scope);
  const edge = (direction: "before" | "after") => (
    <div className="bc-history-sentinel" ref={direction === "before" ? topSentinelRef : bottomSentinelRef}>
      {loadError === direction ? (
        <button className="bc-history-retry" title={error} onClick={() => void reader.current(direction)}>
          读取记录失败 · 重试
        </button>
      ) : busy && "正在读取…"}
    </div>
  );
  return (
    <>
      <HistorySearch history={history} />
      <div className="bc-stream">
        <div className="bc-scroller" ref={pane} tabIndex={0} aria-label="归档会话记录"
          onScroll={e => {
            const el = e.currentTarget;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight;
            pin(!page.later && bottom < 48);
            if (busy || loadError) return;
            if (page.earlier && el.scrollTop < 480 && bottom >= 48) void reader.current("before");
            else if (page.later && bottom < 480) void reader.current("after");
          }}>
          <div className="bc-feed" ref={body}>
            {page.earlier && edge("before")}
            {!page.messages.length && <div className="bc-center">没有可回看的消息。</div>}
            <ConversationFeed
              reveal={reveal}
              messages={page.messages}
              earlier={page.earlier}
              later={page.later}
              scope={() => scope}
              active={() => false}
              topicLinksOnly
              decorate={(m, _, body) => {
                if (m.synthetic === "resume") return null;
                // 历史审批只呈现记录，不能挂载可提交的请求卡。
                const request = m.request;
                return (
                  <div className="bc-message" data-user={m.type === "user"} data-history={m.id}>
                    {request ? <div className="bc-notice">
                      <strong>{request.title}</strong>
                      {request.questions?.map(q => <p key={q.id}>{q.text}</p>)}
                      {request.decision && <p>{request.decision}</p>}
                    </div> : <SessionMessage m={m} scope={scope}>{body}</SessionMessage>}
                  </div>
                );
              }}
            />
            {page.later && edge("after")}
          </div>
        </div>
      </div>
    </>
  );
}
