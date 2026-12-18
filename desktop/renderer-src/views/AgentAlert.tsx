import React from "react";
import { toolName } from "./LocalTools.js";
import type { agentIssue } from "./agent-issue.js";

export function AgentAlert({
  kind,
  issue,
  configure,
  resume,
  terminal,
}: {
  kind: string;
  issue: NonNullable<ReturnType<typeof agentIssue>>;
  configure: () => void;
  resume?: () => void;
  terminal?: () => void;
}) {
  return (
    <div role="alert" className="wb-agent-alert">
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v6m0 4v-.1" />
      </svg>
      <div className="wb-grow">
        <strong>{issue.title}</strong>
        {issue.retry && <span> · {issue.retry}</span>}
        <div>{issue.detail}</div>
      </div>
      <div className="wb-row">
        {terminal && (
          <button className="db-btn" onClick={terminal}>
            查看终端
          </button>
        )}
        {resume && <button className="db-btn primary" onClick={resume}>恢复会话</button>}
        <button className={resume ? "db-btn" : "db-btn primary"} onClick={configure}>
          配置 {toolName(kind)}
        </button>
      </div>
    </div>
  );
}
