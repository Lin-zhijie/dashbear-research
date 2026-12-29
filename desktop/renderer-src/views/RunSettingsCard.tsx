import React, { useEffect, useState } from "react";
import type { RunSettings, RunCleanupPreview, RunCleanupEvent } from "../types.js";
import { runTime } from "../task-requests.js";

const actions = {tmp:"清理临时文件", removed:"移至可恢复区", restored:"恢复任务", purged:"永久清除"};
const size = (bytes: number) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ?
  (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(1) + " MB";

export function RunSettingsCard({onToast}: {onToast: (message:string, isError?:boolean) => void}) {
  const [saved, setSaved] = useState<RunSettings>();
  const [draft, setDraft] = useState<RunSettings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState<RunCleanupEvent[]>();
  const [preview, setPreview] = useState<{input: RunSettings; result: RunCleanupPreview}>();
  const [revision, refresh] = useState(0);
  const [inspect, setInspect] = useState(false);
  useEffect(() => {
    let live = true;
    window.dashbear.getRunSettings().then(value => {
      if (live) { setSaved(value); setDraft(value); }
    }).catch(err => { if (live) setError(String(err)); });
    return () => { live = false; };
  }, []);
  const needsPreview = draft && saved && (inspect ||
    (draft.cleanupEnabled && (!saved.cleanupEnabled || draft.retentionDays < saved.retentionDays)) ||
    (draft.tmpCleanupEnabled && (!saved.tmpCleanupEnabled || draft.tmpIdleHours < saved.tmpIdleHours))
  );
  useEffect(() => {
    if (!needsPreview || !draft || !Number.isInteger(draft.retentionDays) || draft.retentionDays < 1) return;
    let live = true;
    const timer = setTimeout(() => {
      void window.dashbear.previewRunCleanup(draft).then(result => {
        if (live) setPreview({input:draft,result});
      }).catch(err => { if (live) setError(String(err)); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [draft, needsPreview, revision]);
  const estimate = preview?.input === draft ? preview?.result : undefined;
  const disabled = !draft || !saved || saving || (!inspect && JSON.stringify(draft) === JSON.stringify(saved)) || !!(needsPreview && !estimate);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || disabled) return;
    setSaving(true);
    try {
      const value = await window.dashbear.saveRunSettings(draft);
      setSaved(value); setDraft(value); setInspect(false); setPreview(undefined);
      onToast("已保存本机任务清理设置");
    } catch (err) { onToast(String(err),true); }
    finally { setSaving(false); }
  }
  async function logs(runId?: string) {
    setSaving(true);
    try {
      if (runId) {
        await window.dashbear.restoreCleanedRun(runId);
        onToast("任务已恢复，请刷新任务列表");
        setPreview(undefined); refresh(n => n+1);
      }
      setHistory((await window.dashbear.runCleanupHistory()).items);
    } catch (err) { onToast(String(err),true); }
    finally { setSaving(false); }
  }
  function change(value: Partial<RunSettings>) {
    setError("");
    if (draft && saved) setDraft({...draft,...value,
      ...(value.cleanupEnabled === false ? {retentionDays:saved.retentionDays} : {}),
      ...(value.tmpCleanupEnabled === false ? {tmpIdleHours:saved.tmpIdleHours} : {}),
    });
  }
  return <form className="db-section-card db-run-settings" data-testid="run-settings" onSubmit={save}>
    <div className="db-section-head">
      <h3>任务清理</h3>
      <button className="db-btn db-btn-primary" type="submit" disabled={disabled}>保存设置</button>
    </div>
    {!draft ? <p>{error || "正在读取…"}</p> : <fieldset disabled={saving}>
      <legend>适用于本机所有课题</legend>
      <div className="db-run-cleanup">
        <label className="db-switch"><input name="tmpCleanupEnabled" type="checkbox" checked={draft.tmpCleanupEnabled}
          onChange={e => change({tmpCleanupEnabled:e.target.checked})}/>自动清理临时文件</label>
        <label>闲置 <input className="db-input" name="tmpIdleHours" type="number" min={1} max={8760} step="any" required
          value={draft.tmpIdleHours || ""} disabled={!draft.tmpCleanupEnabled}
          onChange={e => change({tmpIdleHours:Number(e.target.value)})}/> 小时</label>
      </div>
      <p>仅清理任务根目录的 tmp/，跳过正在使用的内容。收藏不会保护临时文件。</p>
      <div className="db-run-cleanup">
        <label className="db-switch"><input name="cleanupEnabled" type="checkbox" checked={draft.cleanupEnabled}
          onChange={e => change({cleanupEnabled:e.target.checked})}/>自动清理未收藏的任务</label>
        <label>无活动 <input className="db-input" name="retentionDays" type="number" min={1} step={1} required
          value={draft.retentionDays || ""} disabled={!draft.cleanupEnabled}
          onChange={e => change({retentionDays:Number(e.target.value)})}/> 天</label>
      </div>
      <p>到期会移走整个任务，包括报告、证据、产物、补丁和登记。课题中已应用的修改不会回退。移走后可在清理记录中恢复，保留 7 天。</p>
      {draft.tmpCleanupEnabled && <p>保存后，旧版任务的临时目录也会纳入清理，从保存时间开始重新计时。</p>}
      {!needsPreview && <button type="button" className="db-btn sm" onClick={() => setInspect(true)}>预览清理范围</button>}
      {needsPreview && <div role="status" className="db-run-warning" data-testid="cleanup-preview">
        {estimate ? <>预计涉及 {estimate.count} 个任务，约 {size(estimate.bytes)}。临时目录 {estimate.tmpCount} 个，约 {size(estimate.tmpBytes)}。
          {estimate.examples.length > 0 && <p>{estimate.examples.join("、")}</p>}</> :
          error ? <>{error} <button type="button" className="db-btn sm" onClick={() => {setError(""); refresh(n=>n+1);}}>重试</button></> : "正在核对清理范围…"}
      </div>}
      <button className="db-btn sm" type="button" onClick={() => void logs()}>{history ? "刷新" : "查看"}清理记录</button>
      {history?.length === 0 && <p>暂无清理记录</p>}
      {history?.map((row,i) => <p key={i}>
        {runTime(row.at,true)} · {actions[row.action]} · {row.title || row.runId} · {size(row.bytes)}
        {row.recoverUntil && Date.parse(row.recoverUntil) > Date.now() &&
          <button className="db-btn sm" type="button" onClick={() => void logs(row.runId)}>恢复任务（截至 {runTime(row.recoverUntil,true)}）</button>}
      </p>)}
    </fieldset>}
  </form>;
}
