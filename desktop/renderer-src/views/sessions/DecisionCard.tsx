import React, { useState } from "react";
import { isImeKey } from "../../ime.js";
import { ChevronRightIcon } from "../../icons.js";
import type { ChatDecision, ChatDecisionOption, ChatScope } from "../../chat-types.js";
import "./decision-card.css";

const chat = window.dashbear.chat;

export function DecisionCard({
  scope,
  decision,
  sessionStatus,
  activeTurnId,
  onError,
}: {
  scope: ChatScope;
  decision: ChatDecision;
  sessionStatus?: string;
  activeTurnId?: string;
  onError?: (err: unknown) => void;
}) {
  const [custom, setCustom] = useState("");
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [localError, setLocalError] = useState("");

  async function submitChoice(opts: {
    option?: ChatDecisionOption;
    customText?: string;
  }) {
    if (decision.state !== "pending" || submitting) return;
    const trimmedCustom = (opts.customText || "").trim();
    const label = opts.option?.label;
    if (!label && !trimmedCustom) return;
    const text = label
      ? `关于「${decision.title}」，我选择：${label}`
      : `关于「${decision.title}」：${trimmedCustom}`;
    const decisionAnswer = {
      decisionId: decision.decisionId,
      ...(opts.option ? { optionId: opts.option.id, selectedLabel: opts.option.label } : {}),
      ...(trimmedCustom ? { customReply: trimmedCustom } : {}),
    };
    const key = opts.option?.id || "__custom__";
    setSubmitting(key);
    setLocalError("");
    const clientOperationId = crypto.randomUUID();
    try {
      if (sessionStatus && sessionStatus !== "idle" && activeTurnId) {
        await chat.steerMessage({
          ...scope,
          turnId: activeTurnId,
          version: 0,
          text,
          fallbackInterrupt: true,
          clientOperationId,
          decisionAnswer,
        });
      } else {
        await chat.sendMessage({
          ...scope,
          text,
          clientOperationId,
          decisionAnswer,
        });
      }
      setCustom("");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(err);
    } finally {
      setSubmitting(null);
    }
  }

  if (decision.state !== "pending") {
    const isAnswered = decision.state === "answered";
    const outcome = isAnswered
      ? decision.selectedLabel || decision.customReply || "已回复"
      : "已由后续回复覆盖";
    return (
      <details
        className="bc-decision-record"
        data-state={decision.state}
        data-decision={decision.decisionId}
      >
        <summary>
          <span className="bc-decision-rec-badge">{isAnswered ? "已决策" : "已作废"}</span>
          <span className="bc-decision-rec-title">{decision.title}</span>
          <span className="bc-decision-rec-outcome" title={outcome}>
            {outcome}
          </span>
          <ChevronRightIcon size={13} className="ct-chevron" />
        </summary>
        <div className="bc-decision-rec-body">
          <p className="bc-decision-rec-q">{decision.question}</p>
          {decision.context && <p className="bc-decision-rec-ctx">{decision.context}</p>}
          {decision.options.length > 0 && (
            <ul className="bc-decision-rec-opts">
              {decision.options.map((opt) => (
                <li
                  key={opt.id}
                  data-picked={decision.selectedOptionId === opt.id ? "1" : "0"}
                >
                  <strong>{opt.label}</strong>
                  {opt.description ? <span> — {opt.description}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    );
  }

  return (
    <section
      className="bc-decision"
      data-state="pending"
      data-decision={decision.decisionId}
      aria-label={`待你决策：${decision.title}`}
    >
      <header className="bc-decision-head">
        <span className="bc-decision-pill">
          <span className="bc-decision-dot" aria-hidden="true" />
          待你决策
        </span>
        <strong className="bc-decision-title">{decision.title}</strong>
      </header>
      <p className="bc-decision-question">{decision.question}</p>
      {decision.context && <p className="bc-decision-context">{decision.context}</p>}

      {decision.options.length > 0 && (
        <div className="bc-decision-options" role="group" aria-label="决策选项">
          {decision.options.map((opt, idx) => (
            <button
              key={opt.id}
              type="button"
              className="bc-decision-opt"
              data-recommended={opt.recommended ? "1" : "0"}
              disabled={submitting !== null}
              onClick={() => void submitChoice({ option: opt })}
            >
              <span className="bc-decision-opt-idx">{idx + 1}</span>
              <span className="bc-decision-opt-main">
                <span className="bc-decision-opt-top">
                  <strong>{opt.label}</strong>
                  {opt.recommended && <em className="bc-decision-rec-tag">推荐</em>}
                </span>
                {opt.description && <span className="bc-decision-opt-desc">{opt.description}</span>}
              </span>
              <span className="bc-decision-opt-go" aria-hidden="true">
                {submitting === opt.id ? "提交中…" : "选择 →"}
              </span>
            </button>
          ))}
        </div>
      )}

      {decision.allowCustom !== false && (
        <div className="bc-decision-custom">
          <input
            type="text"
            value={custom}
            disabled={submitting !== null}
            placeholder="或直接输入你的意见…"
            aria-label="输入自定义决策意见"
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (!isImeKey(e) && e.key === "Enter" && custom.trim()) {
                e.preventDefault();
                void submitChoice({ customText: custom });
              }
            }}
          />
          <button
            type="button"
            className="bc-decision-submit"
            disabled={submitting !== null || !custom.trim()}
            onClick={() => void submitChoice({ customText: custom })}
          >
            {submitting === "__custom__" ? "发送中…" : "提交意见"}
          </button>
        </div>
      )}

      {localError && (
        <p className="bc-decision-error" role="alert">
          {localError}
        </p>
      )}
      <p className="bc-decision-hint">也可以直接在下方输入框回复，系统会自动结束此待决策。</p>
    </section>
  );
}
