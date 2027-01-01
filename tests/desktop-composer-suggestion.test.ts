import { expect, it, vi } from "vitest";
import { createElement, type KeyboardEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SuggestionStrip } from "../desktop/renderer-src/views/sessions/SuggestionStrip.js";
import type { ChatSnapshot, SuggestionEvent } from "../desktop/renderer-src/chat-types.js";
import { listenForSuggestion, suggestionKey, suggestionTurn } from "../desktop/renderer-src/views/sessions/useSuggestion.js";

it("checks the latest turn and rejects pending work without blocking a locally cleared editor on stale draft snapshots", () => {
  const snapshot = {
    messages: [{ type: "user", turnId: "old" }, { type: "assistant", settled: true, turnId: "new" }],
    session: { status: "idle" },
    draft: { attachmentIds: [], text: "" },
  } as unknown as ChatSnapshot;
  expect(suggestionTurn(snapshot)).toBe("new");
  expect(suggestionTurn({ ...snapshot, messages: [] })).toBeUndefined();
  for (const session of [{ status: "replying" as const }, { queuedCount: 1 }, { pendingCount: 1 }, { lastTurnFailed: true }])
    expect(suggestionTurn({ ...snapshot, session: { ...snapshot.session, ...session } })).toBeUndefined();
  expect(suggestionTurn({ ...snapshot, draft: { ...snapshot.draft, text: "删空前的异步快照" } })).toBe("new");
  for (const draft of [{ clientOperationId: "retry" }, { outbox: {} }])
    expect(suggestionTurn({ ...snapshot, draft: { ...snapshot.draft, ...draft } } as ChatSnapshot)).toBeUndefined();
});

const current: SuggestionEvent = { sessionId: "one", turnId: "latest", suggestions: [
  { kind: "advance", text: "把校正后的数据放进报告" },
  { kind: "ask", text: "为什么第二组的偏差更大？" },
  { kind: "verify", text: "对比两组的原始样本数" },
] };
it("tracks the first, steered and final external answers across folded work and trailing notices", () => {
  const snapshot = {
    messages: [{ type: "assistant", settled: true, turnId: "first" },
      { type: "user", internalDispatch: true, turnId: "report" },
      { type: "assistant", settled: true, turnId: "report", dispatch: { kind: "work" } },
      { type: "notice", turnId: "notice" }],
    session: { status: "idle", reportQueue: [{ id: "next" }] }, draft: {},
  } as unknown as ChatSnapshot;
  expect(suggestionTurn(snapshot)).toBe("first");
  expect(suggestionTurn({ ...snapshot, session: { ...snapshot.session,
    pendingDecision: { title: "需要补充信息" } as ChatSnapshot["session"]["pendingDecision"] } })).toBe("first");
  expect(suggestionTurn({ ...snapshot, session: { ...snapshot.session, status: "replying", activeTurnId: "report" } })).toBeUndefined();
  const internal = { ...snapshot.session, status: "replying" as const, activeTurnId: "report", internalDispatchBusy: true as const };
  expect(suggestionTurn({ ...snapshot, session: internal })).toBe("first");
  expect(suggestionTurn({ ...snapshot, session: { ...internal, queuedCount: 1 } })).toBeUndefined();
  expect(suggestionTurn({ ...snapshot, earlier: true, messages: snapshot.messages.slice(1) }, "first")).toBe("first");
  expect(suggestionTurn({ ...snapshot, messages: [] }, "first")).toBeUndefined();
  const answer = snapshot.messages[0]!;
  snapshot.messages.push({ ...answer, type: "user", steer: true, turnId: "report" });
  expect(suggestionTurn(snapshot, "first")).toBeUndefined();
  snapshot.messages.push({ ...answer, dispatch: { id: "d", kind: "attention" }, turnId: "report" });
  expect(suggestionTurn(snapshot)).toBe("report");
  snapshot.messages.push({ ...answer, dispatch: { id: "d", kind: "final" }, turnId: "final" });
  expect(suggestionTurn(snapshot)).toBe("final");
});

const scope = { topicId: "topic", sessionId: "one" };
function connect() {
  const unsubscribe = vi.fn(), show = vi.fn(), dismissSuggestions = vi.fn(async () => {});
  let receive!: (event: SuggestionEvent) => void;
  let resolve!: (value: SuggestionEvent | null) => void;
  const readSuggestions = vi.fn(() => new Promise<SuggestionEvent | null>(done => { resolve = done; }));
  const listener = listenForSuggestion(scope, {
    onSuggestion(listener) { receive = listener; return unsubscribe; },
    readSuggestions, dismissSuggestions,
  }, show);
  return { ...listener, receive, resolve, show, unsubscribe, readSuggestions, dismissSuggestions };
}

it("recovers suggestions on mount and gives live updates precedence over a slow read", async () => {
  const mounted = connect();
  mounted.receive({ ...current, sessionId: "two" });
  mounted.resolve(current);
  await Promise.resolve();
  expect(mounted.show).toHaveBeenCalledExactlyOnceWith(current);
  expect(mounted.readSuggestions).toHaveBeenCalledExactlyOnceWith(scope);
  mounted.close();
  for (const reason of ["update", "session", "offline", "switch"]) {
    const { receive, resolve, close, show, unsubscribe } = connect();
    if (reason === "update") receive(current);
    if (reason === "session") receive({ ...current, turnId: "", suggestions: [] });
    if (reason === "offline") receive({ sessionId: "", turnId: "", suggestions: [] });
    if (reason === "switch") close();
    resolve({ ...current, turnId: "earlier" });
    await Promise.resolve();
    if (reason === "switch") expect(show).not.toHaveBeenCalled();
    else {
      expect(show).toHaveBeenCalledExactlyOnceWith(reason === "update" ? current : undefined);
      close();
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
  }
});

it("ignores unrelated revokes and keeps listening for later replies after Escape or revocation", () => {
  for (const reason of ["local", "session", "all"]) {
    const { receive, dismiss, close, show, dismissSuggestions } = connect();
    receive(current);
    receive({ ...current, sessionId: "two", suggestions: [] });
    receive({ ...current, turnId: "earlier", suggestions: [] });
    dismiss("earlier");
    expect(show).toHaveBeenCalledExactlyOnceWith(current);
    if (reason === "local") dismiss("latest");
    if (reason === "session") receive({ ...current, suggestions: [] });
    if (reason === "all") receive({ sessionId: "", turnId: "", suggestions: [] });
    receive(current);
    expect(show.mock.calls).toEqual([[current], [undefined]]);
    if (reason === "local") expect(dismissSuggestions).toHaveBeenCalledExactlyOnceWith({ ...scope, turnId: "latest" });
    else expect(dismissSuggestions).not.toHaveBeenCalled();
    const next = { ...current, turnId: "next" };
    receive(next);
    expect(show).toHaveBeenLastCalledWith(next);
    close();
  }
});
it("cycles only on an empty input, preserving IME, cursor movement, history and send keys", () => {
  const accept = vi.fn(), dismiss = vi.fn(), preventDefault = vi.fn(), stopPropagation = vi.fn();
  const cycle = vi.fn();
  const key = (props: object, move?: typeof cycle) => suggestionKey({
    currentTarget: { value: "" },
    key: "Tab", nativeEvent: {}, preventDefault, stopPropagation, ...props,
  } as KeyboardEvent<HTMLTextAreaElement>, accept, dismiss, move);
  for (const props of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true },
    { defaultPrevented: true }, { key: "Enter" }, { nativeEvent: { isComposing: true } },
    { key: "Escape", nativeEvent: { keyCode: 229 } }]) expect(key(props)).toBe(false);
  for (const props of [{ currentTarget: { value: " " } }, { currentTarget: { readOnly: true } },
    { nativeEvent: { isComposing: true } }, { key: "ArrowUp" }, { shiftKey: true }, { metaKey: true }])
    expect(key({ key: "ArrowLeft", ...props }, cycle)).toBe(false);
  expect(key({ key: "ArrowRight" })).toBe(false);
  expect(preventDefault).not.toHaveBeenCalled();
  expect(key({ key: "ArrowLeft" }, cycle)).toBe(true);
  expect(key({ key: "ArrowRight" }, cycle)).toBe(true);
  expect(cycle.mock.calls).toEqual([[-1], [1]]);
  expect(key({})).toBe(true);
  expect(accept).toHaveBeenCalledOnce();
  expect(dismiss).not.toHaveBeenCalled();
  expect(key({ key: "Escape" })).toBe(true);
  expect(dismiss).toHaveBeenCalledOnce();
  expect(stopPropagation).toHaveBeenCalledTimes(4);
});
it("shows a passive suggestion with only the two navigation buttons for multiple choices", () => {
  const render = (index: number, count: number) => renderToStaticMarkup(createElement(SuggestionStrip, {
    suggestion: { current: current.suggestions[index], count, index, move: count > 1 ? vi.fn() : undefined, dismiss: vi.fn() },
  }));
  for (const [index, label] of ["推进", "追问", "核验"].entries()) {
    const html = render(index, 3);
    expect(html).toContain(label);
    expect(html).toContain(current.suggestions[index]!.text);
    expect(html).toContain('role="status"');
    expect(html.match(/<button\b/g)).toHaveLength(2);
    expect(html).toContain(`${index + 1} / 3`);
    expect(html).toContain("上一条建议");
    expect(html).toContain("下一条建议");
  }
  expect(render(0, 1)).not.toContain("<button");
  expect(render(0, 1)).toContain("<kbd>Tab</kbd>");
});
