import { pluginLabel } from "../plugin-labels.js";
import React, { useEffect, useRef, useState } from "react";
import type { AppUpdateAction, AppUpdateState } from "../types.js";
import "./AppUpdateCard.css";

const restartHint = "当前运行的管理台尚未加载更新功能。请在系统托盘右键点击 DashBear，选择「退出管理台（内核继续运行）」，再从快捷方式或 run.cmd 重新打开。";
const pluginRestartHint = "安装或升级会重启工作台和运行中的内核。手动停止的内核会保持停止。";
const pluginCliHint = "同时配置命令行，保留已有同名命令。";
const sourceRestartHint = "安装或更新后请先保存工作，再手动点击右上角「重启内核和插件」使插件生效。";

function updateError(e: unknown) {
  return /No handler registered for ['"]manager:app-update/.test(String(e))
    ? restartHint
    : String(e).replace(/^(?:Error:\s*|Error invoking remote method '[^']+':\s*)+/, "");
}

function formatCheckTime(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function pluginVersionLabel(plugin: NonNullable<AppUpdateState["plugin"]>) {
  if (plugin.action === "install") {
    return plugin.latest ? `最新 v${plugin.latest}` : "";
  }
  if (plugin.action === "update") {
    if (plugin.current && plugin.latest) return `v${plugin.current} → v${plugin.latest}`;
    if (plugin.latest) return `最新 v${plugin.latest}`;
    if (plugin.current) return `已安装 v${plugin.current}`;
    return "";
  }
  if (plugin.current && plugin.latest && plugin.current === plugin.latest) return `v${plugin.current}（最新）`;
  if (plugin.current) return `已安装 v${plugin.current}`;
  if (plugin.latest) return `最新 v${plugin.latest}`;
  return "";
}

function pluginStatusLabel(plugin: NonNullable<AppUpdateState["plugin"]>) {
  if (!plugin.current) return plugin.action === "install" ? "可安装" : "未安装";
  if (plugin.note?.includes("保留现有挂载")) return "开发挂载";
  if (plugin.note?.includes("已停用")) return "已停用";
  return plugin.action === "update" ? "已安装 · 可更新" : "已安装";
}

function useAppUpdateState() {
  const [state, setState] = useState<AppUpdateState>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [activeAction, setActiveAction] = useState<AppUpdateAction>();
  const revision = useRef(0);
  const actionRevision = useRef(0);

  useEffect(() => {
    if (!window.dashbear.appUpdate || !window.dashbear.onAppUpdate) {
      setError(restartHint);
      return;
    }
    const ticket = ++revision.current;
    const off = window.dashbear.onAppUpdate(next => {
      revision.current++;
      setState(next);
    });
    void window.dashbear.appUpdate("status").then(next => {
      if (revision.current === ticket) setState(next);
    }).catch(e => { if (revision.current === ticket) setError(updateError(e)); });
    return () => {
      revision.current++;
      actionRevision.current++;
      off();
    };
  }, []);

  async function run(action: AppUpdateAction) {
    revision.current++;
    const ticket = ++actionRevision.current;
    setPending(true);
    setActiveAction(action);
    setError("");
    try {
      const next = await window.dashbear.appUpdate(action);
      if (actionRevision.current === ticket) setState(next);
      return next;
    } catch (e) {
      if (actionRevision.current === ticket) setError(updateError(e));
      return undefined;
    } finally {
      if (actionRevision.current === ticket) {
        setPending(false);
        setActiveAction(undefined);
      }
    }
  }

  return { state, error, pending, activeAction, run };
}

function UpdateProgress({ progress }: { progress?: AppUpdateState["progress"] }) {
  if (!progress) return null;
  const range = progress.step !== undefined && progress.total !== undefined && progress.total > 0
    ? { value: Math.max(0, progress.step - 1), max: progress.total, prefix: `${progress.step} / ${progress.total} · ` }
    : undefined;
  return (
    <div role="status" className="db-app-update-progress">
      {range?.prefix}{progress.label}
      <progress aria-label={progress.label} value={range?.value} max={range?.max} />
    </div>
  );
}

export function AppUpdateCard() {
  const { state, error, pending, activeAction, run } = useAppUpdateState();
  const progress = state?.progress;
  const busy = pending || !!progress;
  const ready = state?.ready;
  const failure = error || state?.error;
  const packaged = state?.packaged === true;
  const bridgeUnavailable = error === restartHint;

  if (window.dashbear.developmentRoot) {
    return (
      <section className="db-section-card db-app-update" data-testid="app-updates">
        <h3>独立开发模式</h3>
        <p className="db-page-subtitle">使用当前源码。更新后运行 npm run build 并重启。课题请放在开发目录的 topics 子目录内。</p>
        <p className="db-app-update-meta" style={{ overflowWrap: "anywhere" }}>{window.dashbear.developmentRoot}</p>
        <p className="db-app-update-note">可选插件的安装与更新位于「插件管理」。</p>
      </section>
    );
  }

  if (packaged) {
    const plugin = state?.plugin;
    const pluginName = plugin ? pluginLabel(plugin.id, plugin.displayName || plugin.id) : "";
    const desktopUpdate = state?.available === true;
    const pluginUpdateBundled = desktopUpdate && plugin?.action === "update";
    const checking = activeAction === "check"
      || (!activeAction && !!progress && progress.step === undefined && progress.label.includes("检查"));
    const lastChecked = formatCheckTime(state?.lastChecked);
    return (
      <div className="db-section-card db-app-update" data-testid="app-updates">
        <div className="db-section-head">
          <h3>软件更新</h3>
          <button type="button" className="db-btn" disabled={busy || bridgeUnavailable} onClick={() => void run("check")}>
            {checking ? "检查中…" : "检查更新"}
          </button>
        </div>
        <strong>DashBear Research {state && "v" + state.current}{desktopUpdate && state?.latest ? ` → v${state.latest}` : ""}</strong>
        {desktopUpdate && state?.downloadBytes && <p className="db-app-update-meta">
          完整安装包 {(state.downloadBytes / 1_000_000).toFixed(1)} MB。更新会重启工作台和运行中的内核。
        </p>}
        {state?.gitMissing && <p className="db-app-update-note">未检测到 Git。使用课题版本管理和补丁功能前，请安装 Git for Windows。</p>}
        <UpdateProgress progress={progress} />
        {failure ? (
          <p role="alert" className="db-app-update-error">{failure}</p>
        ) : !progress && state?.message ? (
          <p role="status" className="db-app-update-message">{state.message}</p>
        ) : null}
        <p className="db-app-update-meta">最近成功检查 {state?.lastChecked && lastChecked
          ? <time dateTime={state.lastChecked} title={state.lastChecked}>{lastChecked}</time>
          : "暂无记录"}</p>
        {desktopUpdate && (
          <div className="db-app-update-actions">
            <button type="button" className="db-btn db-btn-primary" disabled={busy || bridgeUnavailable}
              title={state.latest ? `更新到 v${state.latest} 并重启` : "更新并重启"}
              onClick={() => void run("install")}>
              更新并重启
            </button>
          </div>
        )}
        <p className="db-app-update-note" data-testid="plugin-management-hint">
          {pluginUpdateBundled ? (
            <>可选插件 <strong>{pluginName}</strong> 也有更新，点击“更新并重启”时会一起更新。插件详情见「插件管理」。</>
          ) : plugin?.action === "update" && pluginName ? (
            <>可选插件 <strong>{pluginName}</strong> 有更新，请到「插件管理」查看并更新。</>
          ) : (
            <>可选插件的安装与更新位于「插件管理」。</>
          )}
        </p>
        <div className="db-app-update-auto">
          <label className="db-switch">
            <input type="checkbox" checked={state?.autoCheck === true} disabled={busy || bridgeUnavailable}
              onChange={event => void run(event.target.checked ? "auto-on" : "auto-off")} />
            自动检查更新
          </label>
          <p className="db-app-update-note">工作台运行时自动检查，成功后 6 小时再查，失败会稍后重试。发现新版本时提醒。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="db-section-card" data-testid="app-updates">
      <div className="db-section-head">
        <h3>软件更新</h3>
        <button type="button" className="db-btn" disabled={busy || bridgeUnavailable} onClick={() => void run("check")}>
          {progress && !progress.step ? "检查中…" : "检查更新"}
        </button>
      </div>
      <strong>DashBear Research {state && "v" + state.current}</strong>
      <p className="db-page-subtitle">
        从 GitHub 检查正式版。新版本在独立目录构建，原安装目录和本机数据会保留。
      </p>
      <UpdateProgress progress={progress} />
      {failure ? <p role="alert" style={{ color: "var(--db-danger)" }}>{failure}</p>
        : !progress && state?.message && <p role="status">{state.message}</p>}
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
      <p className="db-app-update-note">可选插件的安装与更新位于「插件管理」。</p>
    </div>
  );
}

export function OptionalPluginCard() {
  const { state, error, pending, activeAction, run } = useAppUpdateState();
  const [sourceRestartNeeded, setSourceRestartNeeded] = useState(false);
  const progress = state?.progress;
  const busy = pending || !!progress;
  const failure = error || state?.error;
  const packaged = state?.packaged === true;
  const developmentMode = !!window.dashbear.developmentRoot;
  const plugin = state?.plugin;
  const bridgeUnavailable = error === restartHint;
  const showCard = packaged || !!plugin || !!failure;

  if (!showCard) return null;

  const pluginName = plugin ? pluginLabel(plugin.id, plugin.displayName || plugin.id) : "";
  const pluginVersion = plugin ? pluginVersionLabel(plugin) : "";
  const pluginStatus = plugin ? pluginStatusLabel(plugin) : "";
  const desktopUpdate = state?.available === true;
  const canInstall = !!plugin && plugin.action === "install" && !plugin.current && !plugin.note;
  const canUpdate = !!plugin && plugin.action === "update" && !!plugin.current && !plugin.note;
  const updateBlockedByDesktop = canUpdate && packaged && desktopUpdate;
  const checking = activeAction === "check"
    || (!activeAction && !!progress && progress.step === undefined && progress.label.includes("检查"));

  async function installPlugin() {
    setSourceRestartNeeded(false);
    const next = await run("install-plugin");
    if (!packaged && next && !next.error && !next.progress) setSourceRestartNeeded(true);
  }

  return (
    <section className="db-section-card db-app-update db-app-update-plugin-card" data-testid="plugin-updates">
      <div className="db-section-head">
        <div>
          <h3>可安装插件</h3>
          <p className="db-page-subtitle db-app-update-plugin-subtitle">
            从插件自己的 GitHub Releases 下载并校验。{developmentMode ? "开发模式只添加测试副本。" : pluginCliHint}
          </p>
        </div>
        {packaged && (
          <button type="button" className="db-btn" disabled={busy || bridgeUnavailable} onClick={() => void run("check")}>
            {checking ? "检查中…" : "检查更新"}
          </button>
        )}
      </div>
      {!state && !failure && <p className="db-app-update-note">正在读取可选插件状态…</p>}
      <UpdateProgress progress={progress} />
      {failure && <p role="alert" className="db-app-update-error">{failure}</p>}
      {plugin ? (
        <>
          <div className="db-app-update-plugin-row">
            <div className="db-app-update-plugin-name">
              <strong>{pluginName}</strong>
              {pluginStatus && <span className="db-pill">{pluginStatus}</span>}
              {pluginVersion && <span className="db-app-update-plugin-version">{pluginVersion}</span>}
            </div>
            {canInstall && (
              <button type="button" className="db-btn db-btn-primary" disabled={busy || bridgeUnavailable}
                title={plugin.latest ? `安装 v${plugin.latest}` : `安装 ${pluginName}`}
                onClick={() => void installPlugin()}>
                {activeAction === "install-plugin" ? "正在安装…" : "安装" + pluginName}
              </button>
            )}
            {canUpdate && !updateBlockedByDesktop && (
              <button type="button" className="db-btn db-btn-primary" disabled={busy || bridgeUnavailable}
                title={plugin.latest ? `更新到 v${plugin.latest}` : `更新 ${pluginName}`}
                onClick={() => void installPlugin()}>
                {activeAction === "install-plugin" ? "正在更新…" : "更新" + pluginName}
              </button>
            )}
          </div>
          {updateBlockedByDesktop && (
            <p className="db-app-update-note">
              桌面端也有更新。请到「外观与通用 → 软件更新」点击“更新并重启”，会一起更新 {pluginName}。
            </p>
          )}
          {plugin.note && <p className="db-app-update-note">{plugin.note}</p>}
          {plugin.cli && <p className="db-app-update-note db-app-update-plugin-cli">{plugin.cli}</p>}
          {(canInstall || canUpdate) && !updateBlockedByDesktop && (
            <p className="db-app-update-note">{packaged ? pluginRestartHint : sourceRestartHint}</p>
          )}
        </>
      ) : !failure && state ? (
        <p className="db-app-update-note">当前版本未提供可选插件。</p>
      ) : null}
      {!sourceRestartNeeded && !progress && !failure && state?.message && (
        <p role="status" className="db-app-update-message">{state.message}</p>
      )}
      {sourceRestartNeeded && (
        <p role="status" className="db-app-update-message">{sourceRestartHint}</p>
      )}
    </section>
  );
}
