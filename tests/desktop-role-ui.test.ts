import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatRole, ChatSession } from "../desktop/renderer-src/chat-types.js";
import { RoleList } from "../desktop/renderer-src/views/RoleUI.js";
import { RunPicker } from "../desktop/renderer-src/views/sessions/RunPicker.js";
import {
  chooseRuns,
  confirmedFiles,
  sessionRuns,
  workspaceLabel,
} from "../desktop/renderer-src/views/sessions/RoleActions.js";
import { RoleRoot } from "../desktop/renderer-src/views/guidance/RoleRoot.js";
import { Handbook, RoleText, SoulEditor } from "../desktop/renderer-src/views/guidance/RoleDocuments.js";
import { InstructionList, RoleSystem } from "../desktop/renderer-src/views/guidance/RoleSystem.js";
import { PluginArchitectureOverview } from "../desktop/renderer-src/views/guidance/PluginArchitectureOverview.js";

const custom: ChatRole = {
  id: "fourth",
  name: "第四位专家",
  source: "独立插件",
  version: "local-2",
  description: "模拟已安装的插件",
  available: true,
  icon: "data:image/png;base64,AAAA",
  instructions: "用户覆写",
  defaultInstructions: "出厂模板",
  common: "共同约定",
  workspaceDir: "sample",
  bootstrapTool: "sample_bootstrap",
};
const legacy: ChatRole = { ...custom, id: "legacy", available: false, name: "旧版", reason: "暂不支持" };
delete legacy.icon;
it("新增插件在指导中心与新建会话中共用图标和名称，旧版只允许查阅配置", () => {
  const list = (configuring: boolean) =>
    renderToStaticMarkup(
      React.createElement(RoleList, {
        roles: [custom, legacy],
        selected: custom.id,
        choose: vi.fn(),
        configuring,
      }),
    );
  const roots = list(true),
    choices = list(false);
  for (const html of [roots, choices]) {
    expect(html).toContain("第四位专家");
    expect(html).toContain(custom.icon);
    expect(html).toContain("暂不支持");
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).not.toContain("用户覆写");
  }
  expect(roots).not.toContain("disabled=");
  expect(choices.match(/disabled=/g)).toHaveLength(1);
  expect(choices).toContain("child-role-fourth");
});

const systemRole = { ...custom, residentPage: "plugin:fourth", defaultPageInstructions: "默认接待", pageInstructions: "修改后接待" };
const systemProps = { role: systemRole, saved: vi.fn(), busy: false, lock: vi.fn(), dirty: vi.fn(), done: vi.fn(), leave: () => true };
it("共同偏好仅在所有 Bot 页面编辑，各角色只提供跨课题和当前课题偏好", () => {
  const center = renderToStaticMarkup(React.createElement(RoleList, {
    roles: [custom], selected: "@all", choose: vi.fn(), configuring: true, directory: true, mode: "bots",
  }));
  expect(center).toMatch(/aria-pressed="true"[^>]*>.*所有 Bot.*插件专家.*第四位专家/s);
  const all = renderToStaticMarkup(React.createElement(RoleRoot, { role: custom, shared: true }));
  expect(all).toMatch(/只读.*共同引导.*data-role-page="shared".*共同偏好/s);
  expect(all).not.toMatch(/data-role-page="global"|data-role-page="topic"|<textarea/);
  for (const role of [custom, systemRole, { ...custom, id: "core" }]) {
    const html = renderToStaticMarkup(React.createElement(RoleRoot, { role }));
    expect([...html.matchAll(/data-role-page="(\w+)"/g)].map(m => m[1])).toEqual(["system", "global", "topic"]);
    expect(html).not.toContain("所有 Bot");
    expect(html).toMatch(/助手指令.*角色手册.*我的定制.*所有课题.*当前课题/s);
    expect(html).not.toMatch(/用户覆写|<textarea|已提交/);
    expect(html).toContain("请先选择课题");
  }
});

it("系统指令页按入口确定会话身份，支持常驻与独立执行者切换", () => {
  for (const [resident, sessionId, expected] of [
    [false, "session", "execution"], [true, "session", "resident"],
    [undefined, undefined, "resident"], [undefined, "work", "execution"],
  ] as const) {
    const html = renderToStaticMarkup(React.createElement(RoleSystem, { ...systemProps, topicId: "t", resident, sessionId }));
    expect(html).toContain("会话身份");
    expect(html).toContain('value="' + expected + '" selected');
  }
});

it("手册默认只读展示，禁止编辑态，保留 Markdown 结构且不解析内嵌 HTML", () => {
  const props = { busy: false, dirty: vi.fn(), done: vi.fn(), lock: vi.fn() };
  const html = renderToStaticMarkup(React.createElement(Handbook, { ...props, role: custom, saved: vi.fn() }));
  expect(html).toContain("系统托管（只读）");
  expect(html).not.toMatch(/对照默认|恢复默认|编辑手册|<textarea/);
  expect(html).toContain("用户覆写");
  const rich = renderToStaticMarkup(React.createElement(RoleText, { text: "## 方法\n保留反例\n\n<script>" }));
  expect(rich).toContain("<h2>方法</h2>");
  expect(rich).toContain("&lt;script&gt;");
  const editor = renderToStaticMarkup(React.createElement(SoulEditor, {
    ...props, role: custom, topicId: "t1", scope: "topic", reload: vi.fn(),
    file: { path: "roles/fourth/SOUL.md", exists: true, text: "## 科研纪律\n- **戒除过度乐观**：先证伪再定稿", version: "abc" },
  }));
  expect(editor).toContain("偏好冲突时以这份为准");
  expect(editor).toContain("正常会话增量注入");
  expect(editor).toContain("roles/fourth/SOUL.md");
  expect(editor).toContain("<h2>科研纪律</h2>");
  expect(editor).toContain("<strong>戒除过度乐观</strong>");
  expect(editor).toContain('data-soul-mode="preview"');
  expect(editor).not.toContain("<textarea");
  expect(editor).not.toContain("用户覆写");

  // 空白 SOUL.md 默认直接进入编辑态，方便立即输入
  const emptyEditor = renderToStaticMarkup(React.createElement(SoulEditor, {
    ...props, role: custom, topicId: "t1", scope: "global", reload: vi.fn(),
    file: { path: "roles/fourth/SOUL.md", exists: false, text: "", version: "empty" },
  }));
  expect(emptyEditor).toContain('data-soul-mode="edit"');
  expect(emptyEditor).toContain("<textarea");
});

it("绘图手册完整渲染列表、强调、代码和末段，不激活外链或外部图片", () => {
  const text = [
    "## 用构图表达关系", "", "- **画流程**。沿一个输入走到输出。", "- **画比较**。对齐单位。",
    "", "在 `diagrams/items/<key>/` 保存源图。", "", "![示例](https://example.org/a.png)",
    "[链接](https://example.org/)", "", "~~~sh", "echo '<角色>'", "~~~", "", "最后一行",
  ].join("\n");
  const html = renderToStaticMarkup(React.createElement(RoleText, { text }));
  expect(html).toMatch(/<ul>\s*<li><strong>画流程<\/strong>/);
  expect(html).toContain("<code>diagrams/items/&lt;key&gt;/</code>");
  expect(html).toContain('<pre data-lang="sh"><code>');
  expect(html).toContain("最后一行");
  expect(html).not.toMatch(/<img|<a |\*\*|id="md-h-/);
});

it("系统目录逐项对应运行时来源，所有系统注入段落严格只读展示，禁止编辑", () => {
  const sections = [
    { id: "common", title: "共同引导", text: "共同规则" },
    { id: "manual", title: "角色手册", text: "## 共同引导\n这句属于手册" },
    { id: "page", title: "页面职责", text: "修改后接待" },
    { id: "bootstrap", title: "专业入口", text: "sample_get_guidance" },
    { id: "future", title: "新来源", text: "新内容" },
  ];
  const data = { text: sections.map(x => x.text).join("\n\n"), sections, clientNote: "新连接时发送",
    additions: [{ id: "consult", title: "咨询示例", text: "临时咨询内容" }] };
  const view = (selected: string) => renderToStaticMarkup(React.createElement(InstructionList, {
    ...systemProps, data, selected, select: vi.fn(),
  }));
  for (const { id } of sections) {
    const html = view(id);
    expect([...html.matchAll(/data-source="([^"]+)"/g)].map(m => m[1])).toEqual(sections.map(s => s.id));
    expect(html.match(/data-part=/g)).toHaveLength(1);
    expect(html).toContain('data-part="' + id + '"');
    expect(html).toContain("系统托管 · 只读");
    expect(html).not.toMatch(/完整原文|临时咨询内容|全局灵魂|课题灵魂|编辑手册|编辑页面职责|恢复默认|<textarea/);
  }
  expect(view("manual")).toMatch(/随附系统文档.*这句属于手册/s);
  expect(view("page")).toMatch(/随附系统文档.*修改后接待/s);
  expect(view("bootstrap")).toMatch(/专业入口.*sample_get_guidance.*--help/);
  expect(view("future")).toContain("新内容");
  expect(view("missing")).toMatch(/共同规则.*新连接时发送/);
  expect(view("additions")).toContain("临时咨询内容");
});

it("插件画布只显示本插件四层指导，历史文献示例和重复角色按钮不再出现", () => {
  const html = renderToStaticMarkup(
    React.createElement(PluginArchitectureOverview, {
      snapshot: {
        pluginId: "literature",
        pluginTitle: custom.name,
        bootstrapTool: "example",
        philosophy: "指导",
        entries: [],
        instructions: ["本领域规则"],
        categories: [],
      },
      onJumpToPluginTab: vi.fn(),
    }),
  );
  expect(html).toContain("本领域规则");
  expect(html).toContain("example");
  expect(html).not.toMatch(/graph-root-|db-v-root-card|briefings|library prepare/);
});

it("派工按原任务引用重点材料，切换当前任务不改变来源，移除关联即丢弃选择", () => {
  const input = { runId: "r1", inputs: ["a/one.txt", "b/two.csv"] };
  expect(confirmedFiles(input, ["r1"], [])).toEqual({});
  expect(confirmedFiles(input, ["r2"], input.inputs)).toEqual({});
  expect(confirmedFiles(input, [], input.inputs)).toEqual({});
  expect(confirmedFiles(input, ["r2", "r1"], ["b/two.csv", "other.txt"])).toEqual({
    inputRunId: "r1",
    inputs: ["b/two.csv"],
  });
});

const active = { id: "run_a", title: "清洗数据", status: "active", directoryPath: "runs/a" };
const other = { id: "run_b", title: "核对报告", status: "active", directoryPath: "runs/b" };
const archived = { id: "run_c", title: "旧实验", directoryPath: "runs/archive/old" };
const unavailable = { id: "run_d", title: "已迁移", unavailable: true };
const linkedRuns = [archived, active, unavailable, other];
const workspace = {
  linkedRuns,
  runIds: linkedRuns.map((r) => r.id),
  currentRunId: other.id,
  residentDir: "papers",
};

it("新旧会话均能还原任务，移除当前项只回退到可用任务，移除全部时保留私有目录", () => {
  expect(sessionRuns({ runId: "old" }).currentRunId).toBe("old");
  expect(sessionRuns({ linkedRunId: "old" }).currentRunId).toBe("old");
  expect(sessionRuns({ runIds: [], runId: "old" }).runs).toEqual([]);
  expect(sessionRuns(workspace)).toEqual({ runs: linkedRuns, currentRunId: other.id, artifacts: [], currentArtifactKey: undefined });
  expect(chooseRuns([archived, unavailable, active], other.id).currentRunId).toBe(archived.id);
  expect(chooseRuns([archived, unavailable], archived.id).currentRunId).toBe(archived.id);
  expect(workspaceLabel(workspace)).toContain("通用任务 · " + other.title);
  expect(workspaceLabel(workspace)).toContain(active.title);
  expect(workspaceLabel(workspace)).toContain(archived.title);
  expect(workspaceLabel(workspace)).toContain("papers/");
  expect(workspaceLabel({ runIds: [] })).toBe("会话目录");
});

it("任务选择保留不可用关联，首次展示无需读取整份任务列表", () => {
  const html = renderToStaticMarkup(
    React.createElement(RunPicker, {
      topicId: "topic",
      value: sessionRuns(workspace),
      change: vi.fn(),
    }),
  );
  expect(html.match(/type="radio"/g)).toHaveLength(4);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html.match(/disabled=""/g)).toHaveLength(1);
  expect(html.match(/解除关联 ·/g)).toHaveLength(4);
  expect(html).not.toContain("已归档");
  expect(html).toContain("不可用");
  expect(html).not.toContain("查找已有任务");
});

it("进行中的会话仍能管理关联，真实目录入口只指向有效工作区", async () => {
  const refresh = vi.fn();
  vi.stubGlobal("window", { dashbear: { chat: { refreshSessionRuns: refresh } } });
  try {
    const { WorkspaceDialog } = await import("../desktop/renderer-src/views/sessions/RoleSessions.js");
    const session = { ...workspace, topicId: "topic", sessionId: "s", status: "replying" } as ChatSession;
    const html = renderToStaticMarkup(
      React.createElement(WorkspaceDialog, {
        session,
        saved: vi.fn(),
        close: vi.fn(),
        openRun: vi.fn(),
      }),
    );
    expect(html).toContain("会话目录 ↗");
    expect(html).toContain("常驻目录 · papers/");
    expect(html.match(/>目录 ↗/g)).toHaveLength(3);
    expect(html).toContain("下一轮生效");
    expect(html).toContain("保存关联");
    expect(html).not.toMatch(/收取|同步|快照|授权|<fieldset disabled/);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
