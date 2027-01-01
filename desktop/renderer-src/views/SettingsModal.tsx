import { matchesPluginName } from "../plugin-labels.js";
import { useDialogFocus } from "../useDialogFocus.js";
import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIcon,
  BotIcon,
  HistoryIcon,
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
  TopicRecord,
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

interface NavItem {
  id: SettingsSectionId;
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
        keywords: "听写 录音 麦克风 标点 转写 整理 词库 后台 Agent speech voice",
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
        id: "background",
        label: "后台 Agent",
        keywords: "通用 默认 模型 强度 记忆 工具 异常 修复 额度 background",
        icon: BotIcon,
      },
      {
        id: "memory",
        label: "课题记忆",
        keywords: "收藏 提炼 整理 提示词 记忆 模型 cli memory",
        icon: HistoryIcon,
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
        keywords: "插件 启停 安装 路径 plugins",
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
        keywords: "诊断 日志 轨迹 后台 异常 历史 wire 监控 diagnostics",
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
  topics?: Pick<TopicRecord, "id" | "title">[];
  initialTopicId?: string;
  focusPrompts?: boolean;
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
  topics = [],
  initialTopicId = "",
  focusPrompts,
  onOpenGuide,
  onOpenFeedback,
  onClose,
  onPluginsUpdated,
  onStateUpdated,
  onToast,
}) => {
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<"clean" | "dirty" | "saving">("clean");
  const [pending, setPending] = useState<() => void>();
  const [topic, setTopic] = useState<string>();
  const topicId = topic ?? initialTopicId;
  useEffect(() => {
    if (open && topic === undefined) setTopic(initialTopicId);
  }, [open, topic, initialTopicId]);
  function leave(action: () => void) {
    if (edit === "saving" || pending) return;
    if (edit === "dirty") setPending(() => action);
    else action();
  }
  const dismiss = () => pending ? setPending(undefined) : leave(onClose);
  const dialog = useDialogFocus(open, dismiss);
  useEffect(() => {
    if (!open) {
      setQuery("");
      setTopic(undefined);
      setPending(undefined);
      setEdit("clean");
    }
  }, [open]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return SETTINGS_NAV_GROUPS;
    return SETTINGS_NAV_GROUPS.map((group) => ({
      ...group,
      items: group.items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          item.keywords.toLowerCase().includes(q) ||
          (item.id === "plugins" && plugins.some(p => matchesPluginName(p.manifest, q))) ||
          group.label.toLowerCase().includes(q),
      ),
    })).filter((group) => group.items.length > 0);
  }, [query, plugins]);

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
                    const active = section === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`db-settings-nav-item ${active ? "is-active" : ""}`}
                        data-nav-global={item.id}
                        aria-current={active ? "page" : undefined}
                        onClick={() => !active && leave(() => onSelectSection(item.id))}
                      >
                        <span className="db-settings-nav-icon">
                          <Icon size={15} />
                        </span>
                        <span className="db-settings-nav-text">{item.label}</span>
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
              pending();
            }}>放弃更改</button>
          </div>}
          <div className="db-settings-modal-body" inert={!!pending}>
            {section === "speech" ? (
              <React.Suspense fallback={<div className="db-page-scroll">正在打开语音设置…</div>}>
                <SpeechSettings onEdit={setEdit} />
              </React.Suspense>
            ) : section === "background" || section === "memory" ? (
              <React.Suspense fallback={<div className="db-page-scroll">正在打开设置…</div>}>
                <BackgroundSettings key={section} section={section} topics={topics} topicId={topicId}
                  selectTopic={id => leave(() => setTopic(id))} onEdit={setEdit}
                  focusPrompts={focusPrompts && topicId === initialTopicId} />
              </React.Suspense>
            ) : section === "agents" ? (
              <React.Suspense
                fallback={
                  <div className="db-page-scroll">正在打开 {globalViewTitles.agents}…</div>
                }
              >
                <AgentManager key={agentTarget} agent={agentTarget} />
              </React.Suspense>
            ) : section === "policy" ? (
              <React.Suspense
                fallback={
                  <div className="db-page-scroll">正在打开 {globalViewTitles.policy}…</div>
                }
              >
                <PolicyManager />
              </React.Suspense>
            ) : (
              <SettingsView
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
