import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsModal } from "../desktop/renderer-src/views/SettingsModal.js";

describe("分门别类设置弹窗（SettingsModal）", () => {
  it("关闭时不渲染 DOM；打开时渲染四大分组导航、搜索框、内核状态与对应右侧内容", () => {
    const baseProps = {
      section: "kernel" as const,
      state: {
        kernel: {
          state: "running" as const,
          pid: 12345,
          endpoint: "http://127.0.0.1:43120/mcp",
          logs: [],
        },
        agentStatus: { agents: [] },
        configPath: "C:/tmp/config.json",
      },
      plugins: [],
      theme: "light" as const,
      accent: "graphite" as const,
      onThemeChange: () => {},
      onAccentChange: () => {},
      onSelectSection: () => {},
      onOpenFeedback: () => {},
      onClose: () => {},
      onPluginsUpdated: () => {},
      onStateUpdated: () => {},
      onToast: () => {},
    };

    const closedHtml = renderToStaticMarkup(React.createElement(SettingsModal, { ...baseProps, open: false }));
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(React.createElement(SettingsModal, { ...baseProps, open: true }));
    expect(openHtml).toContain('data-testid="settings-modal"');
    expect(openHtml).toContain('data-testid="settings-modal-search"');
    expect(openHtml).toContain("偏好设置");
    expect(openHtml).toContain("AI 与调度");
    expect(openHtml).toContain("插件与能力");
    expect(openHtml).toContain("系统与内核");
    expect(openHtml).toContain("外观与通用");
    expect(openHtml).toContain("Agent 管理");
    expect(openHtml).toContain("调度与偏好");
    expect(openHtml).toContain('aria-label="设置"');
    expect(openHtml).toContain('data-nav-global="background"');
    expect(openHtml).toContain("后台 Agent");
    expect(openHtml).toContain('data-nav-global="memory"');
    expect(openHtml).toContain("体验增强");
    expect(openHtml).not.toContain("课题记忆");
    expect(openHtml).toContain('data-nav-global="speech"');
    expect(openHtml).toContain("语音输入");
    const diagnostics = renderToStaticMarkup(React.createElement(SettingsModal, { ...baseProps, open: true, section: "diagnostics" }));
    expect(diagnostics).toContain("后台异常");
    expect(openHtml).toContain('data-nav-global="agents"');
    expect(openHtml).toContain('data-nav-global="policy"');
    expect(openHtml).not.toContain("AI 工具与调度");
    expect(openHtml).toContain("MCP 连接");
    expect(openHtml).not.toContain("AI 指导中心");
    expect(openHtml).toContain("插件管理");
    expect(openHtml).toContain("命令与接口");
    expect(openHtml).toContain("内核服务");
    expect(openHtml).toContain("诊断与日志");
    expect(openHtml).toContain("内核运行中");
    expect(openHtml).toContain('data-testid="settings-kernel"');
  });
});
