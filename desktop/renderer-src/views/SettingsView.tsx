import type { BackgroundHistoryItem } from "../topic-memory.js";
import { globalViewTitles } from "../types.js";
import { SettingGroup, SettingRow } from "./SettingRow.js";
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
  onEdit?: React.ComponentProps<typeof RunSettingsCard>["onEdit"];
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
  onEdit,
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
      let stale = false;
      void window.dashbear.listInteractions(80).then(data => {
        if (stale) return;
        setHistoryData(data);
        const first = data?.application?.[0] ?? data?.interactions?.[0] ?? null;
        setSelectedInteraction(first);
      }).catch(() => undefined);
      return () => { stale = true; };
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
          <div className="db-page-header"><h1>{globalViewTitles.kernel}</h1></div>
          <SettingGroup>
            <SettingRow label="内核状态" description={<>
              {{ running: "运行中", stopped: "已停止", starting: "启动中", stopping: "停止中", building: "构建中", error: "异常" }[kernelState]}
              {state?.kernel.pid && ` · PID ${state.kernel.pid}`} · 已启用 {plugins.filter(p => p.enabled).length} 个插件
            </>} help="嵌入插件随内核启停。独立版服务不受影响。">
              <button type="button" className={running ? "db-btn" : "db-btn db-btn-primary"} data-testid="btn-start-kernel" disabled={transitioning || running} onClick={() => void runAction("start", window.dashbear.startKernel, "内核已启动")}>启动</button>
              <button type="button" className="db-btn" data-testid="btn-stop-kernel" disabled={transitioning || !running} onClick={() => void runAction("stop", window.dashbear.stopKernel, "内核已停止")}>停止</button>
              <button type="button" className={running ? "db-btn db-btn-primary" : "db-btn"} data-testid="btn-restart-kernel" disabled={transitioning || !running} onClick={() => void runAction("restart", window.dashbear.restartKernel, "内核已重启")}>重启</button>
            </SettingRow>
            <SettingRow label="客户端与 MCP" description="检测本机客户端及其 MCP 连接。">
              <button type="button" className="db-btn" data-testid="btn-reload-mcp" disabled={!!busyAction} onClick={() => void runAction("reload", window.dashbear.detectAgents, "已更新客户端和 MCP 探测结果")}>重新检测</button>
            </SettingRow>
            <SettingRow label="MCP 端点" description={<code style={{ userSelect: "text" }}>{endpoint ?? "暂无地址"}</code>}>
              <button type="button" className="db-btn" disabled={!endpoint} title="复制 MCP 端点"
                onClick={async () => {
                  if (!endpoint) return;
                  try { await navigator.clipboard.writeText(endpoint); onToast("已复制 MCP 端点"); }
                  catch { onToast("未能复制，请手动选择地址", true); }
                }}>复制地址</button>
            </SettingRow>
            <SettingRow label="内核配置" description={state?.configPath}>
              <button type="button" className="db-btn" onClick={() => void window.dashbear.openConfig()}>打开配置目录</button>
            </SettingRow>
          </SettingGroup>
          <SettingGroup title="实时运行日志">
            <pre className="db-code-block" style={{ maxHeight: 380 }}>
              {logs.length === 0
                ? "暂无日志输出。"
                : logs.map(item => (typeof item === "string" ? item : `[${item.at}] ${item.text}`)).join("\n")}
            </pre>
          </SettingGroup>
        </div>
      )}

      {/* ===== 2. MCP 连接 ===== */}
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
          <div className="db-page-header"><h1>{globalViewTitles.plugins}</h1></div>
          <SettingGroup>
            <SettingRow label="嵌入插件" description="启用或停用插件会重启内核，独立服务不受影响。">
              <button type="button" className="db-btn" data-testid="restart-kernel-plugins"
                disabled={transitioning}
                onClick={() => void runAction("restart", window.dashbear.restartKernel, "内核已重启，嵌入插件将按需重新加载")}>
                {busyAction === "restart" ? "正在重启…" : "重启内核和插件"}
              </button>
            </SettingRow>
            {plugins.map(p => (
              <SettingRow key={p.manifest.id} data-plugin-card={p.manifest.id}
                label={p.manifest.displayName}
                description={<>
                  v{p.manifest.version} · {!p.enabled ? "未启用" : !running ? "随内核暂停" : p.loadError ? "加载失败" : "随内核运行"}
                  {p.runtime.some(chk => !chk.available) && " · 缺少运行依赖"}
                  {p.loadError && <div role="alert" className="db-app-update-error">{p.loadError}</div>}
                </>}
                help={<>
                  {p.manifest.layer1.coverage}
                  <div>资产目录　<code>&lt;课题工作区&gt;/{p.manifest.workspaceDir}/</code></div>
                  <div>经验工具　<code>{p.manifest.layer1.bootstrapTool}</code></div>
                  <div>MCP 工具　{p.manifest.layer1.tools.length} 个</div>
                  {p.runtime.map(chk => <div key={chk.id}>{chk.label}（{chk.available ? "可用" : "不可用"}）　{chk.detail}</div>)}
                  <div>{p.manifest.standalone
                    ? <>独立启动　<code>{p.manifest.standalone.commandHint ?? p.manifest.standaloneCommand}</code>（端口 {p.manifest.standalone.defaultPort}）</>
                    : "暂不支持独立运行"}</div>
                </>}>
                {p.manifest.standalone && (<>
                  <button
                    type="button"
                    className="db-btn"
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
                    {busyAction === `standalone:${p.manifest.id}` ? "启动中…" : "独立窗口打开"}
                  </button>
                  <button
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
                  </button>
                </>)}
                <LinkSwitch label={p.manifest.displayName} enabled={p.enabled} busy={!!busyAction}
                  pluginId={p.manifest.id} change={next => void handleTogglePlugin(p.manifest.id, next)} />
              </SettingRow>
            ))}
          </SettingGroup>
          <OptionalPluginCard key={JSON.stringify([pluginPaths, state?.config?.plugins?.enabled])} />
          <details className="db-plugin-paths">
            <summary>开发者本地挂载 · {pluginPaths.length} 个路径</summary>

            <SettingGroup data-testid="settings-plugin-paths">
              <SettingRow label="插件发现路径" description="仅选择可信目录。安装会自动执行所选目录或其一级子目录中的插件脚本。"
                help="移除路径只取消挂载，保留本机命令和独立启动入口。">
                <button type="button" className="db-btn" data-testid="btn-add-plugin-path"
                  disabled={!!busyAction} onClick={() => void handleAddPluginPath()}>
                  {busyAction === "install" ? "正在安装…" : "安装并添加插件"}
                </button>
              </SettingRow>
              {busyAction === "install" && <p role="status">正在等待选择或安装依赖、界面和命令行，请勿关闭管理台。</p>}
              {installError && <pre role="alert" className="db-code-block">{installError}</pre>}
              {!pluginPaths.length && <p>尚未配置插件路径。</p>}
              {pluginPaths.map(item => (
                <SettingRow key={item} label={item}>
                  <button type="button" className="db-btn db-btn-ghost" aria-label={`移除 ${item}`} disabled={!!busyAction} onClick={() => void handleRemovePluginPath(item)}>移除</button>
                </SettingRow>
              ))}
            </SettingGroup>
          </details>
        </div>
      )}

      {/* ===== 5. 诊断与日志 ===== */}
      {section === "diagnostics" && (
        <div data-testid="settings-diagnostics">
          <div className="db-page-header"><h1>{globalViewTitles.diagnostics}</h1></div>
          <SettingRow label="记录类型" description="查看后台异常、应用调用或 MCP 通信记录。">
            <div className="db-seg">
              <button type="button" className={historyKind === "background" ? "is-active" : ""} aria-pressed={historyKind === "background"} onClick={() => setHistoryKind("background")}>后台异常</button>
              <button type="button" className={historyKind === "application" ? "is-active" : ""} aria-pressed={historyKind === "application"} onClick={() => setHistoryKind("application")}>应用轨迹</button>
              <button type="button" className={historyKind === "wire" ? "is-active" : ""} aria-pressed={historyKind === "wire"} onClick={() => setHistoryKind("wire")}>Wire 往返</button>
            </div>
          </SettingRow>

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
          <div className="db-page-header"><h1>{globalViewTitles.appearance}</h1></div>
          <AppUpdateCard />
          <SettingGroup title="主题外观" data-setting-anchor="theme">
            <SettingRow label="色彩模式" description="选择固定外观，或随系统切换。">
              <div className="db-seg">
                {[
                  ["light", "浅色"],
                  ["dark", "深色"],
                  ["system", "跟随系统"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={theme === id ? "is-active" : ""}
                    aria-pressed={theme === id}
                    data-theme-btn={id}
                    onClick={() => onThemeChange(id as ThemeMode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow label="强调点缀色" description="用于按钮和选中状态，默认为石墨灰。">
              <div className="db-seg">
                {[
                  ["graphite", "石墨灰"],
                  ["indigo", "靛蓝"],
                  ["emerald", "翡翠绿"],
                ].map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={accent === id ? "is-active" : ""}
                    aria-pressed={accent === id}
                    data-accent-btn={id}
                    onClick={() => onAccentChange(id as AccentMode)}
                  >
                    <span aria-hidden="true" className="db-accent-swatch" data-accent={id} />
                    {label}
                  </button>
                ))}
              </div>
            </SettingRow>
          </SettingGroup>
          <RunSettingsCard onToast={onToast} onEdit={onEdit} />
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
  return <SettingGroup className="db-background-history" title="后台异常历史" actions={
      <button type="button" className="db-btn" disabled={!items && !error} onClick={() => {
        setError("");
        setItems(undefined);
        setRevision(revision + 1);
      }}>刷新</button>
  }>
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
  </SettingGroup>;
}
