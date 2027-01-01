import React, { useEffect, useState } from "react";
import type { SpeechSettings as Preferences, SpeechState } from "../speech-types.js";
import { Editor } from "./BackgroundSettings.js";

const read = () => window.dashbear.speech.state();

function Components({ initial }: { initial: SpeechState }) {
  const [state, setState] = useState(initial);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const api = window.dashbear.speech;
  useEffect(() => api.subscribe(setState), [api]);
  async function perform(action: () => Promise<SpeechState | void>) {
    setBusy(true);
    setError("");
    try {
      const next = await action();
      if (next) setState(next);
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); setConfirm(false); }
  }
  const mb = (n: number) => Math.ceil(n / 1e6) + " MB";
  return <section className="db-section-card">
    <div className="db-section-head"><h3>本地识别</h3></div>
    {!state.supported ? <p>本地语音包目前支持 Windows x64。</p> :
      <div className="tm-line">
        <small>{state.model} · {state.installed ? "已安装" : "下载约 " + mb(state.downloadBytes)}</small>
        {state.installing ? <>
          <progress aria-label="下载进度" value={state.receivedBytes} max={state.downloadBytes} />
          <small role="status">{state.receivedBytes >= state.downloadBytes ? "校验并安装中…" : mb(state.receivedBytes)}</small>
          <button className="db-btn" onClick={() => void perform(api.cancelInstall)}>取消</button>
        </> : state.installed ? confirm ? <>
          <span>卸载语音包并保留词库和偏好？</span>
          <button className="db-btn" onClick={() => setConfirm(false)}>取消</button>
          <button className="db-btn db-btn-danger" disabled={busy} onClick={() => void perform(api.uninstall)}>确认卸载</button>
        </> : <button className="db-btn" onClick={() => setConfirm(true)}>卸载</button> : <>
          {state.cached && <button className="db-btn" disabled={busy} onClick={() => void perform(api.uninstall)}>清除下载缓存</button>}
          <button className="db-btn" disabled={busy} title="选择含有模型和运行库压缩包的目录" onClick={() => void perform(api.importFiles)}>离线导入</button>
          <button className="db-btn db-btn-primary" disabled={busy} onClick={() => void perform(api.install)}>一键安装</button>
        </>}
      </div>}
    {(error || state.error) && <p role="alert">{error || state.error}</p>}
  </section>;
}

export default function SpeechSettings({ onEdit }: { onEdit: (state: "dirty" | "saving" | "clean") => void }) {
  return <div className="db-page-scroll tm-settings" data-testid="settings-speech">
    <div className="db-page-header"><div>
      <h1>语音输入</h1>
      <p className="db-page-subtitle">点击聊天框的麦克风开始录音。停止后一次填入文字，录音只留在本机内存。</p>
    </div></div>
    <Editor<SpeechState, Preferences> read={read} saved={view => view.settings} onEdit={onEdit}
      save={(_, value) => window.dashbear.speech.configure(value)}>
      {(view, value, update) => <>
        <Components initial={view} />
        <section className="db-section-card">
          <label className="tm-switch">
            <input type="checkbox" checked={value.enabled} onChange={e => update({ ...value, enabled: e.target.checked })} />
            <span>启用语音输入<small>使用系统默认麦克风。关闭后仍可保留语音包。</small></span>
          </label>
          <label className="tm-switch">
            <input type="checkbox" checked={value.cleanup} onChange={e => update({ ...value, cleanup: e.target.checked })} />
            <span>AI 听写整理<small>后台 Agent 只校对一轮，优先关闭思考，否则选最低可用档。听写稿、词库和本会话最近 4 条用户及助手消息可能发送给模型服务商并消耗额度。关闭或整理失败时保留本地原文。</small></span>
          </label>
        </section>
        <section className="db-section-card">
          <label htmlFor="speech-terms"><strong>科研词库</strong></label>
          <p>每行一个术语或写法提示，最多 200 行。仅供 AI 整理时参考，不会直接替换听写文字。</p>
          <textarea id="speech-terms" rows={5} maxLength={20500} spellCheck={false} value={value.terms}
            placeholder={"DashBear\nORCA\nRDMA\nRoCEv2"} onChange={e => update({ ...value, terms: e.target.value })} />
        </section>
      </>}
    </Editor>
  </div>;
}
