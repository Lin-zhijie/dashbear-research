import React, { useEffect, useRef, useState } from "react";
import type { AppUpdateState } from "../types.js";

const restartHint = "当前运行的管理台尚未加载更新功能。请在系统托盘右键点击 DashBear，选择「退出管理台（内核继续运行）」，再从快捷方式或 run.cmd 重新打开。";
function updateError(e: unknown) {
  return /No handler registered for ['"]manager:app-update/.test(String(e))
    ? restartHint
    : String(e).replace(/^(?:Error:\s*|Error invoking remote method '[^']+':\s*)+/, "");
}

export function AppUpdateCard() {
  const [state, setState] = useState<AppUpdateState>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    if (!window.dashbear.appUpdate || !window.dashbear.onAppUpdate) {
      setError(restartHint);
      return;
    }
    const ticket = ++revision.current;
    const off = window.dashbear.onAppUpdate(next => {
      revision.current++;
      setState(next);
      setPending(false);
    });
    void window.dashbear.appUpdate("status").then(next => {
      if (revision.current === ticket) setState(next);
    }).catch(e => { if (revision.current === ticket) setError(updateError(e)); });
    return () => { revision.current++; off(); };
  }, []);

  async function run(action: "check" | "prepare" | "activate" | "rollback") {
    const ticket = ++revision.current;
    setPending(true);
    setError("");
    try {
      const next = await window.dashbear.appUpdate(action);
      if (revision.current === ticket) setState(next);
    } catch (e) {
      if (revision.current === ticket) setError(updateError(e));
    } finally {
      if (revision.current === ticket) setPending(false);
    }
  }

  const progress = state?.progress;
  const busy = pending || !!progress;
  const ready = state?.ready;
  const failure = error || state?.error;
  return (
    <div className="db-section-card" data-testid="app-updates">
      <div className="db-section-head">
        <h3>软件更新</h3>
        <button type="button" className="db-btn" disabled={busy || error === restartHint} onClick={() => void run("check")}>
          {progress && !progress.step ? "检查中…" : "检查更新"}
        </button>
      </div>
      <strong>DashBear Research {state && "v" + state.current}</strong>
      <p className="db-page-subtitle">
        从 GitHub 检查正式版。新版本在独立目录构建，原安装目录和本机数据会保留。
      </p>
      {progress ? (
        <div role="status" style={{ marginTop: 12 }}>
          {progress.step && progress.step + " / " + progress.total + " · "}{progress.label}
          <progress aria-label={progress.label} value={progress.step ? progress.step - 1 : undefined}
            max={progress.total} style={{ width: "100%", accentColor: "var(--db-accent)", display: "block" }} />
        </div>
      ) : failure ? <p role="alert" style={{ color: "var(--db-danger)" }}>{failure}</p>
        : state?.message && <p role="status">{state.message}</p>}
      {(ready || state?.available || state?.previous) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          {state?.available && (
            <button className={ready === state.latest ? "db-btn" : "db-btn db-btn-primary"}
              disabled={busy} onClick={() => void run("prepare")}>
              {ready === state.latest ? "重新准备" : "下载并准备"} v{state.latest}
            </button>
          )}
          {ready && (
            <button className="db-btn db-btn-primary" disabled={busy} onClick={() => void run("activate")}>
              重启并切换到 v{ready}
            </button>
          )}
          {state?.previous && (
            <button className="db-btn" disabled={busy} onClick={() => void run("rollback")}>
              切回 v{state.previous}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
