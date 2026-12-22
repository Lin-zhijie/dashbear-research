import React, { useEffect, useRef, useState } from "react";
import type { BranchOffer, ChatBot, ChatFrame, ChatSnapshot } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import { displaySession, project, providers } from "./logic.js";
import { BranchDialog, type Insert } from "./MessageActions.js";
import { workspaceLabel } from "./RoleActions.js";
import { Timeline } from "./Timeline.js";
import { Composer } from "./Composer.js";
import type { Actions } from "./Workbench.js";

const chat = window.dashbear.chat;

// 每次换会话即卸载旧订阅。只补读缺口，不自动重发消息或审批。
export default function Conversation({
  id,
  topic,
  bot,
  fail,
  select,
  create,
  anchor,
  pendingJump,
  returned,
  consumed,
}: {
  returned?: string;
  consumed: () => void;
  pendingJump?: object;
  anchor?: string;
  id: string;
  topic: TopicRecord;
  bot: ChatBot;
} & Actions) {
  const historyListener = useRef<((frame: ChatFrame) => void) | null>(null);
  const [snapshot, render] = useState<ChatSnapshot>(),
    [disconnect, setDisconnect] = useState("");
  const offline = !!disconnect;
  const [insertion, insert] = useState<Insert>(),
    [offer, confirm] = useState<BranchOffer & { slash: boolean }>();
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
  const [retry, refresh] = useState(0);
  useEffect(() => {
    let current: ChatSnapshot | undefined,
      detached = false;
    const dispose = chat.subscribe(
      { topicId: topic.id, sessionId: id },
      (frame) => {
        if (detached) return;
        current = project(current, frame);
        if (!current) {
          detached = true;
          refresh((x) => x + 1);
          return;
        }
        setDisconnect("");
        historyListener.current?.(frame);
        render(current);
      },
      (err) => {
        detached = true;
        setDisconnect(String(err));
      },
    );
    return () => {
      detached = true;
      dispose();
    };
  }, [id, topic.id, retry]);
  const reconnect = offline && (
    <button className="bc-center" title={disconnect} onClick={() => refresh((x) => x + 1)}>
      连接中断，重新读取会话
    </button>
  );
  if (!snapshot) return reconnect || <div className="bc-center">正在读取会话…</div>;
  const view = { ...snapshot, session: displaySession(snapshot.session, bot) };
  return (
    <>
      {reconnect}
      {offer && (
        <BranchDialog
          scope={{ topicId: topic.id, sessionId: id }}
          offer={offer}
          provider={providers[snapshot.session.provider]}
          close={() => confirm(undefined)}
          select={select}
        />
      )}
      <Timeline
        listener={historyListener}
        insert={insert}
        branch={branch}
        jump={select}
        pendingJump={pendingJump}
        anchor={anchor}
        snapshot={view}
        title={topic.title}
        fail={fail}
      />
      <div className="bc-composer-area">
        <Composer
          offline={offline}
          insertion={insertion}
          branch={branch}
          snapshot={view}
          path={
            snapshot.session.role === "home" ? topic.workspaceRoot : workspaceLabel(snapshot.session)
          }
          select={select}
          create={create}
          fail={fail}
        />
      </div>
    </>
  );
}
