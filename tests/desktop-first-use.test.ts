
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { GettingStarted, hasResearchTopics, rememberDismissal, showOnFirstVisit } from "../desktop/renderer-src/views/GettingStarted.js";
import { AgentSelect } from "../desktop/renderer-src/views/ModelPicker.js";
import type { ChatProvider } from "../desktop/renderer-src/chat-types.js";

const local = vi.hoisted(() => ({ ids: [] as ChatProvider[] }));
vi.mock("../desktop/renderer-src/views/localAgents.js", () => ({
  useLocalAgents: () => ({
    ids: local.ids, pending: false, agents: local.ids.map(provider => ({ provider, available: true })),
  }),
}));
afterEach(() => { vi.unstubAllGlobals(); local.ids = []; });

function render() {
  return renderToStaticMarkup(React.createElement(GettingStarted, {
    hasTopics: false, state: null, settingsOpen: false, openSettings() {}, manual() {}, withAi() {}, dismiss() {},
  }));
}

it("首次使用包含随包示例，关闭后无需重复处理", () => {
  const data = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k), setItem: (k: string, v: string) => data.set(k, v) });
  expect(showOnFirstVisit(hasResearchTopics([]))).toBe(true);
  expect(showOnFirstVisit(hasResearchTopics([{ workspaceRoot: "C:\\Data\\examples\\seed-is-all-you-need" }]))).toBe(true);
  expect(showOnFirstVisit(hasResearchTopics([{ workspaceRoot: "/home/user/project" }]))).toBe(false);
  rememberDismissal();
  expect(showOnFirstVisit(false)).toBe(false);
});

it("未发现 CLI 时可以跳过、重扫或手动建题，无安装和 AI 建题按钮", () => {
  const html = render();
  expect(html).toContain("no-local-agents");
  expect(html).toContain("选择已有文件夹");
  expect(html).toContain("跳过引导");
  expect(html).toContain("重新检测");
  expect(html).toContain("MCP 连接");
  expect(html).toContain("设置后台 Agent");
  expect(html).not.toMatch(/>安装|>AI 建课题|Codex|Claude Code/);
});

it("只展示已检测到的 Agent，旧角色绑定不会生成额外选项", () => {
  local.ids = ["opencode"];
  const html = render();
  expect(html).toContain('data-tool="opencode"');
  expect(html).toContain("AI 建课题");
  expect(html).not.toMatch(/Codex|Claude Code/);
  const picker = renderToStaticMarkup(React.createElement(AgentSelect, {
    options: local.ids, provider: "codex", ariaLabel: "已安装", allowEmpty: true, onChange() {},
  }));
  expect(picker).toContain("OpenCode");
  expect(picker).not.toMatch(/codex|不可用/i);
});
