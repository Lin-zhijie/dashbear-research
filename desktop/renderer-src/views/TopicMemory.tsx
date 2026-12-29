import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CloseIcon, RefreshIcon } from "../icons.js";
import type { ChatProvider } from "../chat-types.js";
import { providers } from "./sessions/logic.js";
import type { TopicRecord } from "../types.js";
import type { MemoryChange, MemoryFilter, MemoryItem, MemorySettings, MemoryView } from "../topic-memory.js";
import { memoryDays, memorySummary, memoryUsage, validMemoryLimits } from "../topic-memory.js";
import { MemoryControls, MemoryPrompts } from "./MemorySettings.js";
import "./topic-memory.css";

const tabs = { list: "记忆", history: "变更历史", preview: "带入预览", settings: "后台设置", prompts: "提示词" };
type Tab = keyof typeof tabs;
type Confirm = { message: string; label: string; run: () => void };

interface Props {
  initialTab: Tab;
  topicId: string;
  topics: Pick<TopicRecord, "id" | "title">[];
  selectTopic: (topicId: string) => void;
  close: () => void;
}

export default function TopicMemory({ initialTab, topicId, topics, selectTopic, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState(initialTab);
  const [view, setView] = useState<MemoryView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<Confirm>();
  const [draft, setDraft] = useState<MemorySettings>();
  const [editor, setEditor] = useState<{ id?: string; text: string }>();
  const [query, setQuery] = useState("");
  const [day, setDay] = useState("");
  const [filter, setFilter] = useState<MemoryFilter>("active");
  const updateDraft = (next: MemorySettings) => {
    setDraft(next);
    setNotice("");
  };
  const settingsTab = tab === "settings" || tab === "prompts";
  const selected = topics.some(topic => topic.id === topicId);
  const settings = draft ?? view?.settings;
  const tidy = settings?.tidyTarget ?? settings;
  const dirty = !!editor || !!draft;
  const stats = view && memorySummary(view);
  const usage = React.useMemo(() => memoryUsage(view?.preview ?? ""), [view?.preview]);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!selected) return;
    let stale = false;
    setBusy(true);
    window.dashbear.chat.readTopicMemory({ topicId })
      .then(data => { if (!stale) setView(data); })
      .catch(err => { if (!stale) setError(String(err)); })
      .finally(() => { if (!stale) setBusy(false); });
    return () => { stale = true; };
  }, [topicId, selected]);

  useEffect(() => {
    if (!selected || busy || dirty || confirm || error || !(view?.status.running || view?.status.pending)) return;
    let stale = false;
    const timer = setTimeout(() => {
      window.dashbear.chat.readTopicMemory({ topicId }).then(next => {
        if (stale) return;
        setView(next);
        if (!next.status.running && !next.status.pending) setNotice("");
      }).catch(err => { if (!stale) setError(String(err)); });
    }, view.status.running ? 3000 : 8000);
    return () => { stale = true; clearTimeout(timer); };
  }, [view, selected, busy, dirty, confirm, topicId, error]);

  async function submit(request: () => Promise<MemoryView>, message: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setView(await request());
      setEditor(undefined);
      setDraft(undefined);
      setNotice(message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  function change(change: MemoryChange, message = "") {
    if (!view) return;
    void submit(() => window.dashbear.chat.editTopicMemory({ topicId, version: view.version, change }), message);
  }
  function guard(run: () => void) {
    if (busy) return;
    if (!dirty) return run();
    setConfirm({ message: "有尚未保存的内容。要放弃这些更改吗？", label: "放弃更改", run: () => {
      setEditor(undefined);
      setDraft(undefined);
      run();
    } });
  }
  function dismiss() {
    if (confirm) setConfirm(undefined);
    else if (!view) close();
    else guard(close);
  }
  const editForm = editor && (
    <form className="tm-editor" onSubmit={e => {
      e.preventDefault();
      const text = editor.text.trim();
      if (text) change(editor.id ? { op: "edit", id: editor.id, text } : { op: "add", text }, "记忆已保存");
    }}>
      <textarea autoFocus aria-label="记忆内容" placeholder="用一句话写下决定及其适用条件" rows={2} maxLength={500}
        value={editor.text} onChange={e => setEditor({ ...editor, text: e.target.value.replace(/[\r\n\t\u2028\u2029]+/g, " ") })} />
      <div className="tm-line">
        <small>{editor.id ?? "新增课题记忆"} · {editor.text.length} / 500</small>
        <button type="button" className="db-btn" onClick={() => setEditor(undefined)}>取消</button>
        <button className="db-btn db-btn-primary" disabled={!editor.text.trim()}>保存</button>
      </div>
    </form>
  );

  function row(item: MemoryItem) {
    const { id, text, archived, starred } = item;
    const star = starred ? "取消收藏" : "收藏";
    const local = item.scope === "local";
    const hint = local && !starred ? "收藏后在本机独立保留，清空聊天不再移除这条记忆" : star;
    return <article key={id}>
      {editor?.id === id ? editForm : <>
        <div className="tm-line">
          <button className="tm-star" aria-pressed={starred} aria-label={star + id} title={hint}
            disabled={archived || dirty} onClick={() => change({ op: "star", id, starred: !starred }, local && !starred ? "已独立保存在本机，清空聊天不再移除此条记忆" : "")}>
            {starred ? "★" : "☆"}
          </button>
          <span className="tm-id">{id}</span>
          <span className="tm-text">{text}</span>
          {local && <small>仅本机</small>}
          {!archived && <button className="db-btn db-btn-ghost" disabled={dirty} onClick={() => setEditor({ id, text })}>编辑</button>}
          <button className="db-btn db-btn-ghost" disabled={dirty} onClick={() => change({ op: archived ? "restore" : "archive", id })}>
            {archived ? "恢复" : "归档"}
          </button>
        </div>
        <details>
          <summary>来源与操作</summary>
          <div className="tm-line">
            <span className="tm-text">{item.source || (local ? "本机记录" : "课题日文件 · " + item.day + ".md")} · 第 {item.revision} 版{item.manual && " · 人工修订"}</span>
            {local && <button className="db-btn" disabled={dirty} onClick={() => setConfirm({
              message: "将 " + id + " 保存为课题共享记录？其他使用此课题的人也能读取，将分配新编号，清空聊天不会删除这条记录。",
              label: "保存到课题", run: () => change({ op: "publish", id }),
            })}>保存到课题</button>}
            <button className="db-btn db-btn-danger" disabled={dirty} onClick={() => setConfirm({
              message: "确定忘记 " + id + "？此操作无法撤销。若希望以后恢复，请使用归档。",
              label: "确认忘记", run: () => change({ op: "forget", id }),
            })}>忘记</button>
          </div>
        </details>
      </>}
    </article>;
  }

  const groups = view && tab === "list" ? memoryDays(view.items, filter, query, day) : [];
  return <dialog className="tm-dialog" ref={dialog} aria-label="课题记忆" data-testid="topic-memory"
    onCancel={e => { e.preventDefault(); dismiss(); }} onKeyDown={e => e.stopPropagation()}>
    <header className="tm-line">
      <h2>课题记忆</h2>
      <select aria-label="选择课题" value={selected ? topicId : ""} disabled={busy || !!confirm}
        onChange={e => { const id = e.target.value; guard(() => selectTopic(id)); }}>
        {!selected && <option value="">请选择课题</option>}
        {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.title}</option>)}
      </select>
      <button className="db-icon-btn" title="刷新" aria-label="刷新" disabled={!selected || busy || !!confirm}
        onClick={() => guard(() => void submit(() => window.dashbear.chat.readTopicMemory({ topicId }), "已刷新"))}>
        <RefreshIcon size={15} />
      </button>
      <button className="db-icon-btn" aria-label="关闭课题记忆" onClick={dismiss}><CloseIcon size={16} /></button>
    </header>
    {confirm && <div className="tm-callout tm-line" role="alert">
      <span className="tm-text">{confirm.message}</span>
      <button className="db-btn" autoFocus onClick={() => setConfirm(undefined)}>取消</button>
      <button className="db-btn db-btn-danger" onClick={() => { setConfirm(undefined); confirm.run(); }}>{confirm.label}</button>
    </div>}
    {error && <div className="tm-callout" role="alert">{error}</div>}
    {!selected && <p>{topics.length ? "选择课题，查看记忆和本机设置。" : "请先建立课题。"}</p>}
    {busy && !view && <p role="status">正在读取记忆…</p>}
    {view && settings && stats && selected && <fieldset disabled={busy || !!confirm}>
      <div className="tm-line tm-stats">
        <span>有效 {stats.total} 条</span><span>普通 {stats.ordinary} 条</span>
        <span>收藏 {stats.stars} 条 · 不占额度</span><strong>{stats.action}</strong>
      </div>
      <nav className="tm-line" aria-label="记忆管理">
        {(Object.keys(tabs) as Tab[]).map(id => <button key={id} aria-pressed={id === tab} onClick={() => {
          if (id === tab) return;
          const go = () => { setTab(id); setNotice(""); };
          if (settingsTab && (id === "settings" || id === "prompts")) go();
          else guard(go);
        }}>{tabs[id]}</button>)}
      </nav>
      <div className="tm-scroll" key={tab}>
        {tab === "list" && <>
          <div className="tm-line tm-filters">
            <select aria-label="记忆范围" disabled={dirty} value={filter} onChange={e => setFilter(e.target.value as MemoryFilter)}>
              <option value="active">全部有效</option><option value="stars">收藏</option><option value="archived">已归档</option>
            </select>
            <input type="search" disabled={dirty} aria-label="搜索记忆" value={query} placeholder="搜索编号或正文" onChange={e => setQuery(e.target.value)} />
            <input type="date" disabled={dirty} aria-label="首次保存日期" value={day} onChange={e => setDay(e.target.value)} />
            <button className="db-btn db-btn-primary" disabled={dirty} onClick={() => {
              setDay(""); setFilter("active"); setQuery(""); setEditor({ text: "" });
            }}>＋ 添加</button>
          </div>
          {editor && !editor.id && editForm}
          {groups.map(([date, items]) => <section key={date}><h3>{date} · {items.length} 条</h3>{items.map(row)}</section>)}
          {!groups.length && !editor && <p>{query || day ? "没有匹配的记忆。" : "这里还没有记忆。"}</p>}
        </>}
        {tab === "preview" && <>
          <p>主聊天新上下文预计带入的内容。已有上下文只补充变化。这里不显示历史请求或模型实际接收的内容。</p>
          {settings.enabled && <p>主聊天预计带入约 {usage.tokens.toLocaleString()} Token，占 256K 窗口的 {usage.percent}%。
            按非 ASCII 字符约 1 个、ASCII 每 4 字符约 1 个粗估，含全部收藏。实际用量取决于模型。</p>}
          <pre>{settings.enabled ? view.preview || "暂无有效记忆。" : "课题记忆已停用。"}</pre>
        </>}
        {tab === "history" && <>
          {!view.history.length && <p>暂无变更。</p>}
          {view.history.map(entry => <article key={entry.id}>
            <div className="tm-line">
              <small>{new Date(entry.at).toLocaleString()} · {entry.actor === "user" ? "手动操作" : entry.actor === "tidy" ? "整理" : entry.actor === "extract" ? "提炼" : entry.actor}</small>
              {entry.canUndo && <button className="db-btn" onClick={() => setConfirm({
                message: "撤销这次变更？" + entry.summary, label: "确认撤销", run: () => change({ op: "undo", id: entry.id }),
              })}>撤销</button>}
            </div>
            <span className="tm-text">{entry.summary}</span>
          </article>)}
        </>}
        {tab === "settings" && <MemoryControls view={view} settings={settings} update={updateDraft} />}
        {tab === "prompts" && <MemoryPrompts view={view} settings={settings} update={updateDraft} />}
      </div>
      <footer className="tm-line">
        <small role="status">{busy ? "处理中…" : notice || (settingsTab ? (draft ? "有未保存的更改" : "设置与提示词仅对本机当前课题生效") :
          view.status.error || view.status.result || (view.status.lastRunAt ? "上次运行 " + new Date(view.status.lastRunAt).toLocaleString() : "整理只处理普通记忆"))}</small>
        {settingsTab ? <>
          <button className="db-btn" disabled={!draft} onClick={() => setDraft(undefined)}>还原修改</button>
          <button className="db-btn db-btn-primary" disabled={!draft || !validMemoryLimits(settings)}
            onClick={() => void submit(() => window.dashbear.chat.configureTopicMemory({
              topicId, settingsVersion: view.settingsVersion, settings,
            }), "设置与提示词已保存")}>保存更改</button>
        </> : view.status.running || view.status.pending ?
          <button className="db-btn" disabled={dirty} onClick={() => change({ op: "cancel" })}>取消后台任务</button> :
          <button className="db-btn" disabled={dirty || !settings.enabled || !stats.ordinary}
            onClick={() => !tidy?.provider ? setTab("settings") : setConfirm({
              message: "使用 " + [providers[tidy.provider as ChatProvider] ?? tidy.provider, tidy.model || "默认模型", tidy.effort]
                .filter(Boolean).join(" · ") + " 整理普通记忆？可能向模型服务商发送记忆并消耗额度。",
              label: "开始整理", run: () => change({ op: "tidy" }, "已提交整理，刷新可查看进度"),
            })}>{tidy?.provider ? "立即整理" : "配置整理工具"}</button>}
      </footer>
    </fieldset>}
  </dialog>;
}
