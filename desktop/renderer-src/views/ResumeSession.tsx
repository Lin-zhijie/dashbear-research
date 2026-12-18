import React, { useEffect, useRef, useState } from "react";
import { message, toolName } from "./LocalTools.js";
import type { ModelTarget } from "./SessionModels.js";
import type { Page } from "./session-pages.js";
import { ToolIcon } from "./ToolIcon.js";

type Source = { empty?: boolean; native?: string; seq?: number; ready: boolean; fork?: boolean };
type Profile = { id: string; name: string; models: string[]; urls: Record<string, string> };
export type Resumed = { id: string; ready: boolean; linked: boolean; note?: string };

export function ResumeSession({ topic, page, tools, close, done, target }: {
  topic: string;
  page?: Page;
  target?: ModelTarget;
  tools: string[];
  close: () => void;
  done: (result: Resumed, page?: Page) => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState(page?.kind ?? tools[0] ?? "codex");
  const [source, setSource] = useState<Source>();
  const [value, setValue] = useState("");
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [provider, setProvider] = useState("current");
  const [model, setModel] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const hot = kind === "codex" || kind === "claude";
  const profile = profiles.find(x => x.id === provider);
  const native = source?.native || value.trim();
  const canResume = !!native || !!source?.empty;
  const invalidProfile = !["official","current"].includes(provider) && !profile?.models.includes(model);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let alive = true;
    setSource(undefined);
    setValue("");
    setError("");
    setProfiles([]);
    setProvider(target?.provider ?? "current");
    setModel(target?.model ?? "");
    if (page) {
      window.dashbear.desk("recovery", { topic, id: page.id, label: page.label })
        .then((data: Source) => { if (alive) setSource(data); })
        .catch((e: unknown) => { if (alive) setError(message(e)); });
    } else setSource({ ready: true });
    if (hot) window.dashbear.desk("provider", { action: "list" })
      .then((data: { items: Profile[] }) => {
        if (alive) setProfiles(data.items.filter(p => p.urls[kind]));
      }).catch(() => { if (alive) setError("未能读取供应商，仍可按 CLI 配置恢复。"); });
    return () => { alive = false; };
  }, [topic, kind, page, hot, target]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canResume || invalidProfile || pending || !source?.ready) return;
    setPending(true);
    setError("");
    try {
      const result: Resumed = await window.dashbear.desk("resume", {
        topic, kind, id: page?.id, label: page?.label, native, seq: source.seq,
        empty: source.empty, fork: source.fork, provider, model, consent: true,
      });
      await done(result, page);
      close();
    } catch (e) {
      setError(message(e));
      setPending(false);
    }
  }
  return (
    <dialog ref={dialog} className="wb wb-dialog wb-confirm wb-resume" data-leader-menu=""
      aria-label="恢复会话" onCancel={e => pending ? e.preventDefault() : close()}>
      <form onSubmit={submit}>
        <div>
          <h2 className="wb-row"><ToolIcon kind={kind} />{target ? "切换模型" : page && hot ? "恢复或切换模型" : "恢复已有会话"}</h2>
          {page && <div className="wb-muted">{toolName(kind)} · {page.title}</div>}
        </div>
        {!page && <label>工具<select disabled={pending} value={kind} onChange={e => setKind(e.target.value)}>
          {tools.map(k => <option key={k} value={k}>{toolName(k)}</option>)}
        </select></label>}
        {!source ? !error && <div className="wb-muted">正在核对原生会话…</div> :
          !source.ready ? <div role="status">请先等待本轮结束或处理当前终端请求。</div> :
          <>
            {source.empty ? <div className="wb-muted">空会话会保留草稿，无需填写 ID。</div> : source.native ? <details className="wb-muted"><summary>已定位原生会话</summary><code>{source.native}</code></details> :
              <label>原生会话 ID<input required autoComplete="off" value={value}
                disabled={pending} onChange={e => setValue(e.target.value)}
                placeholder={kind === "gemini" ? "会话 ID 或序号" : "粘贴该课题下的原生会话 ID"} /></label>}
            {hot && <>
              <label>仅此会话使用<select value={provider} disabled={pending} onChange={e => {
                const id = e.target.value;
                setProvider(id);
                setModel(profiles.find(x => x.id === id)?.models[0] || "");
              }}>
                <option value="current">按 CLI 当前配置重新连接</option>
                <option value="official">官方登录</option>
                {profiles.map(p => <option key={p.id} value={p.id}>{p.name} · {new URL(p.urls[kind]!).host}</option>)}
              </select></label>
              {profile ? <label>模型<select value={model} disabled={pending} onChange={e => setModel(e.target.value)}>
                {profile.models.map(m => <option key={m} value={m}>{m}</option>)}
              </select></label> : provider === "official" &&
                <label>官方模型<input value={model} disabled={pending} placeholder="留空沿用默认模型"
                  onChange={e => setModel(e.target.value)} /></label>}
            </>}
            <div className="wb-resume-hint">
              {source.empty ? "在新窗口使用所选模型。" : source.fork || (kind === "codex" && provider !== "current") ? "在原生分支中接续，保留原会话。不会重发上条消息。" : "按指定 ID 恢复，不自动发送消息。"}
              {hot && <div>{profile ? "后续请求会将会话历史发给 " + profile.name + "。" :
                provider === "official" ? kind === "claude" ?
                  "使用本机官方登录。若默认配置接入了其他服务，此次跳过 Claude 用户级设置，保留项目与本地设置。" :
                  "使用本机官方登录，需要相应模型权限。" :
                "后续请求使用 CLI 当前配置的账号和服务商。"}</div>}
            </div>
          </>}
        {error && <div role="alert">{error}</div>}
        <div className="wb-row">
          <span className="wb-grow" />
          <button type="button" className="db-btn" disabled={pending} onClick={close}>取消</button>
          <button className="db-btn primary" disabled={!canResume || invalidProfile || pending || !source?.ready}>
            {pending ? "正在接续…" : provider === "current" ? "恢复会话" : "切换并继续"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
