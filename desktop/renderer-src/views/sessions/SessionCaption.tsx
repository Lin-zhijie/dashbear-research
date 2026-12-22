import React from "react";
import type { ChatSession } from "../../chat-types.js";
import { SettingsIcon } from "../../icons.js";
import { RoleIcon } from "../RoleUI.js";
import type { SessionSlot } from "../page-chat/sidebar.js";

export function SessionCaption({ slot, session, previous, settings }: {
  slot: SessionSlot;
  session: ChatSession;
  previous?: ChatSession;
  settings: () => void;
}) {
  const pinned = slot.pinned === session.sessionId;
  const label = pinned ? "取消固定" : "固定此会话";
  function togglePin() {
    if (pinned) return slot.pin();
    if (slot.pinned && !window.confirm("用「" + session.title + "」替换「" + (previous?.title || "原会话") + "」的固定位置？")) return;
    slot.pin(session.sessionId);
  }
  return <>
    <div className="db-right-caption">
      <RoleIcon icon={session.roleIcon} name={session.roleName} size={22} />
      <strong title={session.title}>{session.title}</strong>
      <button title={label} aria-label={label} aria-pressed={pinned} onClick={togglePin}>
        <svg width="15" height="15" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2"
          fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m20 12-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9.1 9.1a2 2 0 0 1-2.8-2.8l8.1-8.1" />
        </svg>{pinned && "已固定"}
      </button>
      <button aria-label="会话设置" title="会话设置" onClick={settings}><SettingsIcon size={15} /></button>
      <button onClick={() => slot.open(session.sessionId, slot.messageId)}>回原会话</button>
    </div>
    {!pinned && previous && <div className="db-right-notice">关闭临时签后恢复已固定的「{previous.title}」</div>}
  </>;
}
