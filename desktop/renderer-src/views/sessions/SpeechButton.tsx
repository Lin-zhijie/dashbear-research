import React, { useLayoutEffect, useRef, useState } from "react";
import type { SpeechState } from "../../speech-types.js";
import { MicrophoneIcon } from "../../icons.js";

export function speechError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") return "麦克风权限被拒绝，请在系统设置中允许访问。";
    if (error.name === "NotFoundError") return "没有找到麦克风，请连接后重试。";
    if (error.name === "NotReadableError") return "无法读取麦克风，请检查设备是否被占用。";
  }
  return String(error).replace(/^(?:Error: )?(?:Error invoking remote method '[^']+': )?(?:Error: )?/, "");
}

function CloseIcon() {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.45" strokeLinecap="round"><path d="M4 4l8 8M4 12l8-8"/></svg>;
}
export function SpeechClose({ label, close }: { label: string; close: () => void }) {
  return <button type="button" className="bc-voice-close" title={label} aria-label={label} onClick={close}>
    <CloseIcon />
  </button>;
}

// Opening a conversation does no speech IPC, file checks or model loading.
export function SpeechButton({ disabled, record }: { disabled: boolean; record: (cleanup: boolean) => void }) {
  const api = window.dashbear.speech;
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, show] = useState(false);
  const [state, setState] = useState<SpeechState>();
  const [error, setError] = useState("");
  const [requesting, setRequesting] = useState(false);
  const ticket = useRef(0);
  function close() {
    ticket.current++;
    show(false);
  }
  useLayoutEffect(() => {
    if (disabled) close();
    return () => { ticket.current++; };
  }, [disabled]);
  useLayoutEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const node = event.target as Node;
      if (!popup.current?.contains(node) && !button.current?.contains(node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
      button.current?.focus();
    };
    const unsubscribe = api.subscribe(value => {
      setState(value);
      setError("");
    });
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      unsubscribe();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, api]);

  async function check() {
    const n = ++ticket.current;
    setError("");
    setRequesting(false);
    try {
      const value = await api.state();
      if (n !== ticket.current || document.hidden) return;
      if (value.supported && value.installed && value.settings.enabled) {
        close();
        record(value.settings.cleanup);
        return;
      }
      setState(value);
    } catch (e) {
      if (n !== ticket.current) return;
      setState(undefined);
      setError(speechError(e));
    }
    show(true);
  }

  async function install(cancel = false) {
    const n = ++ticket.current;
    setError("");
    setRequesting(true);
    try {
      if (cancel) await api.cancelInstall();
      const next = cancel ? await api.state() : await api.install();
      if (n === ticket.current) setState(next);
    } catch (e) {
      if (n === ticket.current) setError(speechError(e));
    } finally {
      if (n === ticket.current) setRequesting(false);
    }
  }

  const problem = error || state?.error;
  const mb = (bytes: number) => Math.ceil(bytes / 1e6) + " MB";
  const installing = state?.installing || (requesting && !state?.installed);
  return <>
    <button ref={button} type="button" className="bc-mic" title="语音输入" aria-label="语音输入"
      aria-expanded={open} disabled={disabled} onClick={() => open ? close() : void check()}>
      <MicrophoneIcon size={18} />
    </button>
    {open && <div ref={popup} role="dialog" aria-label="本地语音输入" className="bc-popup bc-voice-install">
      <div><b>本地语音输入</b><SpeechClose label="关闭" close={close} /></div>
      {problem && <p role="alert">{problem}</p>}
      {!state ? <button onClick={() => void check()}>重试</button>
        : !state.supported ? <p>当前系统暂不支持本地语音输入。</p>
        : !state.settings.enabled ? <p>语音输入已关闭，可在设置中开启。</p>
        : state.installed ? <button className="bc-voice-primary" onClick={() => void check()}>开始录音</button>
        : installing ? <>
          <progress aria-label="语音组件安装进度" max={state.downloadBytes || 1}
            value={state.downloadBytes ? state.receivedBytes : undefined} />
          <div>
            <small role="status">{state.downloadBytes && state.receivedBytes >= state.downloadBytes
              ? "正在校验并安装…" : "正在下载 " + mb(state.receivedBytes) + (state.downloadBytes ? " / " + mb(state.downloadBytes) : "")}</small>
            <button onClick={() => void install(true)}>取消</button>
          </div>
        </> : <>
          <p>首次使用需下载语音组件{state.downloadBytes > 0 && "（约 " + mb(state.downloadBytes) + "）"}。录音留在本机。</p>
          <p>开启 AI 整理时，后台 Agent 会收到听写稿、词库和最近 4 条对话。可在设置中关闭。</p>
          <button className="bc-voice-primary" onClick={() => void install()}>{problem ? "重试安装" : "一键安装"}</button>
        </>}
    </div>}
  </>;
}
