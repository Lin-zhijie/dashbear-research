import { globalViewTitles } from "../types.js";
import { ModelPolicyPanel } from "./ModelPolicyPanel.js";
import React from "react";
import { useLocalAgents } from "./localAgents.js";
import { SettingHelp } from "./SettingRow.js";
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
        <div className="db-page-header"><div>
          <h1>{globalViewTitles.agents}</h1>
          <div className="db-page-subtitle">查看工作台可直接调用的本机 CLI。
            <SettingHelp label="本机 Agent">工作台自动查找客户端并验证能否启动，无需配置路径或 MCP。首次使用或授权过期时，请登录对应服务。</SettingHelp>
          </div>
        </div></div>
        <AgentList details={account.controls} />
      </section>
    </div>
    {account.panel}
  </>;
}

export function PolicyManager({ children, onEdit }: React.PropsWithChildren<React.ComponentProps<typeof ModelPolicyPanel>>) {
  return (
    <div className="db-page-scroll wb wb-manager">
      <section>
        <div className="db-page-header"><div>
          <h1>{globalViewTitles.policy}</h1>
          <p className="db-page-subtitle">设置后台任务、消息发送和模型分工。</p>
        </div></div>
        {children}
        <ModelPolicyPanel onEdit={onEdit} />
      </section>
    </div>
  );
}
