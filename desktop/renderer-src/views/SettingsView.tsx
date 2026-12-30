import type { BackgroundHistoryItem } from "../topic-memory.js";
import { globalViewTitles } from "../types.js";
import { AppUpdateCard, OptionalPluginCard } from "./AppUpdateCard.js";
import { RunSettingsCard } from "./RunSettingsCard.js";
import { AgentConnections, LinkSwitch } from "./AgentConnections.js";
import React, { useEffect, useMemo, useState } from "react";
import { ToolsView } from "./ToolsView.js";
import type { ToolsSubRoute } from "../navigation-history.js";
import type {
  AccentMode,
  GlobalViewId,
  ManagerState,
  PluginDescriptor,
  ThemeMode,
} from "../types.js";

interface Props {
  state: ManagerState | null;
  plugins: PluginDescriptor[];
  section: Exclude<GlobalViewId, "guidance">;
  toolsNavRequest?: { seq: number; sub?: ToolsSubRoute } | null;
  onToolsNavChange?: (sub: ToolsSubRoute, mode: "push" | "replace") => void;
  theme: ThemeMode;
  accent: AccentMode;
  onThemeChange: (t: ThemeMode) => void;
  onAccentChange: (a: AccentMode) => void;
  onPluginsUpdated: (plugins: PluginDescriptor[]) => void;
  onStateUpdated: (state: ManagerState) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const SettingsView: React.FC<Props> = ({
  state,
  plugins,
  section,
  toolsNavRequest,
  onToolsNavChange,
  theme,
  accent,
  onThemeChange,
  onAccentChange,
  onPluginsUpdated,
  onStateUpdated,
  onToast,
}) => {
  const [installError, setInstallError] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  // Diagnostics / Interactions
  const [historyKind, setHistoryKind] = useState<"application" | "wire" | "background">("application");
  const [historyData, setHistoryData] = useState<any>(null);
  const [selectedInteraction, setSelectedInteraction] = useState<any>(null);

  const runAction = async (key: string, fn: () => Promise<ManagerState>, okMsg?: string) => {
    setBusyAction(key);
    try {
      const next = await fn();
      if (next && typeof next === "object" && "kernel" in next && next.kernel) {
        onStateUpdated(next);
      } else {
        const fresh = await window.dashbear.getState();
        onStateUpdated(fresh);
      }
      if (okMsg) onToast(okMsg);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusyAction(null);
    }
  };

  useEffect(() => {
    if (section === "diagnostics") {
      void window.dashbear.listInteractions(80).then(data => {
        setHistoryData(data);
        const first = data?.application?.[0] ?? data?.interactions?.[0] ?? null;
        setSelectedInteraction(first);
      }).catch(() => undefined);
    }
  }, [section, state?.kernel?.state]);

  const interactionItems: any[] = useMemo(() => {
    if (!historyData) return [];
    if (historyKind === "wire") return Array.isArray(historyData.wire) ? historyData.wire : [];
    return Array.isArray(historyData.application) ? historyData.application : [];
  }, [historyData, historyKind]);

  const handleTogglePlugin = async (pluginId: string, nextEnabled: boolean) => {
    setBusyAction(`plugin:${pluginId}`);
    try {
      const currentEnabled = plugins.filter(p => p.enabled).map(p => p.manifest.id);
      const nextIds = nextEnabled
        ? [...new Set([...currentEnabled, pluginId])]
        : currentEnabled.filter(id => id !== pluginId);
      const res = await window.dashbear.setEnabledPlugins(nextIds);
      onStateUpdated(res.state);
      onPluginsUpdated(res.plugins);
      onToast(nextEnabled ? `已启用插件 ${pluginId}，内核与 AGENTS.md 已刷新` : `已停用插件 ${pluginId}，内核已重启`);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusyAction(null);
    }
  };

  const applyPluginPaths = async (paths: string[], okMsg: string) => {
    setBusyAction("plugin-paths");
    try {
      const res = await window.dashbear.setPluginPaths(paths);
      onStateUpdated(res.state);
      onPluginsUpdated(res.plugins);
      onToast(okMsg);
    } catch (error) {
      onToast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddPluginPath = async () => {
    setBusyAction("install");
    setInstallError("");
    try {
      const result = await window.dashbear.addPlugin();
      if (!result) return;
      onStateUpdated(result.state);
      onPluginsUpdated(result.plugins);
      onToast(result.installed.length ? "已安装并添加 " + result.installed.join("、") : "已添加预构建插件");
    } catch (error) {
      setInstallError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemovePluginPath = async (target: string) => {
    await applyPluginPaths(pluginPaths.filter(item => item !== target), `已移除插件路径 ${target}`);
  };

  const logs = state?.kernel?.logs ?? [];
  const pluginPaths = state?.config?.plugins?.paths ?? [];
  const kernelState = state?.kernel?.state ?? "stopped";
  const running = kernelState === "running";
  const transitioning = !!busyAction || ["starting", "building", "stopping"].includes(kernelState);
  const endpoint = state?.config?.endpoint;

  return (
    <div className="db-page-scroll" data-testid={`view-global-${section}`}>
      {/* ===== 1. 内核服务 ===== */}
      {section === "kernel" && (
        <div data-testid="settings-kernel">
          <div className="db-page-header">
            <div>
              <h1>{globalViewTitles.kernel}</h1>
              <p className="db-page-subtitle">启停和重启内核时，嵌入插件同步生效。独立版服务不受影响。</p>
            </div>
            <div className="db-toolbar-group">
              <button type="button" className={running ? "db-btn" : "db-btn db-btn-primary"} data-testid="btn-start-kernel" disabled={transitioning || running} onClick={() => void runAction("start", window.dashbear.startKernel, "内核已启动")}>启动</button>
              <button type="button" className="db-btn" data-testid="btn-stop-kernel" disabled={transitioning || !running} onClick={() => void runAction("stop", window.dashbear.stopKernel, "内核已停止")}>停止</button>
              <button type="button" className={running ? "db-btn db-btn-primary" : "db-btn"} data-testid="btn-restart-kernel" disabled={transitioning || !running} onClick={() => void runAction("restart", window.dashbear.restartKernel, "内核已重启")}>重启</button>
              <button type="button" className="db-btn" data-testid="btn-reload-mcp" disabled={!!busyAction} onClick={() => void runAction("reload", window.dashbear.detectAgents, "已更新客户端和 MCP 探测结果")}>重新检测</button>
              <button type="button" className="db-btn db-btn-ghost" onClick={() => void window.dashbear.openConfig()}>打开配置目录</button>
            </div>
          </div>

          <div className="db-kernel-metrics">
            <div className="db-metric-card">
              <span className="db-metric-label">内核状态</span>
              <span className="db-metric-value" style={{ fontSize: 16, display: "inline-flex", alignItems: "center", gap: 8 }}>
                {{ running: "运行中", stopped: "已停止", starting: "启动中", stopping: "停止中", building: "构建中", error: "异常" }[kernelState]}
              </span>
            </div>
            <div className="db-metric-card">
              <span className="db-metric-label">MCP 端点</span>
              <button type="button" className="db-endpoint" disabled={!endpoint} title="复制 MCP 端点"
                onClick={async () => {
                  if (!endpoint) return;
                  try { await navigator.clipboard.writeText(endpoint); onToast("已复制 MCP 端点"); }
                  catch { onToast("未能复制，请手动选择地址", true); }
                }}><code>{endpoint ?? "暂无地址"}</code>{endpoint && <span>复制</span>}</button>
            </div>
            <div className="db-metric-card">
              <span className="db-metric-label">进程 PID</span>
              <span className="db-metric-value" style={{ fontSize: 16 }}>{state?.kernel?.pid ?? "-"}</span>
            </div>
            <div className="db-metric-card">
              <span className="db-metric-label">已启用插件</span>
              <span className="db-metric-value" style={{ fontSize: 16 }}>{plugins.filter(p => p.enabled).length}</span>
            </div>
          </div>

          <div className="db-section-card">
            <div className="db-section-head"><h3>实时运行日志</h3></div>
            <pre className="db-code-block" style={{ maxHeight: 380 }}>
              {logs.length === 0
                ? "暂无日志输出。"
                : logs.map(item => (typeof item === "string" ? item : `[${item.at}] ${item.text}`)).join("\n")}
            </pre>
          </div>
        </div>
      )}

      {/* ===== 2. AI 客户端接入 ===== */}
      {section === "mcp" && (
        <div data-testid="settings-mcp">
          <AgentConnections state={state} onStateUpdated={onStateUpdated} onToast={onToast} />
        </div>
      )}

      {/* ===== 3. 命令与接口 ===== */}
      {section === "tools" && (
        <ToolsView plugins={plugins} request={toolsNavRequest} onNavigate={onToolsNavChange} onToast={onToast}
          runtimeKey={JSON.stringify([kernelState, state?.kernel?.pid, state?.kernel?.startedAt, state?.pluginGeneration, pluginPaths])} />
      )}

      {/* ===== 4. 插件管理 ===== */}
      {section === "plugins" && (
        <div data-testid="settings-plugins">
          <div className="db-page-header">
            <div>
              <h1>{globalViewTitles.plugins}</h1>
              <p className="db-page-subtitle">嵌入插件随内核启动、暂停和重载。独立运行的服务不受影响。</p>
            </div>
            <button type="button" className="db-btn" data-testid="restart-kernel-plugins"
              disabled={!!busyAction || kernelState === "starting" || kernelState === "stopping" || kernelState === "building"}
              onClick={() => void runAction("restart", window.dashbear.restartKernel, "内核已重启，嵌入插件将按需重新加载")}>
              {busyAction === "restart" ? "正在重启…" : "重启内核和插件"}
            </button>
          </div>

          {plugins.map(p => (
            <div key={p.manifest.id} className="db-section-card" data-plugin-card={p.manifest.id}>
              <div className="db-section-head">
                <div>
                  <h3 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    {p.manifest.displayName}
                    <span className="db-pill">{!p.enabled ? "未启用" : kernelState !== "running" ? "随内核暂停" : p.loadError ? "加载失败" : "随内核运行"}</span>
                    <span className="db-pill">v{p.manifest.version}</span>
                  </h3>
                  <div style={{ fontSize: 12.5, color: "var(--db-ink-muted)", marginTop: 4 }}>
                    {p.manifest.layer1.coverage}
                  </div>
                </div>
                <div className="db-switch">
                  <LinkSwitch label={p.manifest.displayName} enabled={p.enabled} busy={!!busyAction}
                    pluginId={p.manifest.id} change={next => void handleTogglePlugin(p.manifest.id, next)} />
                  <span>{p.enabled ? "已启用" : "已停用"}</span>
                </div>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 10, fontSize: 12.5 }}>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>资产目录与独立经验</div>
                  <div style={{ color: "var(--db-ink-secondary)", lineHeight: 1.6 }}>
                    目录：<code>&lt;课题工作区&gt;/{p.manifest.workspaceDir}/</code><br />
                    经验工具：<code>{p.manifest.layer1.bootstrapTool}</code><br />
                    MCP 工具：{p.manifest.layer1.tools.length} 个
                  </div>
                </div>
                <div>
                  <div style={{ fontWeight: 600, marginBottom: 4 }}>运行环境依赖检测</div>
                  <div style={{ color: "var(--db-ink-secondary)", lineHeight: 1.6 }}>
                    {p.runtime.map(chk => (
                      <div key={chk.id} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span className={`db-dot ${chk.available ? "is-running" : "is-error"}`} />
                        <span>{chk.label}：{chk.detail}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid var(--db-border-subtle)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, fontSize: 12.5 }}>
                <span style={{ color: "var(--db-ink-muted)" }}>
                  独立启动 <code>{p.manifest.standalone?.commandHint ?? p.manifest.standaloneCommand}</code>
                  {p.manifest.standalone
                    ? `（端口 ${p.manifest.standalone.defaultPort}）`
                    : "（暂不支持独立运行）"}
                </span>
                <div className="db-toolbar-group">
                  {p.manifest.standalone ? (
                    <button
                      type="button"
                      className="db-btn db-btn-primary"
                      data-testid={`open-standalone-${p.manifest.id}`}
                      disabled={busyAction === `standalone:${p.manifest.id}`}
                      onClick={async () => {
                        setBusyAction(`standalone:${p.manifest.id}`);
                        try {
                          const res = await window.dashbear.openPluginStandalone({ pluginId: p.manifest.id });
                          onToast(res.started ? `已启动并打开 ${p.manifest.standaloneName} 独立主页（${res.uiUrl}）` : `已打开 ${p.manifest.standaloneName} 独立主页（${res.uiUrl}）`);
                        } catch (error) {
                          onToast(error instanceof Error ? error.message : String(error), true);
                        } finally {
                          setBusyAction(null);
                        }
                      }}
                    >
                      {busyAction === `standalone:${p.manifest.id}` ? "启动中..." : "独立窗口打开 ↗"}
                    </button>
                  ) : null}
                  {p.manifest.standalone && <button
                    type="button"
                    className="db-btn"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(p.manifest.standalone?.commandHint ?? p.manifest.standaloneCommand);
                        onToast("已复制独立启动命令");
                      } catch { onToast("复制失败，请手动选择命令", true); }
                    }}
                  >
                    复制启动命令
                  </button>}
                </div>
              </div>
            </div>
          ))}
          <OptionalPluginCard key={JSON.stringify([pluginPaths, state?.config?.plugins?.enabled])} />
          <details className="db-plugin-paths">
            <summary>开发者本地挂载 · {pluginPaths.length} 个路径</summary>

          <div className="db-section-card" data-testid="settings-plugin-paths">
            <div className="db-section-head">
              <div>
                <h3>插件发现路径</h3>
                <div style={{ fontSize: 12.5, color: "var(--db-ink-muted)", marginTop: 4 }}>
                  请选择可信目录。将自动运行所选插件的安装脚本，选择集合目录会安装一级子目录中的插件。
                </div>
              </div>
              <button
                type="button"
                className="db-btn db-btn-primary"
                data-testid="btn-add-plugin-path"
                disabled={!!busyAction}
                onClick={() => void handleAddPluginPath()}
              >
                {busyAction === "install" ? "正在安装…" : "安装并添加插件"}
              </button>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--db-ink-muted)", marginBottom: 8 }}>
              {busyAction === "install" ? "正在等待选择或安装依赖、界面和命令行，请勿关闭管理台。" : "移除路径只取消挂载，保留本机命令和独立启动入口。"}
            </div>
            {installError && <pre role="alert" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflow: "auto" }}>{installError}</pre>}
            {pluginPaths.length === 0 ? (
              <div style={{ fontSize: 13, color: "var(--db-ink-muted)" }}>
                尚未配置插件路径，当前不挂载任何插件。
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {pluginPaths.map(item => (
                  <div key={item} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 10px", border: "1px solid var(--db-border-subtle)", borderRadius: 7, fontSize: 12, fontFamily: "var(--db-font-mono)" }}>
                    <span style={{ overflowWrap: "anywhere" }}>{item}</span>
                    <button type="button" className="db-btn db-btn-ghost" disabled={!!busyAction} onClick={() => void handleRemovePluginPath(item)}>移除</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          </details>
        </div>
      )}

      {/* ===== 5. 诊断与日志 ===== */}
      {section === "diagnostics" && (
        <div data-testid="settings-diagnostics">
          <div className="db-page-header">
            <div>
              <h1>{globalViewTitles.diagnostics}</h1>
              <p className="db-page-subtitle">查看工具异常、应用轨迹与 MCP 通信记录。</p>
            </div>
            <div className="db-seg">
              <button type="button" className={historyKind === "background" ? "is-active" : ""} onClick={() => setHistoryKind("background")}>后台异常</button>
              <button type="button" className={historyKind === "application" ? "is-active" : ""} onClick={() => setHistoryKind("application")}>应用轨迹</button>
              <button type="button" className={historyKind === "wire" ? "is-active" : ""} onClick={() => setHistoryKind("wire")}>Wire 往返</button>
            </div>
          </div>

          {historyKind === "background" ? <BackgroundHistory /> : (
          <div className="db-split" style={{ height: "calc(100vh - 180px)", border: "1px solid var(--db-border)", borderRadius: 10 }}>
            <div className="db-split-content">
              <div className="db-page-scroll">
                {selectedInteraction ? (
                  <pre className="db-code-block">{JSON.stringify(selectedInteraction, null, 2)}</pre>
                ) : (
                  <div className="db-empty"><span>选择记录查看详细 JSON 载荷。</span></div>
                )}
              </div>
            </div>
            <div className="db-split-index" style={{ width: 320 }}>
              <div className="db-list-scroll">
                {interactionItems.length === 0 ? (
                  <div className="db-empty"><span>暂无交互轨迹记录。</span></div>
                ) : (
                  interactionItems.map((item: any, idx: number) => (
                    <button
                      key={item.id ?? idx}
                      type="button"
                      className={`db-list-row ${selectedInteraction === item ? "is-active" : ""}`}
                      onClick={() => setSelectedInteraction(item)}
                    >
                      <div className="db-list-row-title">
                        <span>{item.tool || item.method || item.action || "MCP 请求"}</span>
                        <span className="db-pill">{item.status || (item.ok === false ? "error" : "ok")}</span>
                      </div>
                      <div className="db-list-row-meta">{item.at || item.timestamp || ""}</div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
          )}
        </div>
      )}

      {/* ===== 6. 外观与通用 ===== */}
      {section === "appearance" && (
        <div data-testid="settings-appearance">
          <div className="db-page-header">
            <div>
              <h1>{globalViewTitles.appearance}</h1>
              <p className="db-page-subtitle">检查软件更新，设置主题、点缀色与 Run 自动维护。</p>
            </div>
          </div>

          <AppUpdateCard />
          <div className="db-section-card">
            <div className="db-section-head"><h3>主题外观</h3></div>
            <div className="db-field">
              <label>色彩模式</label>
              <div className="db-seg" style={{ width: "fit-content" }}>
                {[
                  ["light", "浅色（纯白画布）"],
                  ["dark", "深色（中性石墨）"],
                  ["system", "跟随系统"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={theme === id ? "is-active" : ""}
                    data-theme-btn={id}
                    onClick={() => onThemeChange(id as ThemeMode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="db-field" style={{ marginBottom: 0 }}>
              <label>强调点缀色</label>
              <div className="db-seg" style={{ width: "fit-content" }}>
                {[
                  ["graphite", "石墨灰（默认）"],
                  ["indigo", "靛蓝"],
                  ["emerald", "翡翠绿"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={accent === id ? "is-active" : ""}
                    data-accent-btn={id}
                    onClick={() => onAccentChange(id as AccentMode)}
                  >
                    <span aria-hidden="true" className="db-accent-swatch" data-accent={id} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <RunSettingsCard onToast={onToast} />
        </div>
      )}
    </div>
  );
};

export function BackgroundHistory() {
  const [items, setItems] = useState<BackgroundHistoryItem[]>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let stale = false;
    window.dashbear.chat.readBackgroundHistory()
      .then(next => { if (!stale) setItems(next); })
      .catch(err => { if (!stale) setError(String(err)); });
    return () => { stale = true; };
  }, [revision]);
  return <section className="db-section-card db-background-history">
    <div className="db-section-head">
      <h3>后台异常历史</h3>
      <button type="button" className="db-btn" disabled={!items && !error} onClick={() => {
        setError("");
        setItems(undefined);
        setRevision(revision + 1);
      }}>刷新</button>
    </div>
    {error ? <p role="alert">{error}</p> : !items ? <p role="status">正在读取记录…</p>
      : !items.length ? <p>暂无后台异常记录。</p>
      : items.map(item => <article key={item.id}>
        <div className="db-list-row-title">
          <strong>{item.source}</strong>
          <span className="db-pill">{item.status}</span>
        </div>
        <p>{item.summary}</p>
        <small>{item.topic} · {new Date(item.at).toLocaleString()}</small>
      </article>)}
  </section>;
}
