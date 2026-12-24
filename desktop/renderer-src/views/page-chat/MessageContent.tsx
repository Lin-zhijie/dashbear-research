import React, { useState, useEffect, useLayoutEffect, useRef, memo } from "react";
import { requestLink, type LinkRequest } from "../../links.js";
import { ChevronRightIcon, ShieldFileIcon, TerminalIcon } from "../../icons.js";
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

function isLongOrCommand(raw: string) {
  return (
    raw.length > 140 ||
    raw.includes("\n") ||
    /(?:powershell(?:\.exe)?|cmd\.exe|pwsh|bash|sh\s+-c|wsl\.exe|python3?)/i.test(raw)
  );
}

function summarizeRequestTitle(raw: string) {
  const flat = raw.replace(/\s+/g, " ").trim();
  // 去掉 Windows PowerShell 冗长外壳前缀，保留最有辨识度的命令摘要（展开后仍看完整原文）。
  const psMatch = flat.match(
    /^"?[A-Za-z]:\\(?:WINDOWS|Windows)\\System32\\WindowsPowerShell\\[^"]+\\powershell\.exe"?\s+(?:-[A-Za-z]+\s+)*-Command\s+["']?(.*?)["']?$/i,
  );
  const cleaned = psMatch?.[1]?.trim() ? "powershell · " + psMatch[1].trim() : flat;
  return cleaned.length > 120 ? cleaned.slice(0, 118).trimEnd() + "…" : cleaned;
}

export function RequestCard({
  scope,
  request: r,
  canUpgradePermission,
}: {
  scope: ChatScope;
  request: ChatRequest;
  canUpgradePermission?: boolean;
}) {
  const key = JSON.stringify(["dashbear.question", scope.topicId, scope.sessionId, r.requestId]);
  const [answers, set] = useState<Answers>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "{}");
    } catch {
      return {};
    }
  });
  const [busy, lock] = useState(false),
    [error, report] = useState(""),
    [detailOpen, setDetailOpen] = useState(false);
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
  async function allowAndUpgrade() {
    if (!pending || busy) return;
    lock(true);
    try {
      await window.dashbear.chat.setOption({
        ...scope,
        permission: "autoReview",
        approvePending: true,
      });
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }

  // 对齐 Orca NativeChatApprovalRecord：已处理或已失效的审批坍缩为一条安静的单行可展开记录，
  // 绝不以巨型展开卡片刷屏，点开后再看完整命令。
  if (!pending) {
    const statusText =
      r.state === "answered"
        ? r.decision
          ? "已选择 · " + r.decision
          : "已回答"
        : "请求已失效";
    const summary = summarizeRequestTitle(r.title);
    const isCommand = r.kind === "approval" && isLongOrCommand(r.title);
    return (
      <details
        className="bc-request-record"
        data-state={r.state}
        data-kind={r.kind}
        data-request={r.requestId}
      >
        <summary>
          <ShieldFileIcon size={14} className="bc-req-icon" />
          <span className="bc-req-status">{statusText}</span>
          {r.agentID && (
            <span className="bc-req-agent">{r.agentName || "子代理"}</span>
          )}
          <span className={`bc-req-chip${isCommand ? " is-mono" : ""}`} title={r.title}>
            {isCommand && <TerminalIcon size={12} />}
            <span>{summary}</span>
          </span>
          <ChevronRightIcon size={13} className="ct-chevron" />
        </summary>
        <div className="bc-req-detail">
          {r.agentID && (
            <div className="bc-req-meta">
              {r.agentName || "子代理"} · {r.agentID}
              {r.nativeAgentID && r.nativeAgentID !== r.agentID && " · 任务 " + r.nativeAgentID}
            </div>
          )}
          <pre className="bc-request-code">{r.title}</pre>
        </div>
      </details>
    );
  }

  const showUpgrade =
    pending &&
    canUpgradePermission &&
    r.kind === "approval" &&
    !r.questions &&
    r.options.some((o) => o.id === "allow");
  const clampable = r.kind === "approval" && !r.questions && isLongOrCommand(r.title);
  return (
    <section className="bc-request" data-state={r.state} data-request={r.requestId}>
      <div className="bc-line" tabIndex={-1} role="heading" aria-level={3} aria-label={r.title}>
        <ShieldFileIcon size={16} />
        <b>{r.kind === "approval" ? "操作确认" : "需要回答"}</b>
        <span>待处理</span>
      </div>
      {r.agentID && (
        <small>
          {r.agentName || "子代理"} · {r.agentID}
          {r.nativeAgentID && r.nativeAgentID !== r.agentID && " · 任务 " + r.nativeAgentID}
        </small>
      )}
      {clampable ? (
        <div className="bc-request-cmd-wrap">
          <pre className={`bc-request-cmd${detailOpen ? " is-open" : " is-clamped"}`}>
            {r.title}
          </pre>
          {r.title.length > 140 || r.title.split("\n").length > 3 ? (
            <button
              type="button"
              className="bc-request-toggle"
              aria-expanded={detailOpen}
              onClick={() => setDetailOpen((v) => !v)}
            >
              {detailOpen ? "收起命令" : "展开完整命令"}
            </button>
          ) : null}
        </div>
      ) : (
        <p>{r.title}</p>
      )}
      {r.questions?.map((q) => (
        <fieldset key={q.id} disabled={busy}>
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
      <div className="bc-choices">
        {r.questions ? (
          <button
            disabled={busy || r.questions.some((q) => !answers[q.id]?.some((a) => a.trim()))}
            onClick={() => void respond()}
          >
            提交回答
          </button>
        ) : (
          <>
            {r.options.map((o) => (
              <button disabled={busy} key={o.id} onClick={() => void respond(o.id)}>
                {o.label}
              </button>
            ))}
            {showUpgrade && (
              <button
                disabled={busy}
                title="放行本次操作，并将本会话权限升级为「自动审查」（后续轮次生效）"
                onClick={() => void allowAndUpgrade()}
              >
                放行并自动审查
              </button>
            )}
          </>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
