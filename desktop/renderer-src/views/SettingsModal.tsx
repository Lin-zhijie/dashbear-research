import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIcon,
  BlocksIcon,
  BookOpenIcon,
  CloseIcon,
  CpuIcon,
  ExternalLinkIcon,
  PlugIcon,
  SearchIcon,
  SettingsIcon,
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

export type SettingsSectionId = Exclude<GlobalViewId, "guidance">;

interface NavItem {
  id: GlobalViewId;
  label: string;
  keywords: string;
  icon: React.ComponentType<{ size?: number }>;
  external?: boolean;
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
        keywords: "主题 浅色 深色 强调色 更新 自动归档 run appearance general",
        icon: SettingsIcon,
      },
    ],
  },
  {
    id: "ai",
    label: "AI 与调度",
    items: [
      {
        id: "agents",
        label: "AI 工具与调度",
        keywords: "codex claude antigravity agy 模型 供应商 路由 调度 派工 soul 助手指令 agents",
        icon: WrenchIcon,
      },
      {
        id: "mcp",
        label: "AI 客户端接入",
        keywords: "mcp 客户端 接入 连接 探测 codex claude code",
        icon: PlugIcon,
      },
      {
        id: "guidance",
        label: "AI 指导中心",
        keywords: "指导 角色 经验 手册 预览 guidance soul prompt",
        icon: BookOpenIcon,
        external: true,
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
        keywords: "插件 文献台 新闻台 绘图台 写作台 启停 安装 路径 plugins",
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
        keywords: "内核 启动 停止 重启 端口 pid 日志 kernel",
        icon: CpuIcon,
      },
      {
        id: "diagnostics",
        label: "诊断与日志",
        keywords: "诊断 日志 轨迹 wire 监控 diagnostics",
        icon: ActivityIcon,
      },
    ],
  },
];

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
  onOpenGuidance: () => void;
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
  onOpenGuidance,
  onOpenFeedback,
  onClose,
  onPluginsUpdated,
  onStateUpdated,
  onToast,
}) => {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SETTINGS_NAV_GROUPS;
    return SETTINGS_NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.keywords.toLowerCase().includes(q) ||
          group.label.toLowerCase().includes(q),
      ),
    })).filter((group) => group.items.length > 0);
  }, [query]);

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
      className="db-settings-backdrop"
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="设置与管理"
      onClick={onClose}
    >
      <div className="db-settings-dialog" onClick={(e) => e.stopPropagation()}>
        <aside className="db-settings-nav" aria-label="设置分类导航">
          <div className="db-settings-search-wrap">
            <SearchIcon size={13} />
            <input
              ref={searchRef}
              type="search"
              className="db-settings-search"
              data-testid="settings-modal-search"
              placeholder="搜索设置…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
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
                    const active = !item.external && section === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`db-settings-nav-item ${active ? "is-active" : ""}`}
                        data-nav-global={item.id}
                        aria-current={active ? "page" : undefined}
                        onClick={() => {
                          if (item.id === "guidance") {
                            onOpenGuidance();
                          } else {
                            onSelectSection(item.id);
                          }
                        }}
                      >
                        <span className="db-settings-nav-icon">
                          <Icon size={15} />
                        </span>
                        <span className="db-settings-nav-text">{item.label}</span>
                        {item.id === "kernel" && (
                          <span aria-hidden="true" className={`db-dot is-${kernelState}`} />
                        )}
                        {item.external && (
                          <span className="db-settings-nav-ext" aria-hidden="true">
                            <ExternalLinkIcon size={12} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="db-settings-nav-foot">
            <button
              type="button"
              className="db-settings-nav-item"
              data-testid="settings-feedback-open"
              onClick={() => {
                onClose();
                onOpenFeedback();
              }}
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
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>

          <div className="db-settings-modal-body">
            {section === "agents" ? (
              <React.Suspense
                fallback={
                  <div className="db-page-scroll">正在打开 {globalViewTitles.agents}…</div>
                }
              >
                <AgentManager key={agentTarget} agent={agentTarget} />
              </React.Suspense>
            ) : (
              <SettingsView
                onOpenGuidance={onOpenGuidance}
                state={state}
                plugins={plugins}
                section={section}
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
