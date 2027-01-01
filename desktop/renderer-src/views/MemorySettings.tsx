import React, { useEffect, useRef, useState } from "react";
import type { CachedCatalogModel, ChatProvider, ModelCatalogSnapshot } from "../chat-types.js";
import type { MemoryTarget } from "../topic-memory.js";
import { useLocalAgents } from "./localAgents.js";
import { providers } from "./sessions/logic.js";
import { AgentSelect, ModelSelect, mergeCatalogModels } from "./ModelPicker.js";
import { ToolIcon } from "./ToolIcon.js";
import { RefreshIcon } from "../icons.js";
import "./topic-memory.css";

type Directory = { models: CachedCatalogModel[]; loading?: boolean; error?: string };

export async function readMemoryModels(
  provider: ChatProvider,
  refresh: boolean,
  read: (input: { provider: ChatProvider; refresh: boolean }) => Promise<ModelCatalogSnapshot>,
): Promise<Directory> {
  const snapshot = await read({ provider, refresh });
  const models = mergeCatalogModels(provider, snapshot);
  if (!refresh && !models.length && !snapshot.error) return readMemoryModels(provider, true, read);
  return { models, ...(snapshot.error ? { error: snapshot.error } : {}) };
}

function useMemoryModels(provider?: ChatProvider) {
  const [directories, setDirectories] = useState<Partial<Record<ChatProvider, Directory>>>({});
  const requested = useRef(new Set<ChatProvider>());
  function load(provider: ChatProvider, refresh = false) {
    if (!refresh && requested.current.has(provider)) return;
    requested.current.add(provider);
    const recent = mergeCatalogModels(provider, null);
    setDirectories(prev => ({
      ...prev, [provider]: { models: prev[provider]?.models ?? recent, loading: true },
    }));
    void readMemoryModels(provider, refresh, input => window.dashbear.chat.listModelCatalog(input))
      .then(result => setDirectories(prev => ({ ...prev, [provider]: result })))
      .catch(error => setDirectories(prev => ({
        ...prev, [provider]: { models: prev[provider]?.models ?? [], error: String(error) },
      })));
  }
  useEffect(() => {
    if (provider) load(provider);
  }, [provider]);
  return { directories, load };
}

export function TargetPicker({ available, target, change, enroll }: {
  available: string[];
  target: MemoryTarget;
  change: (next: MemoryTarget) => void;
  enroll: boolean;
}) {
  const { ids, pending, failed } = useLocalAgents();
  const options = ids.filter(id => available.includes(id));
  const { provider, model, effort } = target;
  const agent = options.find(p => p === provider);
  const { directories, load } = useMemoryModels(agent);
  const title = "通用后台 Agent";
  const directory = agent && directories[agent];
  return <section aria-label={title}>
    <strong>{title}</strong>
    <div className="tm-line tm-picker">
      {agent && <ToolIcon kind={agent} />}
      <AgentSelect provider={agent} options={options} ariaLabel={title}
        allowEmpty emptyLabel="未设置" onChange={next => change({ provider: next ?? "", model: "", effort: "" })} />
      {agent && <>
        <ModelSelect key={agent} provider={agent} models={directory?.models ?? []}
          model={model} effort={effort} ariaLabel={title} probing={!!directory?.loading}
          onChange={next => change({ provider, model: next.model ?? "", effort: next.effort ?? "" })} />
        <button type="button" className="db-btn db-btn-ghost" disabled={directory?.loading}
          aria-label={title + "刷新模型"} title={"刷新 " + providers[agent] + " 模型"} onClick={() => load(agent, true)}>
          <RefreshIcon size={15} />
        </button>
      </>}
    </div>
    {!options.length && <small role="status">{pending ? "正在检测本机 CLI…" : failed ? "检测未完成，请在「Agent 管理」重试。" : "未发现支持后台任务的本机 CLI。"}</small>}
    {provider && !agent && !pending && !enroll && <small>之前选择的 Agent 当前不可用，已保留原设置。</small>}
    {provider && !agent && !pending && !enroll && <button type="button" className="db-btn db-btn-ghost"
      onClick={() => change({ provider: "", model: "", effort: "" })}>清除原设置</button>}
    {directory?.error ? <small role="alert">读取模型失败，仍可使用 CLI 默认模型。{directory.error}</small>
      : directory && !directory.loading && !directory.models.length && <small>暂无模型列表，可使用 CLI 默认模型。</small>}
  </section>;
}

export function ClientNotice({ target }: { target: MemoryTarget }) {
  return ["agy", "mcode", "opencode"].includes(target.provider)
    ? <p>所选 CLI 可能加载本机规则、调用内置工具并保留本地会话。DashBear 会拒绝后台授权请求，无法阻止客户端自行执行已获准的操作。</p>
    : null;
}
