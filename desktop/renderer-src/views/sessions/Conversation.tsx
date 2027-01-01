import React, { useEffect, useRef, useState } from "react";
import type { BranchOffer, ChatBot, ChatFrame, ChatSession, ChatSnapshot } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import { displaySession, providers } from "./logic.js";
import { BranchDialog, type Insert } from "./MessageActions.js";
import { workspaceLabel } from "./RoleActions.js";
import { Timeline, type OptimisticSend } from "./Timeline.js";
import { Composer } from "./Composer.js";
import type { Actions } from "./Workbench.js";
import type { PageContext } from "../../page-chat-types.js";
import { previewSnapshot, recentHistory, watchConversation } from "./recentHistory.js";
import { HistoryPreview } from "./useHistory.js";

const chat = window.dashbear.chat;

// 每次换会话即卸载旧订阅。只补读缺口，不自动重发消息或审批。
export default function Conversation({
  selected,
  topic,
  bot,
  fail,
  select,
  create,
  anchor,
  pendingJump,
  material,
  returned,
  consumed,
  openContextSeq = 0,
}: {
  returned?: string;
  consumed: () => void;
  openContextSeq?: number;
  pendingJump?: object;
  material?: PageContext;
  anchor?: string;
  selected: ChatSession;
  topic: TopicRecord;
  bot: ChatBot;
} & Actions) {
  const id = selected.sessionId;
  const [cached] = useState(() => recentHistory(selected));
  const historyListener = useRef<((frame: ChatFrame) => void) | null>(null);
  const [snapshot, render] = useState<ChatSnapshot>(),
    [disconnect, setDisconnect] = useState("");
  const offline = !!disconnect;
  const [insertion, insert] = useState<Insert>(),
    [offer, confirm] = useState<BranchOffer & { slash: boolean }>(),
    [optimistic, setOptimistic] = useState<OptimisticSend>();
  useEffect(() => {
    setOptimistic(undefined);
  }, [id]);
  const handleOptimisticSettled = React.useCallback((opId: string) => {
    setOptimistic((cur) => (cur?.clientOperationId === opId ? undefined : cur));
  }, []);
  async function branch(messageId: string, slash = false) {
    try {
      const result = await chat.getBranchOffer({ topicId: topic.id, sessionId: id, messageId });
      if (result.mode === "unsupported") return fail(result.reason);
      confirm({ ...result, slash });
    } catch (e) {
      fail(e);
    }
  }
  useEffect(() => {
    if (returned && snapshot) {
      insert({ append: returned });
      consumed();
    }
  }, [returned, !!snapshot]);
  const lastContextSeq = useRef(openContextSeq);
  useEffect(() => {
    if (openContextSeq !== lastContextSeq.current) {
      lastContextSeq.current = openContextSeq;
      insert({ service: true });
    }
  }, [openContextSeq]);
  const [retry, refresh] = useState(0);
  useEffect(() => watchConversation(
    chat,
    { topicId: topic.id, sessionId: id },
    retry ? undefined : cached,
    (next, frame) => {
      setDisconnect("");
      historyListener.current?.(frame);
      render(next);
    },
    () => refresh(x => x + 1),
    setDisconnect,
    { timeoutMs: retry ? 6000 : 5000, canRetryOnTimeout: retry === 0 },
  ), [id, topic.id, retry, cached]);
  const reconnect = offline && (
    <button className="bc-center" title={disconnect} onClick={() => refresh((x) => x + 1)}>
      连接中断，重新读取会话
    </button>
  );
  const preview = !snapshot && !offline ? cached?.page : undefined;
  const content = snapshot ?? (preview && previewSnapshot(selected, preview));
  if (!content) return reconnect || <div className="bc-center">正在读取会话…</div>;
  if (content.session.archived || content.session.role === "worker" ||
      content.session.sessionId !== id || content.session.topicId !== topic.id) {
    return <div className="bc-center" role="alert">会话已归档或无法访问。</div>;
  }
  const view = { ...content, session: displaySession(content.session, bot) };
  return (
    <>
      {reconnect}
      {offer && (
        <BranchDialog
          scope={{ topicId: topic.id, sessionId: id }}
          offer={offer}
          provider={providers[content.session.provider]}
          close={() => confirm(undefined)}
          select={select}
        />
      )}
      <HistoryPreview.Provider value={preview}>
        <div style={{ display: "contents" }} inert={!!preview}>
          <Timeline
            listener={historyListener}
            insert={insert}
            branch={branch}
            jump={select}
            pendingJump={preview ? undefined : pendingJump}
            anchor={anchor}
            snapshot={view}
            offline={offline}
            optimistic={optimistic}
            onOptimisticSettled={handleOptimisticSettled}
            title={topic.title}
            fail={fail}
          >
            <div className="bc-composer-area">
              {snapshot && (
                <Composer
                  workspaceRoot={topic.workspaceRoot}
                  material={material}
                  offline={offline}
                  insertion={insertion}
                  branch={branch}
                  snapshot={view}
                  onOptimistic={setOptimistic}
                  path={snapshot.session.role === "home" || snapshot.session.role === "parallel" ? topic.workspaceRoot : workspaceLabel(snapshot.session)}
                  select={select}
                  create={create}
                  fail={fail}
                />
              )}
            </div>
          </Timeline>
        </div>
      </HistoryPreview.Provider>
    </>
  );
}
