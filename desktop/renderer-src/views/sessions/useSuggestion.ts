import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { ChatBridge, ChatScope, ChatSnapshot, SuggestionEvent } from "../../chat-types.js";
import { isImeKey } from "../../ime.js";

export const direction = { ask: "追问", advance: "推进", verify: "核验" };
export type Step = -1 | 1;

export function suggestionKey(e: KeyboardEvent<HTMLTextAreaElement>, accept: () => void, dismiss: () => void,
  move?: (step: Step) => void) {
  if (e.defaultPrevented || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || isImeKey(e) ||
      e.currentTarget.value || e.currentTarget.readOnly) return false;
  const action = e.key === "Tab" ? accept : e.key === "Escape" ? dismiss :
    move && e.key === "ArrowLeft" ? () => move(-1) :
    move && e.key === "ArrowRight" ? () => move(1) : undefined;
  if (!action) return false;
  e.preventDefault();
  e.stopPropagation();
  action();
  return true;
}

// 本地输入、附件和输入法状态由 Composer 实时判断。草稿异步落盘，不能用旧快照阻止删空后的恢复。
export function suggestionTurn({ session: s, messages, earlier, draft }: ChatSnapshot, cachedTurn?: string) {
  if ((s.status !== "idle" && !s.internalDispatchBusy) || s.pendingCount || s.queuedCount ||
      s.lastTurnFailed || s.interruptedByRestart || draft.clientOperationId || draft.outbox) return;
  // 内部回报可能接在首答之后，甚至占满整个尾页。只认外显答复和真人新发言。
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.inherited || m.internalDispatch || m.synthetic || m.dispatch?.kind === "work") continue;
    if (m.type === "user" && !m.request) return;
    if (m.type === "assistant" && m.settled) return m.turnId;
  }
  if (earlier && messages.length) return cachedTurn;
}

type SuggestionBridge = Pick<ChatBridge, "onSuggestion"> &
  Partial<Pick<ChatBridge, "readSuggestions" | "dismissSuggestions">>;

export function listenForSuggestion(
  scope: ChatScope, chat: SuggestionBridge, show: (event: SuggestionEvent | undefined) => void,
) {
  let closed = false, received = false;
  let active: string | undefined, dismissed: string | undefined;
  function receive(event: SuggestionEvent) {
    if (closed || (event.sessionId && event.sessionId !== scope.sessionId)) return;
    received = true;
    if (!event.sessionId || !event.suggestions.length) {
      if (event.turnId && active && active !== event.turnId) return;
      dismissed = event.turnId || active || dismissed;
      active = undefined;
      show(undefined);
    } else if (event.turnId && event.turnId !== dismissed) {
      active = event.turnId;
      show(event);
    }
  }
  // 先订阅再补读。迟到的缓存不能覆盖实时预览、撤回或断线。
  const unsubscribe = chat.onSuggestion(receive);
  void chat.readSuggestions?.(scope).then(event => {
    if (!received && event) receive(event);
  }).catch(() => {});
  return {
    dismiss(turnId: string) {
      if (closed || active !== turnId) return;
      receive({ ...scope, turnId, suggestions: [] });
      void chat.dismissSuggestions?.({ ...scope, turnId }).catch(() => {});
    },
    close() {
      closed = true;
      unsubscribe();
    },
  };
}

export function useSuggestion(snapshot: ChatSnapshot, input: RefObject<HTMLTextAreaElement | null>, ready: boolean) {
  const { topicId, sessionId, role } = snapshot.session;
  const listener = useRef<ReturnType<typeof listenForSuggestion> | undefined>(undefined);
  const [event, setEvent] = useState<SuggestionEvent>();
  const [index, setIndex] = useState(0);

  useLayoutEffect(() => {
    const chat = window.dashbear.chat;
    if ((role !== "home" && role !== "parallel") || !chat.onSuggestion) return;
    listener.current = listenForSuggestion({ topicId, sessionId }, chat, setEvent);
    return () => {
      listener.current?.close();
      listener.current = undefined;
      setEvent(undefined);
    };
  }, [topicId, sessionId, role]);

  useLayoutEffect(() => setIndex(0), [sessionId, event?.turnId]);
  const count = event?.suggestions.length ?? 0;
  const current = ready && event?.sessionId === sessionId && suggestionTurn(snapshot, event.turnId) === event.turnId
    ? event.suggestions[index] : undefined;
  const move = current && count > 1 ? (step: Step) => {
    setIndex(i => (i + step + count) % count);
    input.current?.focus({ preventScroll: true });
  } : undefined;
  return { current, index, count, move, dismiss: () => event && listener.current?.dismiss(event.turnId) };
}
