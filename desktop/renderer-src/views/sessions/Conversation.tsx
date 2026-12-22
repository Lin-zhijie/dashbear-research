import React, { useEffect, useRef, useState } from "react";
import type { BranchOffer, ChatBot, ChatFrame, ChatSnapshot } from "../../chat-types.js";
import type { TopicRecord } from "../../types.js";
import { displaySession, project, providers } from "./logic.js";
import { BranchDialog, type Insert } from "./MessageActions.js";
import { workspaceLabel } from "./RoleActions.js";
import { Timeline } from "./Timeline.js";
import { Composer } from "./Composer.js";
import type { Actions } from "./Workbench.js";
import type { PageContext } from "../../page-chat-types.js";
import { draftReady } from "./draftHandoff.js";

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
  material,
  returned,
  consumed,
}: {
  returned?: string;
  consumed: () => void;
  pendingJump?: object;
  material?: PageContext;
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
    const scope = { topicId: topic.id, sessionId: id };
    let dispose: (() => void) | undefined;
    void draftReady(scope).then(() => {
      if (detached) return;
      dispose = chat.subscribe(
        scope,
        (frame) => {
          if (detached || frame.sessionId !== id || frame.topicId !== topic.id) return;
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
          if (detached) return;
          detached = true;
          setDisconnect(String(err));
        },
      );
    }).catch(error => {
      if (!detached) setDisconnect(String(error));
    });
    return () => {
      detached = true;
      dispose?.();
    };
  }, [id, topic.id, retry]);
  const reconnect = offline && (
    <button className="bc-center" title={disconnect} onClick={() => refresh((x) => x + 1)}>
      连接中断，重新读取会话
    </button>
  );
  if (!snapshot) return reconnect || <div className="bc-center">正在读取会话…</div>;
  if (snapshot.session.archived || snapshot.session.role === "worker" || snapshot.session.residentPage ||
      snapshot.session.sessionId !== id || snapshot.session.topicId !== topic.id) {
    return <div className="bc-center" role="alert">会话已归档或无法访问。</div>;
  }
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
          material={material}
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
