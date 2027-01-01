import React, { useEffect, useLayoutEffect, useState } from "react";
import type { RunSettings, RunCleanupPreview, RunCleanupEvent } from "../types.js";
import { SettingGroup, SettingRow } from "./SettingRow.js";
import { runTime } from "../task-requests.js";

const actions = {tmp:"清理临时文件", removed:"移至可恢复区", restored:"恢复任务", purged:"永久清除"};
const size = (bytes: number) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ?
  (bytes / 1024).toFixed(1) + " KB" : (bytes / 1048576).toFixed(1) + " MB";

export function RunSettingsCard({ onToast, onEdit }: {
  onToast: (message: string, isError?: boolean) => void;
  onEdit?: (state: "clean" | "dirty" | "saving") => void;
}) {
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
  const dirty = !!draft && !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  useLayoutEffect(() => {
    onEdit?.(saving ? "saving" : dirty ? "dirty" : "clean");
  }, [onEdit, saving, dirty]);
  const disabled = !draft || !saved || saving || (!inspect && !dirty) || !!(needsPreview && !estimate);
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
  return <form className="db-run-settings" data-testid="run-settings" data-setting-anchor="cleanup" onSubmit={save}>
    <SettingGroup title="任务清理">
      {!draft ? <p>{error || "正在读取…"}</p> : <fieldset disabled={saving} aria-label="本机所有课题的清理设置">
        <SettingRow label="自动清理临时文件"
          description="清理任务根目录的 tmp/，包括收藏的任务。清理后无法恢复。"
          help="以任务最近活动和临时文件最后写入中较晚的时间为准，跳过正在使用的内容。">
          <input className="db-setting-toggle" role="switch" aria-label="自动清理临时文件" name="tmpCleanupEnabled" type="checkbox" checked={draft.tmpCleanupEnabled}
            onChange={e => change({tmpCleanupEnabled:e.target.checked})}/>
        </SettingRow>
        <SettingRow label="临时文件闲置时长"
          description={draft.tmpCleanupEnabled && "保存后，旧版任务的临时目录也会纳入清理，从保存时间重新计时。"}>
          <label><input aria-label="临时文件闲置时长（小时）" className="db-input" name="tmpIdleHours" type="number" min={1} max={8760} step="any" required
            value={draft.tmpIdleHours || ""} disabled={!draft.tmpCleanupEnabled}
            onChange={e => change({tmpIdleHours:Number(e.target.value)})}/> 小时</label>
        </SettingRow>
        <SettingRow label="自动清理未收藏的任务"
          description="到期移走整个任务，包括报告、证据、产物、补丁和登记。7 天内可恢复。"
          help="课题中已应用的修改不会回退。即使关闭临时文件清理，临时文件仍会随整条任务移走。">
          <input className="db-setting-toggle" role="switch" aria-label="自动清理未收藏的任务" name="cleanupEnabled" type="checkbox" checked={draft.cleanupEnabled}
            onChange={e => change({cleanupEnabled:e.target.checked})}/>
        </SettingRow>
        <SettingRow label="任务闲置时长" description="从任务最近一次活动算起，浏览不会重新计时。">
          <label><input aria-label="任务闲置时长（天）" className="db-input" name="retentionDays" type="number" min={1} step={1} required
            value={draft.retentionDays || ""} disabled={!draft.cleanupEnabled}
            onChange={e => change({retentionDays:Number(e.target.value)})}/> 天</label>
        </SettingRow>
        <SettingRow label="清理范围" description="适用于本机所有课题。">
          {!needsPreview && <button type="button" className="db-btn" onClick={() => setInspect(true)}>预览清理范围</button>}
          <button className="db-btn db-btn-primary" type="submit" disabled={disabled}>保存设置</button>
        </SettingRow>
        {needsPreview && <div role="status" className="db-run-warning" data-testid="cleanup-preview">
          {estimate ? <>预计涉及 {estimate.count} 个任务，约 {size(estimate.bytes)}。临时目录 {estimate.tmpCount} 个，约 {size(estimate.tmpBytes)}。
            {estimate.examples.length > 0 && <p>{estimate.examples.join("、")}</p>}</> :
            error ? <>{error} <button type="button" className="db-btn sm" onClick={() => {setError(""); refresh(n=>n+1);}}>重试</button></> : "正在核对清理范围…"}
        </div>}
        <SettingRow label="清理记录" description="可恢复 7 天内移走的整条任务。">
          <button className="db-btn" type="button" onClick={() => void logs()}>{history ? "刷新" : "查看"}清理记录</button>
        </SettingRow>
        {history?.length === 0 && <p>暂无清理记录</p>}
        {history?.map((row,i) => <SettingRow key={i} label={row.title || row.runId}
          description={`${runTime(row.at,true)} · ${actions[row.action]} · ${size(row.bytes)}`}>
          {row.recoverUntil && Date.parse(row.recoverUntil) > Date.now() &&
            <button className="db-btn sm" type="button" onClick={() => void logs(row.runId)}>恢复任务（截至 {runTime(row.recoverUntil,true)}）</button>}
        </SettingRow>)}
      </fieldset>}
    </SettingGroup>
  </form>;
}
