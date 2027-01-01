import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { describePosition, PaneLocations, pluginPosition } from "../desktop/renderer-src/views/sessions/PaneLocation.js";
import { builtInTabs } from "../desktop/renderer-src/views/sessions/session-pane-bus.js";
const { paneBlock } = createRequire(import.meta.url)("../desktop/lib/chat/pane-location.cjs");

describe("右栏位置", () => {
  const a = { topicId: "a", sessionId: "one" };
  it("同一课题的两个窗口可同时查看不同文件，收回时旧回调不能清空新位置", () => {
    const p = new PaneLocations();
    const b = { ...a, sessionId: "two" };
    p.show(a, { top: "files", bottom: "reports" });
    p.show(b, { top: "files", bottom: "reports" });
    const leave = p.publish("a", "files", "初稿", a.sessionId);
    p.publish("a", "files", "对照表", b.sessionId);
    p.publish("a", "reports", "仅供甲查看的结论", a.sessionId);
    p.focus(a, "reports");
    const first = p.read(a);
    p.publish("a", "files", "修改稿", a.sessionId);
    leave();
    expect(first).toBe("上 初稿 ｜ 下（当前）仅供甲查看的结论");
    expect(p.read(a)).toBe("上 修改稿 ｜ 下（当前）仅供甲查看的结论");
    expect(p.read(b)).toBe("上（当前）对照表 ｜ 下 报告");
  });
  it("内置入口都有可读定位，浏览、终端和查找不投递私密材料", () => {
    for (const tab of builtInTabs) expect(describePosition(tab)).toBeTruthy();
    for (const tab of ["web:123", "terminal", "new"] as const) {
      expect(describePosition(tab, { title: "凭据", path: "https://private/", key: "秘密" })).not.toMatch(/凭据|private|秘密/);
    }
  });
  it("只选择有限定位字段，保留变体和未保存提示，不附选区、说明或网址", () => {
    const target = pluginPosition({ key: "p-3", title: "流量对照", dirty: true, location: "图 3\n变体 B",
      selection: "私密选文", detail: "草稿正文" }, "示例台");
    expect(describePosition("plugin:test", target)).toBe("工作台 · 示例台 · 流量对照 · p-3 · 图 3 变体 B · 未保存");
    expect(describePosition("files", { path: "../escape", title: "https://example.org?q=secret" })).toBe("文件");
    expect(describePosition("plugin:test", { key: "D:\\private", title: "x" })).toBe("工作台 · x");
    expect(describePosition("plugin:test", { key: "a\u202eb" })).toBe("工作台 · test");
    const long = describePosition("plugin:test", { title: "图".repeat(80), key: "k".repeat(130), anchor: "📅".repeat(90) });
    expect(long.length).toBeLessThanOrEqual(152);
    expect(long).toContain("k".repeat(130));
    expect(paneBlock({ title: "payload" })).toBe("");
    expect(paneBlock("a\n\rb").trim().split("\n")).toHaveLength(1);
    expect(paneBlock("a".repeat(361))).toBe("");
  });
  it("位置优先保留能重建原链接的任务、报告套件和插件对象身份", () => {
    expect(describePosition("tasks",{key:"run_abc", path:"docs/教材.md",anchor:"第五章"}))
      .toBe("任务 · run_abc · docs/教材.md · 第五章");
    expect(describePosition("reports",{key:"reports/交付",path:"reports/交付/README.md"}))
      .toBe("报告 · reports/交付");
    expect(describePosition("artifact:k",{objectType:"atlas/map",key:"k",path:"maps/plan.svg"}))
      .toBe("产物 · atlas/map/k · maps/plan.svg");
    const long = describePosition("tasks",{key:"run_abc",path:"many/".repeat(30)+"目标.md",dirty:true});
    expect(long).toBe("任务 · 目标.md · run_abc · 未保存");
  });

  it("超长相对路径保留文件名，无法确认材料时只识别工具", () => {
    const path = "chapters/".repeat(25) + "对照表.md";
    expect(describePosition("files", { path, anchor: "第 7 行" })).toBe("文件 · 对照表.md · 第 7 行");
    expect(describePosition("files", { path: "../" + path })).toBe("文件");
    expect(describePosition("new", { anchor: "查找词" })).toBe("新标签页");
    expect(describePosition("plugin:demo")).toBe("工作台 · demo");
    expect(describePosition("plugin:demo", pluginPosition({key: "@page", title: "分组管理"}, "文献台")))
      .toBe("工作台 · 文献台 · 分组管理");
  });
  it("双栏同屏标出最后操作端，不回放旧标签、其他会话或隐藏窗口", () => {
    const p = new PaneLocations();
    const initial = p.publish("a", "files", "第 7 页");
    p.publish("b", "files", "别的课题");
    p.publish("a", "artifact:x", "图 3");
    p.publish("a", "git", "隐藏");
    const away = p.show(a, { top: "files", bottom: "artifact:x" });
    p.focus(a, "artifact:x");
    const first = p.read(a);
    p.publish("a", "files", "第 8 页");
    initial();
    expect(first).toBe("上 第 7 页 ｜ 下（当前）图 3");
    expect(p.read(a)).toBe("上 第 8 页 ｜ 下（当前）图 3");
    expect(p.read({...a, sessionId:"two"})).toBeUndefined();
    const close = p.show(a, { top: null, bottom: null });
    away();
    expect(p.read(a)).toBe("已收起");
    close();
    expect(p.read(a)).toBeUndefined();
  });
  it("切换材料、工作区档案和文件不会把已冻结的定位改成新对象", () => {
    const p = new PaneLocations();
    p.show(a, { top: "plugin:demo", bottom: "files" });
    const remove = p.publish("a","plugin:demo","图示 A");
    const before = p.read(a);
    remove();
    p.publish("a","plugin:demo","定位中");
    expect(p.read(a)).not.toContain("图示 A");
    expect(before).toContain("图示 A");
    expect(describePosition("artifact:x",{key:"a",path:"items/a/README.md",anchor:"档案"})).toContain("items/a/README.md");
  });
});

