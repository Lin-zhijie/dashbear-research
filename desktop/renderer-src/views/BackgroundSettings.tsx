import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatProvider } from "../chat-types.js";
import type { BackgroundAgent, MemoryTarget } from "../topic-memory.js";
import { TargetPicker } from "./MemorySettings.js";
import { LinkSwitch } from "./AgentConnections.js";
import { detectLocalAgents, useLocalAgents } from "./localAgents.js";
import { providers } from "./sessions/logic.js";
import { SettingGroup, SettingRow } from "./SettingRow.js";

interface Props {
  onNavigate: (section: "agents") => void;
  onEdit: (state: "clean" | "dirty" | "saving") => void;
}

interface EditorProps<View, Value> {
  read: () => Promise<View>;
  saved: (view: View) => Value;
  save: (view: View, value: Value) => Promise<View>;
  children: (view: View, value: Value, update: (value: Value) => void, saving: boolean) => React.ReactNode;
  onEdit: Props["onEdit"];
}

// 草稿始终与读取时的版本绑定，离开时丢弃未完成的读取结果。
function useEditor<View, Value>(read: () => Promise<View>, saved: (view: View) => Value, onEdit: Props["onEdit"]) {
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

  function update(value?: Value) {
    setDraft(value);
    setNotice("");
    setError("");
  }
  async function submit(save: () => Promise<View>, immediate = false) {
    setSaving(true);
    setError("");
    try {
      setView(await save());
      setDraft(undefined);
      setNotice("更改已保存");
      return true;
    } catch (err) {
      // 即时开关没有待保存草稿。若其他窗口已更改配置，回读真实状态。
      if (immediate) {
        try { setView(await read()); } catch { setView(undefined); }
      }
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSaving(false);
    }
  }
  const placeholder = error
    ? <p role="alert">{error} <button className="db-btn" onClick={() => setAttempt(attempt + 1)}>重试</button></p>
    : <p role="status">正在读取设置…</p>;
  const status = saving ? "正在保存…" : dirty ? "有未保存的更改" : notice;
  return { view, draft, update, submit, saving, dirty, error, placeholder, status };
}

export function Editor<View, Value>({ read, saved, save, onEdit, children }: EditorProps<View, Value>) {
  const { view, draft, update, submit, saving, dirty, error, placeholder, status } = useEditor(read, saved, onEdit);
  if (!view) return placeholder;
  const value = draft ?? saved(view);
  return <fieldset disabled={saving}>
    {children(view, value, update, saving)}
    <footer>
      {error && <small role="alert">{error}</small>}
      <div className="tm-line">
        <small role="status">{status}</small>
        <button className="db-btn" disabled={!dirty} onClick={() => update()}>还原修改</button>
        <button className="db-btn db-btn-primary" disabled={!dirty}
          onClick={() => void submit(() => save(view, value))}>保存更改</button>
      </div>
    </footer>
  </fieldset>;
}

export function experienceBlock(view: BackgroundAgent, ids: string[], failed: boolean) {
  const { provider } = view.target;
  if (!provider) return "尚未设置后台 Agent。";
  if (failed) return "未能检测本机客户端。";
  if (!ids.includes(provider)) return "所选后台 Agent 当前不可用。";
}

export function ExperienceControls({ view, saving, toggle, configure }: {
  view: BackgroundAgent;
  saving: boolean;
  toggle: (enabled: boolean) => void;
  configure: () => void;
}) {
  const { ids, pending, failed } = useLocalAgents();
  const enabled = view.experience.enabled;
  const reason = experienceBlock(view, ids, failed);
  return <SettingRow label="体验增强" data-setting-anchor="memory"
    description={<>为所有课题提供下一句建议和记忆整理。近期文字问答和记忆可能发给模型服务商，额外消耗额度。
      {!pending && reason && view.target.provider && <span className="tm-block" role="status">{reason}已保留原设置。</span>}
    </>}
    help="主聊天每次答复后，后台 Agent 一起生成建议和提取记忆。带材料的问答只取可见文字，可能包含材料内容。内部派工交接不触发。建议不会自动发送，记忆会定期整理。新记忆默认按课题保存在本机。关闭后停止使用记忆，已有内容仍可管理，已发给服务商的内容无法收回。">
    <LinkSwitch label="体验增强" enabled={enabled} busy={saving}
      change={next => next && !view.target.provider ? configure() : toggle(next)} />
  </SettingRow>;
}

export function BackgroundControls({ view, target, update, enroll, onNavigate }: Pick<Props, "onNavigate"> & {
  view: BackgroundAgent;
  target: MemoryTarget;
  enroll: boolean;
  update: (next: MemoryTarget) => void;
}) {
  const { ids, pending } = useLocalAgents();
  const available = view.providers;
  return <>
    {enroll && <small role="status">保存后将为所有课题开启体验增强。</small>}
    <TargetPicker available={available} target={target} change={update} enroll={enroll} />
    {!pending && (!ids.some(id => available.includes(id)) || (target.provider && !ids.some(id => id === target.provider))) &&
      <div className="tm-line">
        <button className="db-btn" onClick={() => onNavigate("agents")}>前往 Agent 管理</button>
        <button className="db-btn db-btn-ghost" onClick={() => void detectLocalAgents(true)}>重新检测</button>
      </div>}
    {view.experience.enabled && <small>{!target.provider
      ? "保存此选择会同时关闭体验增强。"
      : "更换后，未发送的问答不会转交给新模型。"}</small>}
  </>;
}

export function BackgroundRow({ target, editing, saving, edit }: {
  target: MemoryTarget;
  editing: boolean;
  saving: boolean;
  edit: () => void;
}) {
  const { provider, model, effort } = target;
  const summary = [providers[provider as ChatProvider] || provider, model || "默认模型", effort].filter(Boolean).join(" · ");
  return <SettingRow label="后台 Agent" data-setting-anchor="background"
    description="分析工具异常。异常摘要可能发给模型服务商，额外消耗额度。"
    help="工作台会合并重复报告，并允许工具自动修复插件元数据。建议选择轻量、低成本的模型。体验增强和听写整理开启后也沿用此选择，不改变主聊天。部分客户端可能保留会话或使用已获授权的内置工具。">
    {provider && <span className="tm-target" title={summary}>{summary}</span>}
    <button type="button" className="db-btn" aria-label={provider ? "更改后台 Agent" : "设置后台 Agent"}
      aria-expanded={editing} disabled={editing || saving}
      onClick={edit}>{provider ? "更改" : "设置"}</button>
  </SettingRow>;
}

const readBackground = () => window.dashbear.chat.readBackgroundAgent();

export default function BackgroundSettings({ onNavigate, onEdit }: Props) {
  const { ids, pending, failed } = useLocalAgents();
  const [mode, setMode] = useState<"edit" | "enroll">();
  const { view, draft, update, submit, saving, dirty, error, placeholder, status } =
    useEditor(readBackground, current => current.target, onEdit);
  const panel = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    if (mode) panel.current?.querySelector("select")?.focus();
  }, [mode]);
  if (!view) return <SettingGroup title="后台任务">{placeholder}</SettingGroup>;
  const target = draft ?? view.target;
  const enroll = mode === "enroll";
  const disabled = enroll ? pending || !!experienceBlock({ ...view, target }, ids, failed) : !dirty;
  const save = async () => {
    const saved = await submit(() => window.dashbear.chat.configureBackgroundAgent({
      target, version: view.version, ...(enroll && { enableExperience: view.experience.version }),
    }));
    if (saved) setMode(undefined);
  };
  const toggle = (enabled: boolean) => {
    setMode(undefined);
    void submit(() => window.dashbear.chat.configureExperience({
      enabled, version: view.experience.version, backgroundVersion: view.version,
    }), true);
  };
  return <SettingGroup title="后台任务" className="tm-settings">
    <BackgroundRow target={view.target} saving={saving} editing={!!mode} edit={() => { update(); setMode("edit"); }} />
    {mode && <fieldset ref={panel} disabled={saving} className="tm-config" aria-label="设置后台 Agent">
      <BackgroundControls {...{ view, target, update, enroll, onNavigate }} />
      <div className="tm-line">
        <small role="status">{status}</small>
        <button className="db-btn" onClick={() => { update(); setMode(undefined); }}>取消</button>
        <button className="db-btn db-btn-primary" disabled={disabled}
          onClick={() => void save()}>{enroll ? "保存并开启体验增强" : "保存更改"}</button>
      </div>
    </fieldset>}
    <ExperienceControls view={view} saving={saving || dirty || enroll} toggle={toggle}
      configure={() => { update(); setMode("enroll"); }} />
    {error && <p role="alert">{error}</p>}
  </SettingGroup>;
}
