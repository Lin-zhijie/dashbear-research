import React, { useRef, useState } from "react";
import type { ChatMessage, ChatScope, ChatSession, Outbox, QueuedInput } from "../../chat-types.js";

// 只有宿主确认正在做内部交接时，才把首条发言直接呈现在正文。后续输入遵循已有的续发偏好。
export function dispatchOnly(s: ChatSession, box?: Outbox) {
  return !!(s.internalDispatchBusy && s.status === "replying" && s.activeTurnId && !box);
}

export function acceptedInput(box?: Outbox) {
  const first = box?.items[0];
  return first?.waitingForDispatch && !first.failure && !box?.paused ? first : undefined;
}

// 和正式用户行共用操作号。临时行只用于当前视图，不能充当引用、分支或历史的定位依据。
export function dispatchPreview(item: QueuedInput): ChatMessage {
  const id = "dispatch-input-" + item.clientOperationId;
  return {
    id, turnId: id, type: "user", internalDispatch: false, createdAt: 0,
    clientOperationId: item.clientOperationId, text: item.text, attachments: item.attachments,
    ...(item.quote && { quote: item.quote }),
    ...(item.confirmedReading && { reading: item.confirmedReading }),
  };
}

export function DispatchWait({ scope, id, version, turnId, offline, fail }: {
  scope: ChatScope;
  id: string;
  version: string;
  turnId: string | undefined;
  offline: boolean;
  fail: (error: unknown) => void;
}) {
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  async function act(interrupt: boolean) {
    if (sending.current || !turnId || offline) return;
    sending.current = true;
    setBusy(true);
    try {
      const chat = window.dashbear.chat;
      const data = { ...scope, id, version, turnId, clientOperationId: crypto.randomUUID() };
      if (interrupt) {
        const receipt = await chat.steerMessage({ ...data, forceInterrupt: true });
        if (receipt.delivery === "unknown") fail("发送结果未确认，请先核对当前对话。");
      } else {
        await chat.queueMessage({ ...data, action: "remove" });
      }
    } catch (error) {
      fail(error);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="bc-dispatch-wait">
      <span role="status">{offline ? "连接中断，等待核对" : turnId ? "等待主 Bot 处理完当前回报" : "正在交给主 Bot"}</span>
      {turnId && !offline && (
        <>
          <button type="button" disabled={busy} onClick={() => void act(true)}
            title="打断主 Bot 当前核验，立即处理这条消息。执行者继续工作。">立即打断</button>
          <button type="button" disabled={busy} onClick={() => void act(false)}>撤回</button>
        </>
      )}
    </div>
  );
}
