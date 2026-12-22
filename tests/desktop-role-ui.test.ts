import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { ChatRole, ChatSession, RoleDelivery } from "../desktop/renderer-src/chat-types.js";
import { DeliveryRecord, RoleList } from "../desktop/renderer-src/views/RoleUI.js";
import { RunPicker } from "../desktop/renderer-src/views/sessions/RunPicker.js";
import {
  chooseRuns,
  confirmedFiles,
  sessionRuns,
  workspaceLabel,
} from "../desktop/renderer-src/views/sessions/RoleActions.js";
import { RoleRoot } from "../desktop/renderer-src/views/guidance/RoleRoot.js";
import { Handbook, RoleText, SoulEditor } from "../desktop/renderer-src/views/guidance/RoleDocuments.js";
import { PreviewContent } from "../desktop/renderer-src/views/guidance/RolePreview.js";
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
  fragments: [{ title: "客户端条件", text: "生效条件说明" }],
};
const legacy: ChatRole = { ...custom, id: "legacy", available: false, name: "旧版", reason: "暂不支持" };
delete legacy.icon;
const event: RoleDelivery = {
  id: "event",
  version: "local-1",
  roleId: "fourth",
  at: 10,
  channel: "tool",
  turnId: "selected",
  connection: 0,
  scope: "input/ · work/ · output/",
  instructions: "",
  tool: {
    tool: "example",
    callId: "id-1",
    ok: true,
    catalog: true,
    entries: [],
    bootstrap: true,
    instructions: true,
    hints: false,
  },
};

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

it("设置首页只列角色、灵魂与投递入口，长正文和版本号留到详情页", () => {
  const saved = vi.fn();
  const html = renderToStaticMarkup(React.createElement(RoleRoot, { role: custom, saved }));
  expect(html).toContain("本机自定义");
  expect(html).toContain("角色手册");
  expect(html).toContain("共同指导");
  expect(html).toContain("全局灵魂");
  expect(html).toContain("课题灵魂");
  expect(html).toContain("指令预览");
  expect(html).not.toMatch(/用户覆写|<textarea|共同约定|local-2|<details/);
  expect(html).toContain("实际投递记录");
  expect(html).not.toContain("已提交");
  expect(saved).not.toHaveBeenCalled();
});

it("手册默认阅读，可对照随包版本，保留 Markdown 结构且不解析内嵌 HTML", () => {
  const props = { busy: false, dirty: vi.fn(), done: vi.fn(), lock: vi.fn() };
  const html = renderToStaticMarkup(React.createElement(Handbook, { ...props, role: custom, saved: vi.fn() }));
  expect(html).toContain("对照默认");
  expect(html).toContain("用户覆写");
  expect(html).not.toContain("<textarea");
  const rich = renderToStaticMarkup(React.createElement(RoleText, { text: "## 方法\n保留反例\n\n<script>" }));
  expect(rich).toContain("<h2>方法</h2>");
  expect(rich).toContain("&lt;script&gt;");
  const editor = renderToStaticMarkup(React.createElement(SoulEditor, {
    ...props, role: custom, topicId: "t1", scope: "topic", reload: vi.fn(),
    file: { path: "roles/fourth/SOUL.md", exists: true, text: "课题偏好", version: "abc" },
  }));
  expect(editor).toContain("偏好冲突时以这份为准");
  expect(editor).toContain("roles/fourth/SOUL.md");
  expect(editor).toContain("课题偏好");
  expect(editor).not.toContain("用户覆写");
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
  expect(html).toContain("<pre><code>");
  expect(html).toContain("最后一行");
  expect(html).not.toMatch(/<img|<a |\*\*|id="md-h-/);
});

it("预览完整展示有序来源，不把手册里的标题误判成系统段落", () => {
  const sections = [
    { id: "manual", title: "角色手册", text: "示例\n\n## 共同指导\n这句属于手册" },
    { id: "common", title: "共同指导", text: "## 共同指导\n\n真正的规则" },
    { id: "topicSoul", title: "课题灵魂", text: "课题的偏好" },
  ];
  const data = { text: sections.map(x => x.text).join("\n\n"), sections };
  const html = renderToStaticMarkup(React.createElement(PreviewContent, { data }));
  expect(html.match(/data-part=/g)).toHaveLength(3);
  expect(html).toContain("完整原文");
  expect(html).toContain("这句属于手册");
  expect(html).toContain("真正的规则");
  expect(html).toContain("课题的偏好");
  expect(html).not.toContain("全局灵魂");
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

it("按调用证据区分启动目录、返回正文、失败与提示，不把目录当作正文", () => {
  const render = (row: RoleDelivery) => renderToStaticMarkup(React.createElement(DeliveryRecord, { row }));
  const catalog = render(event);
  expect(catalog).toContain("L2 目录已返回");
  expect(catalog).toContain("L3 行为规则");
  expect(catalog).toContain("连接 0");
  expect(catalog).toContain("轮次 selected");
  expect(catalog).toContain("id-1");
  expect(catalog).not.toMatch(/返回正文 ·|L4 动作提示已返回/);
  const entry = render({ ...event, tool: { ...event.tool!, entries: ["方法甲"], hints: true } });
  expect(entry).toContain("返回正文 · 方法甲");
  expect(entry).toContain("L4 动作提示已返回");
  const failed = render({ ...event, tool: { ...event.tool!, ok: false } });
  expect(failed).toContain("失败");
  expect(failed).not.toContain("已返回");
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
const archived = { id: "run_c", title: "旧实验", status: "archived" };
const unavailable = { id: "run_d", title: "已迁移", status: "unavailable" };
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
  expect(sessionRuns(workspace)).toEqual({ runs: linkedRuns, currentRunId: other.id });
  expect(chooseRuns([archived, unavailable, active], other.id).currentRunId).toBe(active.id);
  expect(chooseRuns([archived, unavailable], archived.id).currentRunId).toBeUndefined();
  expect(workspaceLabel(workspace)).toContain("当前任务 · " + other.title);
  expect(workspaceLabel(workspace)).toContain(active.title);
  expect(workspaceLabel(workspace)).not.toContain(archived.title);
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
  expect(html.match(/disabled=""/g)).toHaveLength(2);
  expect(html.match(/解除关联 ·/g)).toHaveLength(4);
  expect(html).toContain("已归档");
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
    expect(html.match(/>目录 ↗/g)).toHaveLength(2);
    expect(html).toContain("下一轮生效");
    expect(html).toContain("保存关联");
    expect(html).not.toMatch(/收取|同步|快照|授权|<fieldset disabled/);
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
