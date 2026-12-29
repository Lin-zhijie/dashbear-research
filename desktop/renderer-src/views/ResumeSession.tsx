import React, { useEffect, useRef, useState } from "react";
import { message, toolName } from "./LocalTools.js";
import type { ModelTarget } from "./SessionModels.js";
import type { Page } from "./session-pages.js";
import { ToolIcon } from "./ToolIcon.js";

type Source = { empty?: boolean; native?: string; seq?: number; ready: boolean; fork?: boolean };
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
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const native = source?.native || value.trim();
  const canResume = !!native || !!source?.empty;
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    let alive = true;
    setSource(undefined);
    setValue("");
    setError("");
    if (page) {
      window.dashbear.desk("recovery", { topic, id: page.id, label: page.label })
        .then((data: Source) => { if (alive) setSource(data); })
        .catch((e: unknown) => { if (alive) setError(message(e)); });
    } else setSource({ ready: true });
    return () => { alive = false; };
  }, [topic, kind, page, target]);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canResume || pending || !source?.ready) return;
    setPending(true);
    setError("");
    try {
      const result: Resumed = await window.dashbear.desk("resume", {
        topic, kind, id: page?.id, label: page?.label, native, seq: source.seq,
        empty: source.empty, fork: source.fork, provider: "current", model: target?.model ?? "", consent: true,
      });
      await done(result, page);
      close();
    } catch (e) {
      setError(message(e));
      setPending(false);
    }
  }
  return (
    <dialog ref={dialog} className="wb wb-dialog wb-confirm wb-resume"
      aria-label="恢复会话" onCancel={e => pending ? e.preventDefault() : close()}>
      <form onSubmit={submit}>
        <div>
          <h2 className="wb-row"><ToolIcon kind={kind} />{target ? "切换模型" : "恢复已有会话"}</h2>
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
            <div className="wb-resume-hint">
              {source.empty ? "在新窗口按当前 CLI 配置继续。" : source.fork ? "在原生分支中接续，保留原会话。不会重发上条消息。" : "按指定 ID 恢复，不自动发送消息。"}
            </div>
          </>}
        {error && <div role="alert">{error}</div>}
        <div className="wb-row">
          <span className="wb-grow" />
          <button type="button" className="db-btn" disabled={pending} onClick={close}>取消</button>
          <button className="db-btn primary" disabled={!canResume || pending || !source?.ready}>
            {pending ? "正在接续…" : "恢复会话"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
