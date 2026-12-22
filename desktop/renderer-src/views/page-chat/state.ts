import type { PageAction, PageChatProps, PageState } from "../../page-chat-types.js";
import type { ChatSession } from "../../chat-types.js";
import { providers } from "../sessions/logic.js";

export function entryLabel(page: string, label?: string) {
  switch (page) {
    case "tasks": return "问这项任务";
    case "files": return "问这份文件";
    default: return label?.trim() || "问 AI";
  }
}

// 草稿只属于当前对象和对话。用户可在输入后重新选择本次引用。
export function scopeKey({ topicId, pageId, context, originSessionId }: PageChatProps) {
  return JSON.stringify([topicId, pageId, context.key, context.runId, originSessionId]);
}

export function draftKey(props: PageChatProps, state: PageState, consult?: string) {
  // 来路只用于定位讨论。次日独立打开同一讨论，也应能找回原收件人的文字。
  const { topicId, pageId, context } = props;
  return JSON.stringify(["dashbear.page-draft", topicId, pageId, context.key, context.runId,
    state.discussionId, state.activeId, consult]);
}

export function route(session: ChatSession) {
  return [providers[session.provider], session.profileId || "默认配置", session.model].filter(Boolean).join(" · ");
}

// 与本机审批草稿使用同一存储，只写用户打下的文字；禁用存储时仍保留窗口草稿。
export class Drafts {
  private readonly buffer = new Map<string, string>();
  unsaved = false;
  get(key: string) {
    if (!this.buffer.has(key)) {
      try { this.buffer.set(key, localStorage.getItem(key) ?? ""); }
      catch { this.buffer.set(key, ""); }
    }
    return this.buffer.get(key) ?? "";
  }
  set(key: string, text: string) {
    this.buffer.set(key, text);
    try {
      if (text) localStorage.setItem(key, text);
      else localStorage.removeItem(key);
      this.unsaved = false;
    } catch { this.unsaved = true; }
  }
  sent(key: string, text: string) {
    this.buffer.delete(key);
    try {
      // 另一窗口可能已另写了下一条消息。
      if (localStorage.getItem(key) === text) localStorage.removeItem(key);
    } catch { /* 本窗口已清除 */ }
  }
}

export type Change = Pick<PageAction, "action" | "targetId" | "messageId" | "text" | "discussionId">;

export function actionInput(
  props: PageChatProps, state: PageState | undefined, change: Change, operationId?: string, local = false,
): PageAction {
  const { topicId, pageId, originSessionId } = props;
  const { selection, detail, ...reference } = props.context;
  const context = change.action === "dispatch" || change.action === "invite" ||
    (change.action === "consult" && change.messageId) ? reference : props.context;
  return {
    topicId, pageId, context,
    ...(originSessionId && !local ? { originSessionId } : {}),
    ...(state?.discussionId ? { discussionId: state.discussionId } : {}),
    ...(state ? { version: state.version } : {}),
    ...(state?.activeId && (change.action === "send" || change.action === "queue") ? { targetId: state.activeId } : {}),
    ...(operationId ? { clientOperationId: operationId } : {}),
    ...change,
  };
}

export function finished(previous: ChatSession | undefined, next: ChatSession) {
  return previous?.sessionId === next.sessionId && previous.status !== "idle" &&
    next.status === "idle" && next.seq > previous.seq;
}

// 流式回复只在可见时合并读取。上一次读取期间到达的帧只留一次补读。
export function deferredReads(read: () => Promise<void>, delay = 180) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false, pending = false, reading = false;
  function schedule() {
    if (stopped) return;
    pending = true;
    if (reading || timer) return;
    timer = setTimeout(async () => {
      timer = undefined;
      reading = true;
      pending = false;
      try {
        await read();
      } finally {
        reading = false;
        if (pending) schedule();
      }
    }, delay);
  }
  return { schedule, stop() { stopped = true; clearTimeout(timer); } };
}
