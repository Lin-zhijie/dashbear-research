import React, { useEffect, useState } from "react";
import type { RunSettings } from "../types.js";

export function RunSettingsCard({ onToast }: { onToast: (message: string, isError?: boolean) => void }) {
  const [saved, setSaved] = useState<RunSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    window.dashbear.getRunSettings().then(settings => {
      if (!live) return;
      setSaved(settings);
      setEnabled(settings.cleanupEnabled);
    }).catch(err => { if (live) setError(String(err)); });
    return () => { live = false; };
  }, []);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!saved || saving) return;
    const data = new FormData(e.currentTarget);
    setSaving(true);
    try {
      const value = await window.dashbear.saveRunSettings({
        autoArchiveAfterHours: Number(data.get("autoArchiveAfterHours")),
        suspendAfterHours: Number(data.get("suspendAfterHours")),
        cleanupEnabled: enabled,
        retentionDays: enabled ? Number(data.get("retentionDays")) : saved.retentionDays,
      });
      setSaved(value);
      setDirty(false);
      onToast("Run 设置已保存，内核将在一分钟内读取");
    } catch (err) {
      onToast(String(err), true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="db-section-card db-run-settings" data-testid="run-settings" onChange={() => setDirty(true)} onSubmit={save}>
      <div className="db-section-head">
        <h3>Run 设置</h3>
        <button className="db-btn db-btn-primary" type="submit" disabled={!dirty || saving || !saved}>
          {saving ? "保存中…" : "保存设置"}
        </button>
      </div>
      {!saved ? <p>{error || "正在读取…"}</p> : (
        <fieldset disabled={saving}>
          <legend>自动归档与挂起</legend>
          <p>适用于本机所有课题。课题单独配置的归档与挂起时间优先。</p>
          <div className="db-run-timers">
            <label>活跃任务无活动
              <input className="db-input" name="autoArchiveAfterHours" type="number" required min={1} max={8760} step="any" defaultValue={saved.autoArchiveAfterHours} />
              小时后归档
            </label>
            <label>未落地任务无活动
              <input className="db-input" name="suspendAfterHours" type="number" required min={1} max={8760} step="any" defaultValue={saved.suspendAfterHours} />
              小时后挂起
            </label>
          </div>
          <div className="db-run-cleanup">
            <label className="db-switch">
              <input name="cleanupEnabled" type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
              定期清理归档
            </label>
            <label>归档后保留
              <input key={String(enabled)} className="db-input" name="retentionDays" type="number" disabled={!enabled}
                required min={1} step={1} defaultValue={saved.retentionDays} />
              天
            </label>
          </div>
          <p>仅清理本机归档的任务，始终保留收藏。内核启动时及每小时检查，按归档时间计算。</p>
          {enabled && <p className="db-run-warning" role="alert">保存后，已到期和今后到期的归档目录、报告、补丁及登记都将永久删除。取消收藏后，已到期的任务也会被清理。</p>}
        </fieldset>
      )}
    </form>
  );
}
