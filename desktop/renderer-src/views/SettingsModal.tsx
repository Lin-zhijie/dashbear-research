import { matchesPluginName } from "../plugin-labels.js";
import { isImeKey } from "../ime.js";
import { useDialogFocus } from "../useDialogFocus.js";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIcon,
  BotIcon,
  MicrophoneIcon,
  BlocksIcon,
  CloseIcon,
  CpuIcon,
  PlugIcon,
  SearchIcon,
  SettingsIcon,
  SlidersIcon,
  TerminalIcon,
  WrenchIcon,
} from "../icons.js";
import type { ToolsSubRoute } from "../navigation-history.js";
import type {
  AccentMode,
  GlobalViewId,
  ManagerState,
  PluginDescriptor,
  ThemeMode,
} from "../types.js";
import { globalViewTitles } from "../types.js";
import { SettingsView } from "./SettingsView.js";
import "./settings-modal.css";

const AgentManager = React.lazy(() =>
  import("./LocalTools.js").then((m) => ({ default: m.AgentManager })),
);

const PolicyManager = React.lazy(() =>
  import("./LocalTools.js").then((m) => ({ default: m.PolicyManager })),
);

const BackgroundSettings = React.lazy(() => import("./BackgroundSettings.js"));
const SpeechSettings = React.lazy(() => import("./SpeechSettings.js"));

export type SettingsSectionId = Exclude<GlobalViewId, "guidance"> | "background" | "memory" | "speech";

type Page = Exclude<SettingsSectionId, "background" | "memory">;
export function settingsPage(id: SettingsSectionId): Page {
  return id === "background" || id === "memory" ? "policy" : id;
}

interface NavItem {
  id: Page;
  match?: { anchor: string; label: string };
  label: string;
  keywords: string;
  icon: React.ComponentType<{ size?: number }>;
}

interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

const SETTINGS_NAV_GROUPS: NavGroup[] = [
  {
    id: "preferences",
    label: "偏好设置",
    items: [
      {
        id: "appearance",
        label: "外观与通用",
        keywords: "主题 浅色 深色 强调色 更新 自动清理 临时文件 run appearance general",
        icon: SettingsIcon,
      },
      {
        id: "speech",
        label: "语音输入",
        keywords: "听写 录音 麦克风 标点 转写 整理 词库 speech voice",
        icon: MicrophoneIcon,
      },
    ],
  },
  {
    id: "ai",
    label: "AI 与调度",
    items: [
      {
        id: "agents",
        label: "Agent 管理",
        keywords: "codex claude antigravity agy cli 本机 发现 内部 agents opencode dsh minimax mcode 登录 授权",
        icon: WrenchIcon,
      },
      {
        id: "policy",
        label: "调度与偏好",
        keywords: "模型 路由 调度 派工 偏好 策略 排队 引导 policy",
        icon: SlidersIcon,
      },
      {
        id: "mcp",
        label: "MCP 连接",
        keywords: "mcp 外部 平台 客户端 接入 连接 探测 codex claude code",
        icon: PlugIcon,
      },
    ],
  },
  {
    id: "extensions",
    label: "插件与能力",
    items: [
      {
        id: "plugins",
        label: "插件管理",
        keywords: "插件 启停 安装 路径 发现目录 独立运行 依赖 plugins",
        icon: BlocksIcon,
      },
      {
        id: "tools",
        label: "命令与接口",
        keywords: "cli mcp 工具 命令 schema 接口 tools",
        icon: TerminalIcon,
      },
    ],
  },
  {
    id: "system",
    label: "系统与内核",
    items: [
      {
        id: "kernel",
        label: "内核服务",
        keywords: "内核 启动 停止 重启 端口 pid 日志 端点 配置目录 kernel",
        icon: CpuIcon,
      },
      {
        id: "diagnostics",
        label: "诊断与日志",
        keywords: "诊断 日志 轨迹 后台 异常 历史 wire 监控 记录类型 工具异常 diagnostics",
        icon: ActivityIcon,
      },
    ],
  },
];

// 搜索定位到原页的设置项。旧的独立页 ID 只作入口使用，不再占用导航栏。
const searchRows: Partial<Record<Page, [anchor: string, label: string, terms: string][]>> = {
  appearance: [
    ["update", "软件更新", "版本 下载 检查更新"],
    ["theme", "主题外观", "颜色 深色 浅色 色彩模式 跟随系统 点缀色 强调色"],
    ["cleanup", "任务清理", "自动清理 临时文件 清理记录 回收站 run"],
  ],
  speech: [
    ["speech-package", "本地语音包", "安装 离线 导入 卸载 识别"],
    ["speech-enabled", "启用语音输入", "录音 麦克风"],
    ["speech-cleanup", "AI 听写整理", "转写 标点"],
    ["speech-terms", "科研词库", "术语 自定义词"],
  ],
  policy: [
    ["background", "后台 Agent", "通用后台 后台模型 工具异常 修复 额度 background"],
    ["memory", "体验增强", "预测 下一句建议 课题记忆 自动整理 提炼 memory experience"],
    ["policy-send", "生成中按 Enter", "排队 引导 消息发送 回车"],
    ["policy-autostart", "自动启动子会话", "派工确认"],
    ["policy-wakeup", "完工后唤醒主 Bot", "回报"],
    ["policy-approval", "派工 Bot 代审权限", "审查"],
    ["policy-permission", "子会话默认权限", "完全访问 继承"],
    ["policy-routing", "自主选择模型", "路由"],
    ["policy-rules", "调用策略", "调用偏好"],
    ["policy-strategy", "全局用人原则", "派工规则 策略模板"],
    ["policy-defaults", "默认模型与推理强度", "模型默认值 档位"],
    ["policy-roles", "角色默认模型", "角色偏好"],
  ],
};
export function searchSettings(query: string, plugins: PluginDescriptor[]): NavGroup[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, "");
  if (!q) return SETTINGS_NAV_GROUPS;
  const matches = (text: string) => text.toLowerCase().replace(/\s+/g, "").includes(q);
  return SETTINGS_NAV_GROUPS.map(group => ({
    ...group,
    items: group.items.flatMap(item => {
      if (matches(item.label) || matches(group.label)) return [item];
      const rows = searchRows[item.id]?.filter(([, label, terms]) => matches(label) || matches(terms));
      if (rows?.length) return rows.map(([anchor, label]) => ({ ...item, match: { anchor, label } }));
      if (matches(item.keywords) ||
          (item.id === "plugins" && plugins.some(p => matchesPluginName(p.manifest, query.trim().toLowerCase()))))
        return [item];
      return [];
    }),
  })).filter(group => group.items.length > 0);
}

interface SettingsModalProps {
  open: boolean;
  section: SettingsSectionId;
  agentTarget?: string;
  state: ManagerState | null;
  plugins: PluginDescriptor[];
  toolsNavRequest?: { seq: number; sub?: ToolsSubRoute } | null;
  onToolsNavChange?: (sub: ToolsSubRoute, mode: "push" | "replace") => void;
  theme: ThemeMode;
  accent: AccentMode;
  onThemeChange: (t: ThemeMode) => void;
  onAccentChange: (a: AccentMode) => void;
  onSelectSection: (section: SettingsSectionId) => void;
  onOpenGuide?: () => void;
  onOpenFeedback: () => void;
  onClose: () => void;
  onPluginsUpdated: (plugins: PluginDescriptor[]) => void;
  onStateUpdated: (state: ManagerState) => void;
  onToast: (message: string, isError?: boolean) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  section,
  agentTarget = "",
  state,
  plugins,
  toolsNavRequest,
  onToolsNavChange,
  theme,
  accent,
  onThemeChange,
  onAccentChange,
  onSelectSection,
  onOpenGuide,
  onOpenFeedback,
  onClose,
  onPluginsUpdated,
  onStateUpdated,
  onToast,
}) => {
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<"clean" | "dirty" | "saving">("clean");
  // 模型调度与后台设置同页，两份草稿各自维护，任一未保存都要提示。
  const [policyEdit, setPolicyEdit] = useState<"clean" | "dirty" | "saving">("clean");
  const [pending, setPending] = useState<() => void>();
  const page = settingsPage(section);
  const body = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<{ page: Page; anchor?: string }>();
  function navigate(next: Page, anchor?: string) {
    if (pending) return;
    const go = () => {
      setQuery("");
      setTarget({ page: next, anchor });
      if (next !== section) onSelectSection(next);
    };
    if (page === next) go();
    else leave(go);
  }
  function leave(action: () => void) {
    if (edit === "saving" || policyEdit === "saving" || pending) return;
    if (edit === "dirty" || policyEdit === "dirty") setPending(() => action);
    else action();
  }
  const dismiss = () => pending ? setPending(undefined) : leave(onClose);
  const dialog = useDialogFocus(open, dismiss);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setTarget(undefined);
      setPending(undefined);
      setEdit("clean");
      setPolicyEdit("clean");
    }
  }, [open]);

  const filteredGroups = useMemo(() => searchSettings(query, plugins), [query, plugins]);
  // 分组和模型数据会分开到达。只观察本次跳转，命中后立即解除，切页时取消旧定位。
  useLayoutEffect(() => {
    const container = body.current;
    if (!open || !container) return;
    const anchor = target?.page === page ? target.anchor : section !== page ? section : undefined;
    if (!anchor) {
      container.querySelector(".db-page-scroll")?.scrollTo(0, 0);
      return;
    }
    let found: HTMLElement | null = null;
    const locate = () => {
      found = container.querySelector<HTMLElement>(`[data-setting-anchor="${anchor}"]`);
      if (!found) return;
      observer.disconnect();
      found.tabIndex = -1;
      found.dataset.located = "";
      found.focus({ preventScroll: true });
      found.scrollIntoView({ block: "center", inline: "nearest" });
    };
    const observer = new MutationObserver(locate);
    const cancel = () => observer.disconnect();
    locate();
    if (!found) {
      observer.observe(container, { childList: true, subtree: true });
      container.addEventListener("pointerdown", cancel, { once: true });
      container.addEventListener("keydown", cancel, { once: true });
    }
    return () => {
      observer.disconnect();
      container.removeEventListener("pointerdown", cancel);
      container.removeEventListener("keydown", cancel);
      if (found) {
        delete found.dataset.located;
        found.removeAttribute("tabindex");
      }
    };
  }, [open, page, section, target]);

  if (!open) return null;

  const kernelState = state?.kernel?.state ?? "stopped";
  const kernelLabel =
    kernelState === "running"
      ? "内核运行中"
      : kernelState === "starting" || kernelState === "building"
        ? "内核启动中"
        : kernelState === "error"
          ? "内核异常"
          : "内核未运行";

  return (
    <div
      ref={dialog}
      className="db-settings-backdrop"
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="设置"
      onClick={dismiss}
    >
      <div className="db-settings-dialog" onClick={(e) => e.stopPropagation()}>
        <aside className="db-settings-nav" aria-label="设置分类导航">
          <div className="db-settings-search-wrap">
            <SearchIcon size={13} />
            <input
              data-initial-focus aria-label="搜索设置"
              type="search"
              className="db-settings-search"
              data-testid="settings-modal-search"
              placeholder="搜索设置…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key !== "Enter" || isImeKey(e) || !query.trim()) return;
                const first = filteredGroups[0]?.items[0];
                if (first) navigate(first.id, first.match?.anchor);
              }}
            />
          </div>

          <div className="db-settings-groups">
            {filteredGroups.length === 0 ? (
              <div className="db-settings-empty">未找到匹配设置</div>
            ) : (
              filteredGroups.map((group) => (
                <div key={group.id} className="db-settings-group">
                  <div className="db-settings-group-label">{group.label}</div>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = page === item.id && !item.match;
                    return (
                      <button
                        key={item.match?.anchor ?? item.id}
                        type="button"
                        className={`db-settings-nav-item ${active ? "is-active" : ""}`}
                        data-nav-global={item.id}
                        aria-current={active ? "page" : undefined}
                        onClick={() => navigate(item.id, item.match?.anchor)}
                      >
                        <span className="db-settings-nav-icon">
                          <Icon size={15} />
                        </span>
                        <span className="db-settings-nav-text">{item.match?.label ?? item.label}
                          {item.match && <small>{item.label}</small>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="db-settings-nav-foot">
            {onOpenGuide && <button type="button" className="db-settings-nav-item" data-testid="settings-guide-open"
              onClick={() => leave(() => { onClose(); onOpenGuide(); })}>
              <span className="db-settings-nav-icon"><BotIcon size={15} /></span>
              <span className="db-settings-nav-text">使用引导</span>
            </button>}
            <button
              type="button"
              className="db-settings-nav-item"
              data-testid="settings-feedback-open"
              onClick={() => leave(() => { onClose(); onOpenFeedback(); })}
            >
              <span className="db-settings-nav-icon">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6 4v-4a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z" />
                  <path d="M8 9h8m-8 4h5" />
                </svg>
              </span>
              <span className="db-settings-nav-text">问题反馈</span>
            </button>
            <div className="db-settings-status-line">
              <span className={`db-dot is-${kernelState}`} aria-hidden="true" />
              <span>{kernelLabel}</span>
            </div>
          </div>
        </aside>

        <section className="db-settings-content">
          <button
            type="button"
            className="db-icon-btn db-settings-close"
            data-testid="settings-modal-close"
            aria-label="关闭设置"
            title="关闭 (Esc)"
            onClick={dismiss}
          >
            <CloseIcon size={15} />
          </button>

          {pending && <div className="db-settings-discard" role="alert">
            <span>有尚未保存的更改。要放弃这些更改吗？</span>
            <button className="db-btn" autoFocus onClick={() => setPending(undefined)}>继续编辑</button>
            <button className="db-btn db-btn-danger" onClick={() => {
              setPending(undefined);
              setEdit("clean");
              setPolicyEdit("clean");
              pending();
            }}>放弃更改</button>
          </div>}
          <div ref={body} className="db-settings-modal-body" inert={!!pending}>
            {page === "speech" ? (
              <React.Suspense fallback={<div className="db-page-scroll">正在打开语音设置…</div>}>
                <SpeechSettings onEdit={setEdit} />
              </React.Suspense>
            ) : page === "agents" ? (
              <React.Suspense
                fallback={
                  <div className="db-page-scroll">正在打开 {globalViewTitles.agents}…</div>
                }
              >
                <AgentManager key={agentTarget} agent={agentTarget} />
              </React.Suspense>
            ) : page === "policy" ? (
              <React.Suspense
                fallback={
                  <div className="db-page-scroll">正在打开 {globalViewTitles.policy}…</div>
                }
              >
                <PolicyManager onEdit={setPolicyEdit}>
                  <BackgroundSettings onEdit={setEdit} onNavigate={navigate} />
                </PolicyManager>
              </React.Suspense>
            ) : (
              <SettingsView
                state={state}
                plugins={plugins}
                section={page}
                onEdit={setEdit}
                toolsNavRequest={toolsNavRequest}
                onToolsNavChange={onToolsNavChange}
                theme={theme}
                accent={accent}
                onThemeChange={onThemeChange}
                onAccentChange={onAccentChange}
                onPluginsUpdated={onPluginsUpdated}
                onStateUpdated={onStateUpdated}
                onToast={onToast}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
