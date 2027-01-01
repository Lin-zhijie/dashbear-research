import React, { useEffect, useLayoutEffect, useState } from "react";
import type { BackgroundAgent, MemoryTarget } from "../topic-memory.js";
import { ClientNotice, TargetPicker } from "./MemorySettings.js";
import { LinkSwitch } from "./AgentConnections.js";
import { detectLocalAgents, useLocalAgents } from "./localAgents.js";

interface Props {
  section: "background" | "memory";
  enroll: boolean;
  onNavigate: (section: "background" | "memory" | "agents", enable?: boolean) => void;
  onEnrolled: () => void;
  onEdit: (state: "clean" | "dirty" | "saving") => void;
}

interface EditorProps<View, Value> {
  read: () => Promise<View>;
  saved: (view: View) => Value;
  save: (view: View, value: Value) => Promise<View>;
  valid?: (value: Value, view: View) => boolean;
  immediate?: boolean;
  action?: { label: string; cancel: () => void };
  children: (view: View, value: Value, update: (value: Value) => void, saving: boolean) => React.ReactNode;
  onEdit: Props["onEdit"];
}

// 离开时取消订阅读取结果，保存时始终使用草稿对应的版本。
export function Editor<View, Value>({ read, saved, save, valid, onEdit, children, immediate, action }: EditorProps<View, Value>) {
  const [view, setView] = useState<View>();
  const [draft, setDraft] = useState<Value>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const dirty = draft !== undefined && !!view && JSON.stringify(draft) !== JSON.stringify(saved(view));
  useLayoutEffect(() => {
    onEdit(saving ? "saving" : dirty ? "dirty" : "clean");
  }, [saving, dirty, onEdit]);
  useEffect(() => {
    let stale = false;
    setError("");
    read().then(data => { if (!stale) setView(data); })
      .catch(err => { if (!stale) setError(String(err)); });
    return () => { stale = true; };
  }, [read, attempt]);
  if (!view) return error
    ? <p role="alert">{error} <button className="db-btn" onClick={() => setAttempt(attempt + 1)}>重试</button></p>
    : <p role="status">正在读取设置…</p>;

  function update(value?: Value) {
    setDraft(value);
    setNotice("");
    setError("");
  }
  const value = draft ?? saved(view);
  const submit = async (next: Value) => {
    setSaving(true);
    setError("");
    try {
      setView(await save(view, next));
      setDraft(undefined);
      if (!immediate) setNotice("更改已保存");
    } catch (err) {
      // 其他窗口可能已切换后台 Agent。即时开关没有待保存草稿，失败后回读真实状态。
      if (immediate) {
        try { setView(await read()); } catch { setView(undefined); }
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  return <fieldset disabled={saving}>
    {children(view, value, immediate ? submit : update, saving)}
    {immediate ? (error && <p role="alert">{error}</p>) : <footer>
      {error && <small role="alert">{error}</small>}
      <div className="tm-line">
        <small role="status">{saving ? "正在保存…" : dirty ? "有未保存的更改" : notice}</small>
        {action ? <button className="db-btn" onClick={action.cancel}>取消</button>
          : <button className="db-btn" disabled={!dirty} onClick={() => update()}>还原修改</button>}
        <button className="db-btn db-btn-primary" disabled={(!dirty && !action) || (valid && !valid(value, view))}
          onClick={() => void submit(value)}>{action?.label ?? "保存更改"}</button>
      </div>
    </footer>}
  </fieldset>;
}

export function experienceBlock(view: BackgroundAgent, ids: string[], failed: boolean) {
  const { provider } = view.target;
  if (!provider) return "尚未设置后台 Agent。";
  if (!view.enhancementProviders.includes(provider)) return "当前后台 Agent 无法安全禁用内置工具，请选择支持体验增强的客户端。";
  if (failed) return "未能检测本机客户端。";
  if (!ids.includes(provider)) return "所选后台 Agent 当前不可用。";
}

export function ExperienceControls({ view, saving, toggle, onNavigate }: Pick<Props, "onNavigate"> & {
  view: BackgroundAgent;
  saving: boolean;
  toggle: (enabled: boolean) => void;
}) {
  const { ids, pending, failed } = useLocalAgents();
  const enabled = view.experience.enabled;
  const reason = experienceBlock(view, ids, failed);
  const checking = pending && !!view.target.provider;
  return <section className="db-section-card">
    <div className="tm-line">
      <strong className="tm-experience-title">下一句建议与课题记忆</strong>
      <LinkSwitch label="体验增强" enabled={enabled} busy={saving || (!enabled && checking)}
        change={next => next && reason ? onNavigate("background", true) : toggle(next)} />
    </div>
    <p>为所有课题提供下一句建议，自动记住已确认的约定，并定期整理记忆。建议不会自动发送。</p>
    <p>开启后，近期文字问答和需要整理的记忆会交给已设置的后台 Agent，可能额外消耗额度。新记忆默认保存在本机。</p>
    {enabled && <p>关闭后不再带入记忆，已保存的内容仍可查看和管理。已发送给服务商的内容无法收回。</p>}
    {checking && <small role="status">正在检测本机客户端…</small>}
    {!checking && reason && view.target.provider && <p role="status">{reason}{enabled && "新请求已暂停。"}
      <button className="db-btn db-btn-ghost" onClick={() => onNavigate("background", !enabled)}>设置后台 Agent</button>
    </p>}
  </section>;
}

export function BackgroundControls({ view, target, update, enroll, onNavigate }: Pick<Props, "enroll" | "onNavigate"> & {
  view: BackgroundAgent;
  target: MemoryTarget;
  update: (next: MemoryTarget) => void;
}) {
  const { ids, pending } = useLocalAgents();
  const available = enroll ? view.enhancementProviders : view.providers;
  const unsupported = target.provider && !view.enhancementProviders.includes(target.provider);
  return <section className="db-section-card">
    {enroll && <p><strong>设置后台 Agent 后，将为所有课题开启体验增强。</strong>
      {unsupported ? "原客户端无法安全禁用内置工具，请重新选择。" : "这里只列出可安全禁用内置工具的客户端。"}</p>}
    <TargetPicker available={available} target={target} change={update} enroll={enroll} />
    {!pending && (!ids.some(id => available.includes(id)) || (target.provider && !ids.some(id => id === target.provider))) &&
      <div className="tm-line">
        <button className="db-btn" onClick={() => onNavigate("agents")}>前往 Agent 管理</button>
        <button className="db-btn db-btn-ghost" onClick={() => void detectLocalAgents(true)}>重新检测</button>
      </div>}
    {view.experience.enabled && <p>{unsupported || !target.provider
      ? "保存此选择会同时关闭体验增强。"
      : "此设置也用于已开启的体验增强。更换后，未发送的问答不会转交给新模型。"}</p>}
    <p>设置后，工作台会将新发现的工具异常交给后台 Agent 分析，合并重复报告，并允许工具自动修复插件元数据。</p>
    <p>后台任务会额外消耗额度，建议选择轻量、低成本的模型。异常摘要和开启体验增强后的文字问答、记忆可能发送给模型服务商。</p>
    {!enroll && <ClientNotice target={target} />}
  </section>;
}

const readBackground = () => window.dashbear.chat.readBackgroundAgent();

export default function BackgroundSettings({ section, enroll, onNavigate, onEnrolled, onEdit }: Props) {
  const global = section === "background";
  const { ids, pending, failed } = useLocalAgents();
  return <div className="db-page-scroll tm-settings" data-testid={"settings-" + section}>
    <div className="db-page-header">
      <div>
        <h1>{global ? "后台 Agent" : "体验增强"}</h1>
        <p className="db-page-subtitle">{global ? "设置本机后台任务的模型与推理强度，不改变主聊天。" : "适用于本机已有和新建的全部课题。"}</p>
      </div>
    </div>
    {global ? <Editor<BackgroundAgent, MemoryTarget> onEdit={onEdit}
      read={readBackground} saved={view => view.target}
      action={enroll ? { label: "保存并开启体验增强", cancel: () => onNavigate("memory") } : undefined}
      valid={(target, view) => !enroll || (!pending && !experienceBlock({ ...view, target }, ids, failed))}
      save={async (view, target) => {
        const next = await window.dashbear.chat.configureBackgroundAgent({ target, version: view.version,
          ...(enroll && { enableExperience: view.experience.version }) });
        if (enroll) onEnrolled();
        return next;
      }}>
      {(view, target, update) => <BackgroundControls {...{ view, target, update, enroll, onNavigate }} />}
    </Editor> : <Editor<BackgroundAgent, boolean> onEdit={onEdit} immediate
      read={readBackground} saved={view => view.experience.enabled}
      save={(view, enabled) => window.dashbear.chat.configureExperience({
        enabled, version: view.experience.version, backgroundVersion: view.version,
      })}>
      {(view, _, toggle, saving) => <ExperienceControls {...{ view, saving, onNavigate, toggle }} />}
    </Editor>}
  </div>;
}
