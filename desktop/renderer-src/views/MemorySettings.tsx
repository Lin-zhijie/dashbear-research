import React, { useEffect, useRef, useState } from "react";
import type { CachedCatalogModel, ChatProvider, ModelCatalogSnapshot } from "../chat-types.js";
import type { MemoryView, MemorySettings, MemoryTarget } from "../topic-memory.js";
import { memoryTarget, validMemoryLimits } from "../topic-memory.js";
import { useLocalAgents } from "./localAgents.js";
import { providers } from "./sessions/logic.js";
import { AgentSelect, ModelSelect, mergeCatalogModels } from "./ModelPicker.js";
import { ToolIcon } from "./ToolIcon.js";
import { RefreshIcon } from "../icons.js";
import "./topic-memory.css";

interface Props {
  view: MemoryView;
  settings: MemorySettings;
  update: (settings: MemorySettings) => void;
}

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

function useMemoryModels(first?: ChatProvider, second?: ChatProvider) {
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
    if (first) load(first);
    if (second) load(second);
  }, [first, second]);
  return { directories, load };
}

export function useTargetPicker(available: string[], primary: MemoryTarget, tidy?: MemoryTarget | null, fallback?: MemoryTarget) {
  const { ids, pending, failed } = useLocalAgents();
  const options = ids.filter(id => available.includes(id));
  const selected = (id?: string) => options.find(p => p === id);
  const { directories, load } = useMemoryModels(selected(primary.provider), selected(tidy?.provider));
  return function picker(title: string, target: MemoryTarget, change: (next: MemoryTarget) => void) {
    const { provider, model, effort } = target;
    const agent = selected(provider);
    const directory = agent && directories[agent];
    return <section aria-label={title}>
      <strong>{title}</strong>
      <div className="tm-line tm-picker">
        {agent && <ToolIcon kind={agent} />}
        <AgentSelect provider={agent} options={options} ariaLabel={title.endsWith("Agent") ? title : title + " Agent"}
          allowEmpty emptyLabel={fallback ? "跟随默认" : "未设置"} onChange={next => change({ provider: next ?? "", model: "", effort: "" })} />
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
      {provider && !agent && !pending && <small>之前选择的 Agent 当前不可用，已保留原设置。</small>}
      {fallback && !provider && <small>全局默认 · {selected(fallback.provider)
        ? [providers[fallback.provider as ChatProvider] || fallback.provider, fallback.model || "默认模型", fallback.effort || "默认强度"].join(" · ")
        : fallback.provider ? "当前不可用" : "尚未设置后台 Agent，可为本课题单独选择。"}</small>}
      {!fallback && provider && !agent && !pending && <button type="button" className="db-btn db-btn-ghost"
        onClick={() => change({ provider: "", model: "", effort: "" })}>清除原设置</button>}
      {fallback && provider && <button type="button" className="db-btn db-btn-ghost"
        aria-label={title + "恢复默认"} onClick={() => change({ provider: "", model: "", effort: "" })}>恢复默认</button>}
      {directory?.error ? <small role="alert">读取模型失败，仍可使用 CLI 默认模型。{directory.error}</small>
        : directory && !directory.loading && !directory.models.length && <small>暂无模型列表，可使用 CLI 默认模型。</small>}
    </section>;
  };
}

export function ClientNotice({ targets }: { targets: MemoryTarget[] }) {
  return targets.some(target => ["agy", "mcode", "opencode"].includes(target.provider))
    ? <p>所选 CLI 可能加载本机规则、调用内置工具并保留本地会话。DashBear 会拒绝后台授权请求，无法阻止客户端自行执行已获准的操作。</p>
    : null;
}

const unset = { provider: "", model: "", effort: "" };

export function validMemorySettings(s: MemorySettings, fallback?: MemoryTarget) {
  return validMemoryLimits(s) && (!s.enabled || (
    (!s.autoExtract || !!memoryTarget(s, fallback).provider) &&
    (!s.autoTidy || !!memoryTarget(s.tidyTarget ?? s, fallback).provider)
  ));
}

export function MemoryControls({ view, settings: s, update }: Props) {
  const picker = useTargetPicker(view.providers, s, s.tidyTarget, view.defaultTarget ?? unset);
  const extract = memoryTarget(s, view.defaultTarget);
  const tidy = memoryTarget(s.tidyTarget ?? s, view.defaultTarget);
  return <>
    {([
      ["enabled", "启用课题记忆", "向新上下文提供有效记忆，之后只补充变化。停用后保留记录。"],
      ["autoExtract", "自动提炼", "主聊天累计 6 轮问答或你最后发言满 90 秒后，提炼已完成的纯文字问答。最多回看前 3 轮，容量允许时带入全部未归档记忆。新记忆默认保存在本机。"],
      ["autoTidy", "自动整理", "合并重复的普通记忆，保留例外与来源。收藏不占额度，整理不会改动收藏和人工修订的内容。"],
    ] as const).map(([key, title, hint]) => (
      <label className="tm-switch" key={key}>
        <input type="checkbox" checked={s[key]} onChange={e => update({ ...s, [key]: e.target.checked })} />
        <span><strong>{title}</strong><small>{hint}</small></span>
      </label>
    ))}
    <h3>按普通记忆条数整理</h3>
    <div className="tm-fields">
      {([["warning", "警戒线", "凌晨 3 点"], ["immediate", "立即线", "立即"]] as const).map(([key, label, when]) =>
        <label key={key}>{label}
          <input type="number" min={1} max={10000} required value={s[key] || ""}
            onChange={e => update({ ...s, [key]: Number(e.target.value) })} />
          <small>超过此条数，{when}整理</small>
        </label>)}
    </div>
    {!validMemoryLimits(s) && <p role="alert">请输入 1 至 10000 的整数，立即线须高于警戒线。</p>}
    <h3>记忆模型</h3>
    <p>默认跟随全局后台 Agent。单独选择只影响本机当前课题。提炼和整理可能将问答或记忆发送给模型服务商并额外消耗额度。</p>
    <ClientNotice targets={[extract, tidy]} />
    <label className="tm-switch">
      <input type="checkbox" checked={!!s.tidyTarget} onChange={e => update({ ...s,
        tidyTarget: e.target.checked ? { provider: s.provider, model: s.model, effort: s.effort } : null,
      })} />
      为整理单独选择 Agent、模型和强度
    </label>
    {picker(s.tidyTarget ? "提炼" : "提炼与整理共用", s, next => update({ ...s, ...next }))}
    {s.tidyTarget && picker("整理", s.tidyTarget, tidyTarget => update({ ...s, tidyTarget }))}
    {s.enabled && s.autoExtract && !extract.provider && <p role="alert">请为自动提炼选择 Agent。</p>}
    {s.enabled && s.autoTidy && !tidy.provider && <p role="alert">请为自动整理选择 Agent。</p>}
    <small>更换提炼 Agent 或模型并保存后，已排队的问答不会发往新配置。手动整理沿用整理配置。</small>
  </>;
}

export function MemoryPrompts({ view, settings, update }: Props) {
  return <>
    <p>内置提示词只读。你的补充会随对应任务单独发送，供模型在内置规则内取舍。清空并保存即可恢复默认。</p>
    {(["extract", "tidy"] as const).map(kind => {
      const key = kind === "extract" ? "extractAddition" : "tidyAddition";
      const title = kind === "extract" ? "提炼记忆" : "整理记忆";
      return <section key={kind}>
        <h3>{title}</h3>
        <details>
          <summary>查看内置提示词</summary>
          <pre>{view.prompts[kind]}</pre>
        </details>
        <div className="tm-line">
          <label htmlFor={key}>我的补充</label>
          <small>{settings[key].length} / 8000</small>
          <button type="button" className="db-btn db-btn-ghost" disabled={!settings[key]} aria-label={"清空" + title + "补充"}
            onClick={() => update({ ...settings, [key]: "" })}>清空</button>
        </div>
        <textarea id={key} aria-label={title + "补充"} rows={4} maxLength={8000} value={settings[key]}
          placeholder={kind === "extract" ? "例如，保留研究决定的适用条件和例外。" : "例如，实验条件不同的结论请分开保留。"}
          onChange={e => update({ ...settings, [key]: e.target.value })} />
      </section>;
    })}
  </>;
}
