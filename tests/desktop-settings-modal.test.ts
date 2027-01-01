import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { searchSettings, settingsPage, SettingsModal } from "../desktop/renderer-src/views/SettingsModal.js";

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
    expect(openHtml).not.toContain('data-nav-global="background"');
    expect(openHtml).not.toContain('data-nav-global="memory"');
    for (const section of ["background", "memory"] as const) {
      const html = renderToStaticMarkup(React.createElement(SettingsModal, { ...baseProps, open: true, section }));
      expect(html).toMatch(/is-active" data-nav-global="policy" aria-current="page"/);
    }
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

it.each([
  ["后台Agent", "policy", "background"], ["下一句建议", "policy", "memory"],
  ["记忆", "policy", "memory"], ["预测", "policy", "memory"], ["自动整理", "policy", "memory"],
  ["回车", "policy", "policy-send"], ["角色偏好", "policy", "policy-roles"],
  ["词库", "speech", "speech-terms"], ["临时文件", "appearance", "cleanup"],
  ["点缀色", "appearance", "theme"], ["更新", "appearance", "update"],
])("搜索 %s 定位到所属页面与设置项", (query, page, anchor) => {
  const items = searchSettings(query, []).flatMap(group => group.items);
  expect(items[0]).toMatchObject({ id: page, match: { anchor } });
});

it("导航只保留实际页面，旧入口复用调度与偏好，清空搜索恢复原分类", () => {
  const pages = searchSettings("", []).flatMap(group => group.items.map(item => item.id));
  expect(pages).toEqual(["appearance", "speech", "agents", "policy", "mcp", "plugins", "tools", "kernel", "diagnostics"]);
  expect(settingsPage("background")).toBe("policy");
  expect(settingsPage("memory")).toBe("policy");
  expect(searchSettings("不存在的选项", [])).toEqual([]);
  expect(searchSettings("   ", [])).toEqual(searchSettings("", []));
  expect(searchSettings("AI 与调度", [])[0]?.items.map(item => item.id)).toEqual(["agents", "policy", "mcp"]);
});
