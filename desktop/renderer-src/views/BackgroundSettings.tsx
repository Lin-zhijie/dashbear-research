import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BackgroundAgent, MemorySettings, MemoryTarget, MemoryView } from "../topic-memory.js";
import type { TopicRecord } from "../types.js";
import { ClientNotice, MemoryControls, MemoryPrompts, useTargetPicker, validMemorySettings } from "./MemorySettings.js";

interface Props {
  section: "background" | "memory";
  topics: Pick<TopicRecord, "id" | "title">[];
  topicId: string;
  selectTopic: (id: string) => void;
  focusPrompts?: boolean;
  onEdit: (state: "clean" | "dirty" | "saving") => void;
}

interface EditorProps<View, Value> {
  read: () => Promise<View>;
  saved: (view: View) => Value;
  save: (view: View, value: Value) => Promise<View>;
  valid?: (value: Value, view: View) => boolean;
  children: (view: View, value: Value, update: (value: Value) => void) => React.ReactNode;
  onEdit: Props["onEdit"];
}

// 每个课题独立挂载。离开时取消订阅读取结果，保存时始终使用草稿对应的版本。
export function Editor<View, Value>({ read, saved, save, valid, onEdit, children }: EditorProps<View, Value>) {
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
  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      setView(await save(view, value));
      setDraft(undefined);
      setNotice("更改已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  return <fieldset disabled={saving}>
    {children(view, value, update)}
    <footer>
      {error && <small role="alert">{error}</small>}
      <div className="tm-line">
        <small role="status">{saving ? "正在保存…" : dirty ? "有未保存的更改" : notice}</small>
        <button className="db-btn" disabled={!dirty} onClick={() => update()}>还原修改</button>
        <button className="db-btn db-btn-primary" disabled={!dirty || (valid && !valid(value, view))}
          onClick={submit}>保存更改</button>
      </div>
    </footer>
  </fieldset>;
}

export function BackgroundControls({ view, target, update }: {
  view: BackgroundAgent;
  target: MemoryTarget;
  update: (next: MemoryTarget) => void;
}) {
  const picker = useTargetPicker(view.providers, target);
  return <section className="db-section-card">
    {picker("通用后台 Agent", target, update)}
    <p>用于提炼和整理课题记忆，启用 AI 听写整理时也会用它校对听写稿。保存后，工作台会将新发现的工具异常交给后台 Agent 分析，合并重复报告，并允许工具自动修复插件元数据。</p>
    <p>后台任务会额外消耗额度，建议选择轻量、低成本的模型。问答、记忆或异常摘要可能发送给模型服务商。</p>
    <p>未设置时不自动处理工具异常。已单独指定模型的课题仍可使用记忆功能。</p>
    <ClientNotice targets={[target]} />
  </section>;
}

function Prompts({ focus, ...props }: React.ComponentProps<typeof MemoryPrompts> & { focus?: boolean }) {
  const anchor = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focus) anchor.current?.scrollIntoView({ block: "start" });
  }, [focus]);
  return <section className="db-section-card" ref={anchor}>
    <h3>记忆提示词</h3>
    <MemoryPrompts {...props} />
  </section>;
}

const readBackground = () => window.dashbear.chat.readBackgroundAgent();

export default function BackgroundSettings({ section, topics, topicId, selectTopic, focusPrompts, onEdit }: Props) {
  const readTopic = React.useCallback(() => window.dashbear.chat.readTopicMemory({ topicId }), [topicId]);
  const selected = topics.some(topic => topic.id === topicId);
  const global = section === "background";
  return <div className="db-page-scroll tm-settings" data-testid={"settings-" + section}>
    <div className="db-page-header">
      <div>
        <h1>{global ? "后台 Agent" : "课题记忆"}</h1>
        <p className="db-page-subtitle">{global ? "设置本机后台任务的默认模型与推理强度，不改变主聊天。" : "设置和提示词仅对本机所选课题生效。"}</p>
      </div>
      {!global && <select aria-label="选择课题" value={selected ? topicId : ""} onChange={e => selectTopic(e.target.value)}>
        {!selected && <option value="">请选择课题</option>}
        {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.title}</option>)}
      </select>}
    </div>
    {global ? <Editor<BackgroundAgent, MemoryTarget> onEdit={onEdit}
      read={readBackground} saved={view => view.target}
      save={(view, target) => window.dashbear.chat.configureBackgroundAgent({ target, version: view.version })}>
      {(view, target, update) => <BackgroundControls view={view} target={target} update={update} />}
    </Editor> : selected ? <Editor<MemoryView, MemorySettings> key={topicId} onEdit={onEdit}
      read={readTopic} saved={view => view.settings} valid={(value, view) => validMemorySettings(value, view.defaultTarget)}
      save={(view, settings) => window.dashbear.chat.configureTopicMemory({ topicId, settingsVersion: view.settingsVersion, settings })}>
      {(view, settings, update) => <>
        <section className="db-section-card"><MemoryControls view={view} settings={settings} update={update} /></section>
        <Prompts view={view} settings={settings} update={update} focus={focusPrompts} />
      </>}
    </Editor> : <p>{topics.length ? "选择课题后可调整记忆设置。" : "请先建立课题。"}</p>}
  </div>;
}
