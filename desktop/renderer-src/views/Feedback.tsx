import React, { useEffect, useRef, useState } from "react";
import { CloseIcon } from "../icons.js";
import "./feedback.css";

const MiB = 1024 * 1024;
type Picture = { file: File; url: string };

function newId() {
  return crypto.randomUUID().replaceAll("-", "");
}

export default function Feedback({ close }: { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const current = useRef<Picture[]>([]);
  const [pictures, setPictures] = useState<Picture[]>([]);
  const [text, setText] = useState("");
  const [contact, setContact] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState("");
  const id = useRef("");

  useEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      for (const item of current.current) URL.revokeObjectURL(item.url);
    };
  }, []);

  function changed() {
    id.current = "";
    setError("");
  }
  function dismiss() {
    if (!busy && (receipt || (!text && !contact && !pictures.length) || window.confirm("放弃这份尚未提交的反馈？"))) close();
  }
  function add(files: File[]) {
    if (busy || !files.length) return;
    if (files.length + current.current.length > 4) return setError("一次最多附 4 张截图。");
    if (files.some((f) => !["image/png", "image/jpeg"].includes(f.type) || !f.size)) {
      return setError("请使用 PNG 或 JPEG 图片。");
    }
    if (files.some((f) => f.size > 5 * MiB) ||
        [...current.current.map((p) => p.file), ...files].reduce((sum, f) => sum + f.size, 0) > 12 * MiB) {
      return setError("每张图片最多 5 MB，合计最多 12 MB。");
    }
    changed();
    current.current = [...current.current, ...files.map((file) => ({ file, url: URL.createObjectURL(file) }))];
    setPictures(current.current);
  }
  function remove(item: Picture) {
    changed();
    URL.revokeObjectURL(item.url);
    current.current = current.current.filter((p) => p !== item);
    setPictures(current.current);
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || (!text.trim() && !pictures.length)) return;
    setBusy(true);
    setError("");
    try {
      id.current ||= newId();
      const images = await Promise.all(pictures.map(async (p) => new Uint8Array(await p.file.arrayBuffer())));
      const result = await window.dashbear.sendFeedback({ id: id.current, text, contact, images });
      if ("receipt" in result) setReceipt(result.receipt);
      else setError(result.error);
    } catch {
      setError("未能提交反馈，内容已保留。请确认截图可读取后重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={modal} className="db-feedback" aria-labelledby="feedback-title"
      onCancel={(e) => { e.preventDefault(); dismiss(); }}
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files);
        if (!receipt && files.length) { e.preventDefault(); add(files); }
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (!receipt) add(Array.from(e.dataTransfer.files)); }}>
      <div className="db-feedback-head">
        <h2 id="feedback-title">问题反馈</h2>
        <button className="db-icon-btn" aria-label="关闭反馈" disabled={busy} onClick={dismiss}><CloseIcon /></button>
      </div>
      {receipt ? (
        <div role="status">
          <h3>反馈已送达，谢谢你！</h3>
          <p>反馈编号　<code>{receipt}</code></p>
          <div className="db-feedback-actions"><button className="db-btn db-btn-primary" onClick={close}>完成</button></div>
        </div>
      ) : (
        <form onSubmit={submit}>
          <label htmlFor="feedback-text">遇到了什么问题？</label>
          <textarea className="db-input" id="feedback-text" autoFocus rows={6} maxLength={5000}
            placeholder="可以描述操作步骤、实际结果和预期效果，也可以直接粘贴截图。"
            value={text} disabled={busy} onChange={(e) => { changed(); setText(e.target.value); }} />
          <div className="db-feedback-caption"><span>支持粘贴、拖入或选择图片</span><span>{text.length} / 5000</span></div>
          <div className="db-feedback-photos">
            {pictures.map((item, i) => (
              <div key={item.url}>
                <img src={item.url} alt={"截图 " + (i + 1)} />
                <button type="button" aria-label={"移除截图 " + (i + 1)} disabled={busy} onClick={() => remove(item)}>
                  <CloseIcon size={13} />
                </button>
              </div>
            ))}
            {pictures.length < 4 && <button type="button" disabled={busy} onClick={() => picker.current?.click()}>
              ＋ 添加图片
            </button>}
            <input hidden type="file" ref={picker} multiple accept="image/png,image/jpeg"
              onChange={(e) => { add(Array.from(e.target.files || [])); e.target.value = ""; }} />
          </div>
          <small>PNG / JPEG，最多 4 张，单张 5 MB 以内，合计不超过 12 MB。</small>
          <label htmlFor="feedback-contact">联系方式（选填）</label>
          <input className="db-input" id="feedback-contact" maxLength={160} disabled={busy}
            value={contact} placeholder="希望收到回复时，请留下邮箱或其他联系方式"
            onChange={(e) => { changed(); setContact(e.target.value); }} />
          <p>仅将填写的内容和所选原图发送至 feedback.linzhj.top，供维护者查看。请先遮挡截图中的隐私、密钥和未公开资料。</p>
          {error && <div role="alert">{error}</div>}
          <div className="db-feedback-actions">
            <button type="button" className="db-btn" disabled={busy} onClick={dismiss}>取消</button>
            <button className="db-btn db-btn-primary" disabled={busy || (!text.trim() && !pictures.length)}>
              {busy ? "正在提交…" : "提交反馈"}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
