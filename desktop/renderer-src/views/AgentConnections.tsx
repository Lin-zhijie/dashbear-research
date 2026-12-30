import { globalViewTitles } from "../types.js";
import React, { useEffect, useRef, useState } from "react";
import { ChevronRightIcon, CopyIcon, RefreshIcon } from "../icons.js";
import type { AgentConnection, ManagerState } from "../types.js";
import "./agents.css";

interface Props {
  state: ManagerState | null;
  onStateUpdated: (state: ManagerState) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export function LinkSwitch({ label, enabled, agentId, pluginId, busy, change }: {
  label: string;
  enabled: boolean;
  agentId?: string;
  pluginId?: string;
  busy: boolean;
  change: (enabled: boolean) => void;
}) {
  const start = useRef<number | null>(null);
  const dragged = useRef(false);
  const [position, setPosition] = useState<number>();
  const reset = () => { start.current = null; setPosition(undefined); };
  return <button type="button" className="ag-switch" role="switch" aria-label={label}
    data-testid={agentId && "agent-switch-" + agentId} data-plugin-toggle={pluginId} aria-checked={enabled} disabled={busy}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = e.clientX;
      dragged.current = false;
    }}
    onPointerMove={e => {
      if (start.current === null) return;
      const dx = e.clientX - start.current;
      if (Math.abs(dx) > 3) dragged.current = true;
      if (dragged.current) setPosition(Math.min(18, Math.max(0, (enabled ? 18 : 0) + dx)));
    }}
    onPointerCancel={reset} onLostPointerCapture={reset}
    onPointerUp={e => {
      if (start.current === null) return;
      const dx = e.clientX - start.current;
      reset();
      if (dragged.current && Math.abs(dx) >= 8 && (dx > 0) !== enabled) change(dx > 0);
    }}
    onKeyDown={e => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        if ((e.key === "ArrowRight") !== enabled) change(!enabled);
      }
    }}
    onClick={e => { if (!dragged.current || e.detail === 0) change(!enabled); }}>
    <span style={position === undefined ? undefined : { transform: "translateX(" + position + "px)", transition: "none" }} />
  </button>;
}

export function AgentConnections({ state, onStateUpdated, onToast }: Props) {
  const [busy, setBusy] = useState("");
  const working = useRef(false);
  const [error, setError] = useState("");
  const status = state?.agentStatus;
  const agents = status?.agents ?? [];
  const group = (agent: AgentConnection) => agent.kind === "blocked" || agent.needsHeader ? "需核对"
    : agent.registered ? "已连接" : agent.kind === "manual" ? "手动连接" : "可一键连接";
  const endpoint = state?.config?.endpoint;
  const probe = status?.connectivity;
  const ready = state?.kernel.state === "running" && probe?.ready;
  const act = async (key: string, action: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(key);
    setError("");
    try { await action(); }
    catch (err) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "操作未完成，请重新检测。");
    } finally { setBusy(""); working.current = false; }
  };
  const refresh = () => void act("scan", async () => onStateUpdated(await window.dashbear.detectAgents()));
  useEffect(() => {
    if (window.dashbear.developmentRoot) return;
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const change = (agent: AgentConnection, enabled: boolean) => void act(agent.id, async () => {
    const result = await window.dashbear.setAgentMcp(agent.id, enabled);
    onStateUpdated(result.state);
    onToast(result.message || agent.name + (enabled ? " 已登记，重新加载客户端后生效" : " 已解除登记，已有会话可能需要重启"));
  });
  const copy = (agent: AgentConnection) => void act(agent.id, async () => {
    if (agent.id === "mcode") {
      await window.dashbear.copyMcodeConfig();
      onToast("已复制含凭据的片段，请只粘贴到 MiniMax Code。");
    } else if (endpoint) {
      await navigator.clipboard.writeText(endpoint);
      onToast("已复制本机服务地址");
    }
  });

  if (window.dashbear.developmentRoot) return <div className="ag-connections">
    <div className="db-page-header"><div>
      <h1>{globalViewTitles.mcp}</h1>
      <p className="db-page-subtitle">连接 MCP 后，可以在你原本的 AI 中使用 DashBear。开发版保留日常客户端的 MCP 登记。在当前源码目录运行下方命令检查开发内核。</p>
    </div></div>
    <div className="ag-service"><strong>开发内核</strong><code>{endpoint}</code></div>
    <code>npm run dashbear:dev -- doctor --json</code>
  </div>;

  return <div className="ag-connections">
    <div className="db-page-header">
      <div><h1>{globalViewTitles.mcp}</h1>
        <p className="db-page-subtitle">连接 MCP 后，可以在你原本的 AI 中使用 DashBear。工作台内的 Agent 无需连接。</p>
      </div>
      <button className="db-btn" data-testid="detect-agents" onClick={refresh} disabled={!!busy}>
        <RefreshIcon />{busy === "scan" ? "检测中…" : "重新检测"}
      </button>
    </div>
    <div className="ag-service">
      <strong>本机服务</strong><code>{endpoint}</code>
      <span title={probe?.message} className={ready ? "is-ready" : ""}>
        {ready ? "协议探测通过" : state?.kernel.state === "stopped" ? "内核已停止" : probe ? "协议未连通" : "尚未探测"}
      </span>
    </div>
    {(error || status?.error) && <p role="alert">{error || status?.error}</p>}
    <section className="db-section-card ag-list" aria-busy={!!busy}>
      <header><h2>已发现的客户端 <span>{agents.length}</span></h2>
        {status?.checkedAt && <small>上次检测 {new Date(status.checkedAt).toLocaleTimeString()}</small>}
      </header>
      {!agents.length && <p>{busy || !status ? "正在查找本机客户端…" : "未发现支持的客户端。安装后首次启动客户端，再点重新检测。"}</p>}
      {["已连接", "可一键连接", "手动连接", "需核对"].map(label => {
        const members = agents.filter(agent => group(agent) === label);
        return members.length ? <React.Fragment key={label}>
          <h3 className="ag-group">{label} · {members.length}</h3>
          {members.map(agent => <div key={agent.id} className="ag-row" data-agent={agent.id}>
        <details>
          <summary>
            <ChevronRightIcon size={13} />
            <strong>{agent.name}</strong>
            <small>{agent.source === "本机配置" ? "仅发现配置" : agent.source}</small>
          </summary>
          <div className="ag-detail">
            <div>发现位置 <code>{agent.evidence}</code></div>
            {agent.config && agent.config !== agent.evidence && <div>用户配置 <code>{agent.config}</code></div>}
            {agent.kind === "switch" && <div>仅管理 dashbear-research。独立探测不代表该客户端会话已加载工具。</div>}
            {agent.kind === "manual" && agent.id !== "mcode" && <div>服务名 dashbear-research，使用 Streamable HTTP。认证头 Authorization 使用 Bearer 和当前客户端的 DASHBEAR_KERNEL_TOKEN 值。</div>}
          </div>
        </details>
        {agent.hint && <div className="ag-hint">{agent.hint}</div>}
        <div className="ag-control">
          {busy === agent.id ? <small role="status">处理中…</small> :
            <small>{agent.kind === "blocked" ? "需核对" : agent.needsHeader ? "待更新" :
              agent.registered ? "已登记" : agent.kind === "manual" ? "手动连接" : "未登记"}</small>}
          {agent.kind === "switch" && <LinkSwitch label={agent.name + " MCP"} enabled={!!agent.registered} agentId={agent.id} busy={!!busy} change={value => change(agent, value)} />}
          {agent.kind === "manual" && <button className="db-btn" disabled={!!busy || !endpoint} onClick={() => copy(agent)}>
            <CopyIcon size={13} />{agent.id === "mcode" ? "复制配置" : "复制地址"}
          </button>}
        </div>
          </div>)}
        </React.Fragment> : null;
      })}
    </section>
    {agents.length > 0 && <p className="db-page-subtitle">连接后，重启客户端，在项目中新建会话并发送「把这个项目注册成课题」。</p>}
  </div>;
}
