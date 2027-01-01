import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsView } from "../desktop/renderer-src/views/SettingsView.js";
import type { PluginDescriptor } from "../desktop/renderer-src/types.js";

function render(section: "appearance" | "plugins" | "kernel" | "diagnostics", plugins: PluginDescriptor[] = []) {
  const noop = () => {};
  return renderToStaticMarkup(React.createElement(SettingsView, {
    section, plugins, theme: "system", accent: "indigo",
    state: { kernel: { state: "running", pid: 123, logs: ["测试日志"] }, agentStatus: { agents: [] }, configPath: "config.json" },
    onThemeChange: noop, onAccentChange: noop, onPluginsUpdated: noop, onStateUpdated: noop, onToast: noop,
  }));
}

describe("通用与系统设置", () => {
  it("通用页保留三个搜索位置、主题选中态和更新检查入口", () => {
    const html = render("appearance");
    for (const key of ["update", "theme", "cleanup"]) {
      expect(html.split(`data-setting-anchor="${key}"`)).toHaveLength(2);
    }
    expect(html.match(/<button[^>]*>([^<]*)/)?.[1]).toBe("检查更新");
    expect(html).toMatch(/aria-pressed="true"[^>]*data-theme-btn="system"/);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-accent-btn="indigo"/);
    expect(html).toContain('data-testid="run-settings"');
  });

  it("插件行保留开关、独立启动、加载错误和本地安装警告", () => {
    const html = render("plugins", [{
      enabled: true, runtime: [], loadError: "测试加载失败",
      manifest: {
        id: "fixture", displayName: "示例", standaloneName: "示例", version: "0.1.1", description: "",
        workspaceDir: "demo", uiIcon: "", standaloneCommand: "demo",
        layer1: { title: "示例", coverage: "说明", assetLocation: "demo", bootstrapTool: "demo_init", tools: [] },
        standalone: { label: "打开", cliEntry: "cli.js", defaultPort: 1234, healthPath: "/health" },
      },
    }]);
    expect(html).toContain('data-plugin-toggle="fixture"');
    expect(html).toContain('data-testid="open-standalone-fixture"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("测试加载失败");
    expect(html).toContain("仅选择可信目录");
    expect(html).toContain("自动执行");
  });

  it("运行状态保留启停互斥和日志，诊断页保留三种记录", () => {
    const kernel = render("kernel");
    expect(kernel).toMatch(/data-testid="btn-start-kernel"[^>]*disabled/);
    expect(kernel).not.toMatch(/data-testid="btn-stop-kernel"[^>]*disabled/);
    expect(kernel).toContain("测试日志");
    const diagnostics = render("diagnostics");
    for (const title of ["后台异常", "应用轨迹", "Wire 往返"]) expect(diagnostics).toContain(title);
  });
});
