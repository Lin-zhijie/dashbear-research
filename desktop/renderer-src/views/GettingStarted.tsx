
import React, { useEffect, useState } from "react";
import { BrandMark, CloseIcon, SparklesIcon } from "../icons.js";
import type { ManagerState } from "../types.js";
import type { MemoryTarget } from "../topic-memory.js";
import { AgentList } from "./AgentList.js";
import { useLocalAgents } from "./localAgents.js";
import { providers } from "./sessions/logic.js";
import "./getting-started.css";

const dismissalKey = "dashbear.gettingStarted.dismissed";
// The kernel may already have registered the bundled walkthrough on first launch.
export function hasResearchTopics(topics: readonly { workspaceRoot: string }[]) {
  return topics.some(topic => !/(?:^|[\\/])(?:examples|topics)[\\/]seed-is-all-you-need[\\/]?$/i.test(topic.workspaceRoot));
}
export function showOnFirstVisit(hasTopics: boolean) {
  try { return !hasTopics && !localStorage.getItem(dismissalKey); }
  catch { return !hasTopics; }
}
export function rememberDismissal() {
  try { localStorage.setItem(dismissalKey, "1"); } catch { /* Session-only dismissal. */ }
}

export interface GuideProps {
  state: ManagerState | null;
  settingsOpen: boolean;
  hasTopics: boolean;
  openSettings: (section: "background" | "mcp") => void;
  dismiss: () => void;
}

function Step({ index, done, title, optional, children }: {
  index: number; done: boolean; title: string; optional?: boolean; children: React.ReactNode;
}) {
  return <li className={done ? "is-done" : undefined}>
    <span className="db-guide-index" aria-label={done ? "已完成" : "第 " + index + " 步"}>{done ? "✓" : index}</span>
    <div><h3>{title}{optional && <small>可选</small>}</h3>{children}</div>
  </li>;
}

export function GettingStarted({ state, settingsOpen, openSettings, hasTopics, dismiss, manual, withAi }: GuideProps & {
  manual: () => void;
  withAi?: () => void;
}) {
  const { ids, pending } = useLocalAgents();
  const [target, setTarget] = useState<MemoryTarget>();
  const [readFailed, setReadFailed] = useState(false);
  useEffect(() => {
    if (settingsOpen) return;
    let active = true;
    void window.dashbear.chat.readBackgroundAgent().then(view => {
      if (active) { setTarget(view.target); setReadFailed(false); }
    }, () => { if (active) setReadFailed(true); });
    return () => { active = false; };
  }, [settingsOpen]);
  const background = ids.find(id => id === target?.provider);
  const connected = state?.agentStatus?.agents.filter(a => a.registered && !a.needsHeader && a.kind !== "blocked") ?? [];
  const found = ids.length > 0;
  return <section className="db-guide" data-testid="getting-started" aria-labelledby="db-guide-title">
    <header>
      <BrandMark size={44} />
      <div><h2 id="db-guide-title">从第一个课题开始</h2>
        <p>让 AI 读懂项目，把每次研究的过程和结果留在一起。</p></div>
      <button type="button" className="db-icon-btn" title="关闭引导，可在设置中重新打开" aria-label="关闭引导" onClick={dismiss}><CloseIcon size={16} /></button>
    </header>
    <ol>
      <Step index={1} title="发现本机 Agent" done={found}>
        <p>DashBear 的 AI 功能依赖本机命令行工具（CLI）。自动检测后即可选择，账号和额度由对应服务提供。</p>
        <AgentList />
      </Step>
      <Step index={2} title="连接原来的 AI" optional done={!!connected.length}>
        <p>连接 MCP 后，可以在你原本的 AI 中使用 DashBear。只在工作台里用 AI 可以跳过。</p>
        <div className="db-guide-actions">
          <button type="button" className="db-btn" onClick={() => openSettings("mcp")}>MCP 连接</button>
          {!!connected.length && <span>已登记 · {connected.map(a => a.name).join("、")}</span>}
        </div>
      </Step>
      <Step index={3} title="设置后台 Agent" optional done={!!background && !readFailed}>
        <p>选择分析工具异常的后台模型。开启体验增强后，下一句建议和记忆也将使用它。后台任务可能向服务商发送材料并消耗额度。</p>
        <div className="db-guide-actions">
          <button type="button" className="db-btn" onClick={() => openSettings("background")}>设置后台 Agent</button>
          <span>{readFailed ? "暂时无法读取后台设置" : background ?
            [providers[background], target?.model || "默认模型", target?.effort].filter(Boolean).join(" · ") :
            target?.provider ? "之前选择的 Agent 当前不可用" : target ? "未设置" : ""}</span>
        </div>
      </Step>
      <Step index={4} title={hasTopics ? "再建一个课题" : "建立第一个课题"} done={hasTopics}>
        <p>{found ? "告诉 AI 你想研究什么，或直接选择已有的项目文件夹。" : "可以先选择项目文件夹。发现 CLI 后，还能让 AI 帮忙建课题。"}</p>
        <div className="db-guide-actions">
          {found && withAi && <button type="button" className="db-btn db-btn-primary" onClick={withAi}><SparklesIcon />AI 建课题</button>}
          <button type="button" className={"db-btn" + (found ? "" : " db-btn-primary")} onClick={manual}>选择已有文件夹</button>
        </div>
      </Step>
    </ol>
    <footer><span>{pending ? "正在检查本机环境…" : "可随时从「设置 → 使用引导」重新打开。"}</span>
      <button type="button" className="db-btn db-btn-ghost" onClick={dismiss}>{hasTopics ? "完成" : "跳过引导"}</button>
    </footer>
  </section>;
}
