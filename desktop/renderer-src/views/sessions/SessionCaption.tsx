import React from "react";
import type { ChatSession } from "../../chat-types.js";
import { PinIcon, SettingsIcon } from "../../icons.js";
import { RoleIcon } from "../RoleUI.js";
import type { SessionSlot } from "../page-chat/sidebar.js";

export function SessionCaption({ slot, session, previous, settings }: {
  slot: SessionSlot;
  session: ChatSession;
  previous?: ChatSession;
  settings: () => void;
}) {
  const pinned = slot.pinned === session.sessionId;
  const label = pinned ? "取消固定" : "固定到侧栏";
  function togglePin() {
    if (pinned) return slot.pin();
    if (slot.pinned && !window.confirm("用「" + session.title + "」替换「" + (previous?.title || "原会话") + "」的固定位置？")) return;
    slot.pin(session.sessionId);
  }
  return <>
    <div className="db-right-caption">
      <RoleIcon icon={session.roleIcon} name={session.roleName} size={18} />
      <strong title={session.title}>{session.title}</strong>
      <button type="button" title={label} aria-label={label} aria-pressed={pinned} onClick={togglePin}>
        <PinIcon size={13} />
        {pinned && <span>已固定</span>}
      </button>
      <button type="button" aria-label="会话设置" title="会话设置" onClick={settings}>
        <SettingsIcon size={14} />
      </button>
    </div>
    {!pinned && previous && <div className="db-right-notice">结束本次携带后将恢复已固定的「{previous.title}」</div>}
  </>;
}
