import React, { useEffect, useRef, useState } from "react";
import type { L1Preview, L1Row, L1Scan, L1Status } from "../../types.js";
import { computeLineDiff } from "./model.js";

const labels: Record<L1Status, string> = {
  synced: "已最新", outdated: "待更新", missing_block: "未注入",
  marker_invalid: "标记异常", unreadable_or_missing: "文件缺失或不可读",
};
const outcomes = { changed: "已更新", unchanged: "无需更新", skipped: "已跳过", failed: "失败" };
const views = { expected: "应写入", actual: "磁盘实读", diff: "区块差异" };

function BlockDiff({ actual, expected }: { actual: string; expected: string }) {
  const diff = computeLineDiff(actual, expected);
  if (!diff.added && !diff.changed && !diff.removed) return <p>区块一致（忽略换行风格）</p>;
  return <pre>{diff.rows.map((row, i) => <React.Fragment key={i}>
    {row.kind === "same" && "  " + row.leftText + "\n"}
    {row.leftNum !== null && row.kind !== "same" && <del>{"− " + row.leftText + "\n"}</del>}
    {row.rightNum !== null && row.kind !== "same" && <ins>{"+ " + row.rightText + "\n"}</ins>}
  </React.Fragment>)}</pre>;
}

// 选择插件只改变定位，不改变待写内容。实际文本可能已过期，不能套用期望文本的偏移。
export function L1Inspector({ pluginId, onClose }: { pluginId?: string; onClose: () => void }) {
  const mark = useRef<HTMLSpanElement>(null);
  const [syncTab, setSyncTab] = useState(false);
  const [wide, setWide] = useState(false);
  const animate = useRef(false);
  const [jump, setJump] = useState(0);
  const [focus, setFocus] = useState(pluginId ? "plugin:" + pluginId : "kernel");
  const [topic, setTopic] = useState("");
  const [view, setView] = useState<keyof typeof views>("expected");
  const [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<L1Preview>();
  const [scan, setScan] = useState<L1Scan>();
  const [readError, setReadError] = useState("");
  const [scanError, setScanError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [receipt, setReceipt] = useState<L1Scan>();
  const [busy, setBusy] = useState(false);

  // 原文优先显示，扫描与预览独立失效，切换课题不重复遍历工作区。
  useEffect(() => {
    let valid = true;
    setPreview(undefined);
    setReadError("");
    Promise.resolve().then(() => window.dashbear.previewL1(topic || undefined)).then(data => {
      if (valid) setPreview(data);
    }).catch(error => { if (valid) setReadError(String(error)); });
    return () => { valid = false; };
  }, [topic, revision]);
  useEffect(() => {
    let valid = true;
    setScan(undefined);
    setScanError("");
    Promise.resolve().then(() => window.dashbear.inspectL1()).then(data => {
      if (valid) setScan(data);
    }).catch(error => { if (valid) setScanError(String(error)); });
    return () => { valid = false; };
  }, [revision]);

  const doc = preview?.document;
  const active = doc?.segments.find(item => item.id === focus);
  const selected = scan?.topics.find(row => row.topicId === topic);
  const stale = scan && preview && (scan.sourceVersion !== preview.sourceVersion ||
    (!!topic && (!selected || selected.hash !== preview.hash)));
  const disabled = busy || !preview || !scan || !!stale;
  useEffect(() => {
    if (syncTab || view !== "expected" || !active) return;
    // 只滚动原文容器，不能带动页面标题或外层画布。重复点击同一项也可回到段首。
    const frame = requestAnimationFrame(() => {
      const block = mark.current;
      const pre = block?.parentElement;
      if (!block || !pre) return;
      // 末段较短时只补足对齐所需的滚动余量，避免尾段受容器底部约束。
      pre.style.removeProperty("--l1-tail");
      // 宽屏上整段正文可能比抽屉矮，scrollHeight 至少等于 clientHeight，不能代表正文底部。
      const bottom = (pre.lastElementChild ?? block).getBoundingClientRect().bottom;
      const remaining = bottom - block.getBoundingClientRect().top;
      pre.style.setProperty("--l1-tail", Math.max(0, pre.clientHeight - remaining) + "px");
      // 隐藏窗口没有合成帧，切换视角或尊重减少动态效果偏好时也直接定位。
      const smooth = animate.current && !document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches;
      animate.current = false;
      block.scrollIntoView({
        block: "start", inline: "nearest", behavior: smooth ? "smooth" : "instant", container: "nearest",
      } as ScrollIntoViewOptions);
      pre.parentElement?.querySelector("nav [aria-pressed=true]")?.scrollIntoView({
        block: "nearest", inline: "nearest", container: "nearest",
      } as ScrollIntoViewOptions);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, view, syncTab, wide, jump]);

  function select(id: string) {
    setSyncTab(false);
    setTopic(id);
    setView("expected");
  }
  async function sync(row?: L1Row) {
    if (!scan || disabled) return;
    setBusy(true);
    setSyncError("");
    setReceipt(undefined);
    try {
      setReceipt(await window.dashbear.syncL1({
        sourceVersion: scan.sourceVersion,
        ...(row ? { topicId: row.topicId, expectedHash: row.hash ?? null, scope: row.status === "outdated" ? "single" : "install" }
          : { scope: "outdated" }),
      }));
      setRevision(n => n + 1);
    } catch (error) { setSyncError(String(error)); }
    finally { setBusy(false); }
  }

  const rows = scan?.topics ?? [];
  const synced = rows.filter(row => row.status === "synced").length;
  const outdated = rows.filter(row => row.status === "outdated").length;
  const abnormal = rows.length - synced - outdated;
  const groups = doc?.segments.filter(s => s.kind !== "marker" && s.kind !== "separator") ?? [];

  return <aside className={"db-v-drawer db-l1" + (wide ? " is-wide" : "")} aria-label="L1 受管区块"
    data-testid="l1-inspector" onKeyDown={e => {
      if (e.key === "Escape") wide ? setWide(false) : onClose();
    }}>
    <header className="db-v-drawer-head">
      <div className="db-v-drawer-title-col">
        <span className="db-v-drawer-layer">L1 · 入口发现</span>
        <h3>AGENTS.md</h3>
      </div>
      <div className="db-l1-actions">
        <button className="db-btn" data-testid="l1-wide" aria-pressed={wide}
          onClick={() => setWide(value => !value)}>{wide ? "收起宽屏" : "宽屏查看"}</button>
        <button className="db-btn" data-testid="l1-refresh" disabled={busy} onClick={() => {
          setSyncError(""); setReceipt(undefined); setRevision(n => n + 1);
        }}>刷新检测</button>
        <button className="db-btn db-btn-ghost" data-testid="l1-close" onClick={onClose}>关闭</button>
      </div>
    </header>
    <div className="db-l1-tabs" role="tablist" aria-label="L1 视图">
      <button role="tab" aria-selected={!syncTab} data-testid="l1-source-tab" onClick={() => setSyncTab(false)}>拼装原文</button>
      <button role="tab" aria-selected={syncTab} data-testid="l1-sync-tab" onClick={() => setSyncTab(true)}>
        课题同步 <small>{scan ? "已最新 " + synced + " · 待更新 " + outdated + " · 异常 " + abnormal :
          scanError ? "检测失败" : "检测中…"}</small>
      </button>
    </div>
    <div className="db-v-drawer-body" role="tabpanel" aria-label={syncTab ? "课题同步" : "拼装原文"}>
      {(readError || scanError || stale || preview?.diagnostics.length || preview?.pendingRestart.length) ? (
        <div className="db-l1-notices">
          {readError && <p role="alert">原文读取失败 · {readError}</p>}
          {scanError && <p role="alert">课题检测失败 · {scanError}</p>}
          {stale && <p role="alert">来源或文件已变化，请刷新检测。</p>}
          {preview?.diagnostics.map((message, i) => <p key={i} role="alert">{message}</p>)}
          {!!preview?.pendingRestart.length && <p>待重启内核 · {preview.pendingRestart.join("、")}</p>}
        </div>
      ) : null}
      {syncTab ? <>
        <div className="db-l1-bar">
          <strong>活跃课题{scan ? " · " + rows.length : ""}</strong>
          <button className="db-btn db-btn-primary" disabled={disabled || !outdated}
            onClick={() => void sync()}>{busy ? "同步中…" : "同步全部过期课题"}</button>
        </div>
        <section className="db-l1-list" aria-label="活跃课题">
          {receipt && <div aria-live="polite">
            {Object.entries(outcomes).map(([k, name]) => <span key={k}>{name} {receipt.topics.filter(t => t.outcome === k).length}　</span>)}
            {receipt.topics.filter(t => t.reason).map(t => <p key={t.topicId}>{t.title} · {t.reason}</p>)}
          </div>}
          {syncError && <p role="alert">同步失败 · {syncError}</p>}
          {!scan && !scanError && <p>正在读取各课题 AGENTS.md…</p>}
          {scan && !rows.length && <p>暂无活跃课题。</p>}
          {rows.map(row => <div key={row.topicId} data-status={row.status}>
            <button aria-pressed={topic === row.topicId} onClick={() => select(row.topicId)}>
              {row.title}<small>{row.workspaceRoot}</small></button>
            <span>{row.canCreate ? "文件缺失" : labels[row.status]}</span>
            {(row.status === "outdated" || row.status === "missing_block" || row.canCreate) ?
              <button disabled={disabled} className="db-btn" onClick={() => void sync(row)}>
                {row.canCreate ? "创建并注入" : row.status === "missing_block" ? "补注区块" : "同步"}</button>
              : <span>{row.status === "synced" ? "✓" : "跳过"}</span>}
            {row.reason && <small className="db-l1-reason">{row.reason}</small>}
          </div>)}
        </section>
      </> : <>
        <div className="db-l1-bar">
          <select aria-label="预览课题" value={topic} onChange={e => select(e.target.value)}>
            <option value="">通用模板（省略 topicId）</option>
            {rows.map(row => <option key={row.topicId} value={row.topicId}>{row.title} · {row.topicId.slice(-6)}</option>)}
          </select>
          {topic && <div className="db-seg">{(Object.keys(views) as (keyof typeof views)[]).map(key =>
            <button key={key} className={view === key ? "is-active" : ""} aria-pressed={view === key}
              onClick={() => setView(key)}>{views[key]}</button>)}</div>}
        </div>
        {!readError && !preview && <p>正在读取内核模板…</p>}
        {preview && doc && <>
          <div className="db-l1-source">
            <nav aria-label="区块定位">
              {groups.map(s => <button key={s.id} data-segment={s.id}
                aria-pressed={s.id === focus && view === "expected"}
                onClick={() => { animate.current = true; setFocus(s.id); setView("expected"); setJump(n => n + 1); }}>
                {s.title}{wide && <small>第 {s.startLine}–{s.endLine} 行</small>}
              </button>)}
              {!active && <p role="alert">当前内核未加载所选插件。</p>}
            </nav>
            {view === "expected" ? <pre data-testid="l1-expected">{doc.segments.map(s => {
              // 标签由 CSS 生成，复制原文和 textContent 仍严格对应内核分段。
              const selected = s.id === focus;
              const kind = s.kind === "separator" || s.kind === "marker" ? s.kind : "block";
              return <span key={s.id} ref={selected ? mark : undefined} data-part={s.id}
                data-label={s.title + " · 第 " + s.startLine + "–" + s.endLine + " 行"}
                className={"db-l1-" + kind + (selected ? " is-selected" : "")}>{s.content}</span>;
            })}</pre> : preview.actual == null ?
              <p>{preview.reason || "磁盘没有可读取的受管区块。"}</p> : view === "actual" ?
              <pre>{preview.actual}</pre> : <BlockDiff actual={preview.actual} expected={doc.renderedText} />}
          </div>
          <small className="db-l1-meta" title={preview.policyPath + " · 运行中插件。代码或清单更新后须重启内核。"}>
            agent-policy.md · {preview.sourceVersion.slice(0, 8)} · {preview.pendingRestart.length ? "待重启" : "已加载版本"}
            {preview.status && " · " + labels[preview.status]}
          </small>
        </>}
      </>}
    </div>
  </aside>;
}
