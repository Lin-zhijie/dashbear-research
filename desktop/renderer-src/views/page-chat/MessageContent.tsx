import React, { useState, useEffect, useLayoutEffect, useRef, memo } from "react";
import { requestLink, type LinkRequest } from "../../links.js";
import { ShieldFileIcon } from "../../icons.js";
import type { ChatRequest, ChatScope } from "../../chat-types.js";
import { clickedMarkdownHref, renderMarkdown } from "../../markdown.js";

export const ChatWorkspace = React.createContext<string | undefined>(undefined);
type Origin = Pick<LinkRequest, "topicId" | "sessionId" | "messageId">;

// 代码由 document-kit 转义，语言标签只写 textContent，避免插入原始 HTML。
export const Markdown = memo(function Markdown({ text, origin }: { text: string; origin: Origin }) {
  const workspace = React.useContext(ChatWorkspace);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current!;
    // A copied address pasted on its own should be usable just like a Markdown link.
    const address = text.trim();
    node.innerHTML = renderMarkdown(/^(?:dashbear|https?):\/\/[^\s<>\[\]]+$/i.test(address)
      ? "[" + address + "](<" + address + ">)" : text);
    const fences = text
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => /^(`{3,}|~{3,})/.test(x));
    node.querySelectorAll("pre").forEach((pre, i) => {
      const bar = document.createElement("div"),
        copy = document.createElement("button");
      bar.className = "bc-codebar";
      bar.textContent = fences[2 * i]?.slice(3).trim().split(/\s/)[0] || "代码";
      copy.textContent = "复制";
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent || "");
          copy.textContent = "已复制";
        } catch {
          copy.textContent = "复制失败";
        }
      };
      bar.append(copy);
      pre.before(bar);
    });
  }, [text]);
  function follow(event: React.MouseEvent<HTMLDivElement>) {
    const href = clickedMarkdownHref(event);
    if (href !== undefined) requestLink({ ...origin, href, workspaceRoot: workspace });
  }
  return <div className="bc-md" data-note-body="" ref={root} onClick={follow} onAuxClick={follow} />;
});

type Answers = Record<string, string[]>;
export function RequestCard({ scope, request: r }: { scope: ChatScope; request: ChatRequest }) {
  const key = JSON.stringify(["dashbear.question", scope.topicId, scope.sessionId, r.requestId]);
  const [answers, set] = useState<Answers>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "{}");
    } catch {
      return {};
    }
  });
  const [busy, lock] = useState(false),
    [error, report] = useState("");
  const pending = r.state === "pending";
  useEffect(() => {
    if (!pending) {
      localStorage.removeItem(key);
      set({});
    }
  }, [key, r.state]);
  function change(id: string, value: string[]) {
    const next = { ...answers, [id]: value };
    set(next);
    localStorage.setItem(key, JSON.stringify(next));
  }
  async function respond(optionId?: string) {
    if (!pending || busy) return;
    lock(true);
    try {
      await window.dashbear.chat.respond({ ...scope, requestId: r.requestId, ...(r.questions ? { answers } : optionId ? { optionId } : {}) });
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }
  return (
    <section className="bc-request" data-state={r.state} data-request={r.requestId}>
      <div className="bc-line" tabIndex={-1} role="heading" aria-level={3} aria-label={r.title}>
        <ShieldFileIcon size={16} />
        <b>{r.kind === "approval" ? "操作确认" : "需要回答"}</b>
        <span>
          {r.state === "answered"
            ? r.decision
              ? "已选择 · " + r.decision
              : "已回答"
            : pending
              ? "待处理"
              : "请求已失效 · 未重试"}
        </span>
      </div>
      {r.agentID && (
        <small>
          {r.agentName || "子代理"} · {r.agentID}
          {r.nativeAgentID && r.nativeAgentID !== r.agentID && " · 任务 " + r.nativeAgentID}
        </small>
      )}
      <p>{r.title}</p>
      {pending &&
        r.questions?.map((q) => (
          <fieldset key={q.id} disabled={!pending || busy}>
            <legend>{q.text}</legend>
            {q.options.map((v) => (
              <label key={v}>
                <input
                  type={q.multiple ? "checkbox" : "radio"}
                  name={key + q.id}
                  checked={!!answers[q.id]?.includes(v)}
                  onChange={(e) =>
                    change(
                      q.id,
                      !q.multiple
                        ? [v]
                        : e.target.checked
                          ? [...(answers[q.id] || []), v]
                          : (answers[q.id] || []).filter((x) => x !== v),
                    )
                  }
                />
                {v}
              </label>
            ))}
            {!q.options.length && (
              <textarea
                aria-label={q.text}
                value={answers[q.id]?.[0] || ""}
                onChange={(e) => change(q.id, [e.target.value])}
              />
            )}
          </fieldset>
        ))}
      {pending && (
        <div className="bc-choices">
          {r.questions ? (
            <button
              disabled={busy || r.questions.some((q) => !answers[q.id]?.some((a) => a.trim()))}
              onClick={() => void respond()}
            >
              提交回答
            </button>
          ) : (
            r.options.map((o) => (
              <button disabled={busy} key={o.id} onClick={() => void respond(o.id)}>
                {o.label}
              </button>
            ))
          )}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
