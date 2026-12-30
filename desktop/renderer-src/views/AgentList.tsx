
import React from "react";
import { RefreshIcon } from "../icons.js";
import { detectLocalAgents, useLocalAgents } from "./localAgents.js";
import { providers } from "./sessions/logic.js";
import { ToolIcon } from "./ToolIcon.js";
import "./agent-list.css";

export function AgentList({ details }: { details?: React.ReactNode }) {
  const { agents, pending, failed } = useLocalAgents();
  return <div className="db-local-agents" data-testid="local-agents" aria-busy={pending}>
    <header>
      <strong role="status">{pending ? "正在检测本机 CLI…" : failed ? "检测未完成" : "已发现 " + agents.length + " 个 CLI"}</strong>
      <button className="db-btn db-btn-ghost" type="button" disabled={pending}
        onClick={() => void detectLocalAgents(true)}><RefreshIcon size={14} />重新检测</button>
    </header>
    {agents.map(agent => <div key={agent.provider} data-tool={agent.provider} className="db-local-agent">
      <ToolIcon kind={agent.provider} />
      <strong>{providers[agent.provider]}</strong>
      {agent.version && <span>{agent.version}</span>}
      {agent.provider === "mcode" && details}
    </div>)}
    {!pending && !agents.length && <p data-testid="no-local-agents">
      {failed ? "暂时无法检测本机 CLI，请重试。" :
        "未发现支持的 CLI。请先在终端安装并登录所用的 AI 工具，确认能对话后再重新检测。也可以先手动建立课题。"}
    </p>}
  </div>;
}
