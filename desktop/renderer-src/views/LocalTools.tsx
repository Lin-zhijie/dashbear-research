import { globalViewTitles } from "../types.js";
import { ModelPolicyPanel } from "./ModelPolicyPanel.js";
import React from "react";
import { useLocalAgents } from "./localAgents.js";
import { AgentList } from "./AgentList.js";
import { providers } from "./sessions/logic.js";
import { useMcodeAccount } from "./McodeAccount.js";
import "./workbench.css";

const names: Record<string, string> = { ...providers, shell: "Shell" };
export const toolName = (id: string) => names[id] || id;
export const message = (e: unknown) =>
  String(e).replace(/^(?:Error:\s*|Error invoking remote method '[^']+':\s*)+/, "");

export function AgentManager({ agent }: { agent?: string }) {
  const { ids } = useLocalAgents();
  const account = useMcodeAccount(ids.includes("mcode"));
  return <>
    <div className="db-page-scroll wb wb-manager" hidden={!!account.panel}>
      <section>
        <h2>{globalViewTitles.agents}</h2>
        <p className="wb-muted">工作台自动发现并直接调用本机 CLI，无需选择路径或连接 MCP。</p>
        <AgentList details={account.controls} />
        <p className="wb-muted">检测会验证 CLI 能否启动。首次使用或授权过期时，仍需登录对应服务。</p>
      </section>
    </div>
    {account.panel}
  </>;
}

export function PolicyManager() {
  return (
    <div className="db-page-scroll wb wb-manager">
      <section>
        <h2>{globalViewTitles.policy}</h2>
        <p className="wb-muted">配置主 Bot 的模型调度偏好、派工策略与生成中发送行为。</p>
        <ModelPolicyPanel />
      </section>
    </div>
  );
}
