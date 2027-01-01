import React, { useLayoutEffect, useRef, useState } from "react";
import type { ChatScope } from "../../chat-types.js";
import type { DictationResult } from "../../speech-types.js";
import { recordSpeech } from "./speech-audio.js";
import { SpeechButton, SpeechClose, speechError } from "./SpeechButton.js";
import { isImeKey } from "../../ime.js";
import "./speech.css";

type Selection = { text: string; start: number; end: number };
type Recording = {
  selection: Selection;
  abort: AbortController;
  stop?: () => Float32Array;
  pcm?: Float32Array;
  request?: string;
  cleanup: boolean;
};
type Notice = { message: string; error?: boolean; restore?: { value: string; caret: number }; draft: string };
type Phase = "opening" | "recording" | "processing" | "retry" | "";

export function insertSpeech(selection: Selection, result: DictationResult) {
  const { text, start, end } = selection;
  function splice(value: string) {
    return { value: text.slice(0, start) + value + text.slice(end), caret: start + value.length };
  }
  if (!result.text.trim()) throw Error("没有识别到语音，请重新录音。");
  const inserted = splice(result.text);
  if (inserted.value.length > 1_000_000) throw Error("插入听写稿会超出输入框长度，请缩短草稿后再录音。");
  const restore = result.original && result.original !== result.text ? splice(result.original) : undefined;
  return { ...inserted, restore };
}

function discard(job: Recording) {
  job.abort.abort();
  if (job.request) void window.dashbear.speech.cancel(job.request).catch(() => {});
  delete job.pcm;
  delete job.stop;
}

// Draw only while samples arrive. The composer and message history never
// rerender on audio frames, even in a long conversation.
function draw(canvas: HTMLCanvasElement, levels: Float32Array, level: number) {
  levels.copyWithin(0, 1);
  levels[levels.length - 1] = level;
  const width = canvas.clientWidth;
  const scale = window.devicePixelRatio || 1;
  if (!width) return;
  if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(26 * scale)) {
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(26 * scale);
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, width, 26);
  context.lineWidth = 2;
  context.lineCap = "round";
  context.strokeStyle = getComputedStyle(canvas).color;
  context.beginPath();
  for (let x = width - 2, i = levels.length - 1; x > 0 && i >= 0; x -= 5, i--) {
    const height = Math.max(0.1, levels[i]! * 11);
    context.moveTo(x, 13 - height);
    context.lineTo(x, 13 + height);
  }
  context.stroke();
}

export function useDictation<Intent extends object>({ scope, input, text, apply, prepare, submit, canSend, onStart }: {
  scope: ChatScope;
  input: React.RefObject<HTMLTextAreaElement | null>;
  text: string;
  apply: (value: string) => void;
  prepare: () => Intent;
  submit: (intent: Intent) => void;
  canSend: boolean;
  onStart: () => void;
}) {
  const current = useRef<Recording | undefined>(undefined);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pending = useRef<{ value: string; caret: number; intent?: Intent } | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>("");
  const [notice, setNotice] = useState<Notice>();
  const active = phase !== "";

  function cancel(message = "") {
    const job = current.current;
    if (!job) return;
    current.current = undefined;
    discard(job);
    setPhase("");
    setNotice(message ? { message, error: true, draft: job.selection.text } : undefined);
  }

  useLayoutEffect(() => {
    setPhase("");
    setNotice(undefined);
    pending.current = undefined;
    // Chromium starts a restored, never-focused textarea at offset zero.
    // Default to appending until the user has positioned the caret.
    const field = input.current;
    if (field?.value && !field.selectionEnd && document.activeElement !== field)
      field.setSelectionRange(field.value.length, field.value.length);
  }, [scope.topicId, scope.sessionId]);

  useLayoutEffect(() => {
    if (!active || !current.current) return;
    const suspend = () => cancel("语音输入已中止，草稿已保留。");
    const hidden = () => { if (document.hidden) suspend(); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    const surface = input.current?.closest(".bc-main");
    const observer = new MutationObserver(() => {
      if (surface?.getAttribute("data-floating-chat") === "mini") suspend();
    });
    if (surface) observer.observe(surface, { attributes: true, attributeFilter: ["data-floating-chat"] });
    const unsubscribe = window.dashbear.speech.onSuspend(suspend);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("pagehide", suspend);
    document.addEventListener("visibilitychange", hidden);
    document.addEventListener("freeze", suspend);
    return () => {
      unsubscribe();
      observer.disconnect();
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("pagehide", suspend);
      document.removeEventListener("visibilitychange", hidden);
      document.removeEventListener("freeze", suspend);
      if (current.current) discard(current.current);
      current.current = undefined;
    };
  }, [active, input, scope.topicId, scope.sessionId]);

  // Commit the controlled textarea first. The next render has fresh delivery
  // rules (the running turn may have finished) and exactly one send intent.
  useLayoutEffect(() => {
    if (notice && text !== notice.draft) setNotice(undefined);
    const result = pending.current;
    if (active || !result) return;
    pending.current = undefined;
    if (result.value !== text || !input.current) return;
    input.current.focus({ preventScroll: true });
    input.current.setSelectionRange(result.caret, result.caret);
    if (result.intent) submit(result.intent);
  });

  async function finish(job: Recording, intent?: Intent) {
    if (current.current !== job || job.request) return;
    if (job.stop) {
      job.pcm = job.stop();
      delete job.stop;
    }
    if (!job.pcm?.length) return cancel("录音太短，请重新录音。");
    setPhase("processing");
    setNotice(undefined);
    try {
      job.request = crypto.randomUUID();
      const result = await window.dashbear.speech.transcribe({ ...scope, id: job.request, pcm: job.pcm });
      if (current.current !== job) return;
      const inserted = insertSpeech(job.selection, result);
      if (input.current?.value !== job.selection.text || document.hidden)
        return cancel("草稿已更改或会话被隐藏，未插入听写稿。");
      current.current = undefined;
      setPhase("");
      pending.current = { ...inserted, ...(intent && !result.warning && { intent }) };
      apply(inserted.value);
      if (inserted.restore || result.warning) setNotice({
        draft: inserted.value, ...(inserted.restore && { restore: inserted.restore }), error: !!result.warning,
        message: result.warning ? result.warning + (intent ? " 未发送。" : "") : "已整理听写稿",
      });
    } catch (error) {
      if (current.current !== job) return;
      delete job.request;
      setPhase("retry");
      setNotice({ draft: job.selection.text, error: true, message: speechError(error) });
    }
  }

  async function start(cleanup: boolean) {
    const el = input.current;
    if (!el || (el.readOnly && phase !== "retry") || current.current || el.closest('[data-floating-chat="mini"]')) return;
    const job: Recording = {
      abort: new AbortController(), cleanup,
      selection: { text: el.value, start: el.selectionStart, end: el.selectionEnd },
    };
    current.current = job;
    onStart();
    setNotice(undefined);
    setPhase("opening");
    try {
      const levels = new Float32Array(256);
      const stop = await recordSpeech(job.abort.signal,
        level => { if (canvas.current) draw(canvas.current, levels, level); },
        () => void finish(job),
        message => { if (current.current === job) cancel(message); },
      );
      if (current.current !== job) return;
      job.stop = stop;
      setPhase("recording");
    } catch (error) {
      if (current.current === job) cancel(speechError(error));
    }
  }

  const job = current.current;
  const restore = notice?.restore;
  const processing = phase === "processing";
  const progress = job?.cleanup ? "正在转写并整理" : "正在转写";
  return {
    active,
    microphone: (disabled: boolean) => <SpeechButton key={JSON.stringify([scope.topicId, scope.sessionId])}
      disabled={disabled} record={start} />,
    notice: notice && notice.draft === text && <div className="bc-voice-notice">
      <span role={notice.error ? "alert" : "status"}>{notice.message}</span>
      {restore && <button onClick={() => {
        if (input.current?.readOnly || input.current?.value !== notice.draft) return;
        pending.current = restore;
        apply(restore.value);
        setNotice(undefined);
      }}>还原原文</button>}
      {phase !== "retry" && <SpeechClose label="关闭提示" close={() => setNotice(undefined)} />}
    </div>,
    controls: active && job && <div className="bc-voice" role="group" aria-label="语音输入">
      <SpeechClose label="取消语音输入 · Esc" close={() => cancel()} />
      {/* Keep the last real meter frame mounted through transcription and retries. */}
      {phase !== "opening" && <div className="bc-voice-wave" hidden={phase === "retry"}
        data-processing={processing || undefined} title={processing ? progress : undefined}>
        <canvas ref={canvas} role="img" aria-hidden={processing}
          aria-label={processing ? undefined : "正在录音，麦克风音量波形"} />
      </div>}
      {phase === "recording" ? <>
        <button type="button" className="bc-voice-stop" title="停止录音并转写" aria-label="停止录音并转写"
          onClick={() => void finish(job)}>
          <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
            <rect x="2.5" y="2.5" width="9" height="9" rx="1.3" />
          </svg>
        </button>
        <button type="button" className="bc-voice-send" title="转写完成后发送" aria-label="转写完成后发送"
          disabled={!canSend} onClick={() => void finish(job, prepare())}>
          <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 16V4M4.5 9.5L10 4l5.5 5.5" />
          </svg>
        </button>
      </> : processing ? <div className="bc-voice-wait" role="status" title={progress}>
        <span>{progress}</span>
      </div> : phase === "retry" ? <>
        <button onClick={() => { cancel(); void start(job.cleanup); }}>重新录音</button>
        <button onClick={() => void finish(job)}>重试转写</button>
      </> : <span role="status">正在打开麦克风…</span>}
    </div>,
  };
}
