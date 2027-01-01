import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { memoryDays, memorySummary, type BackgroundAgent, type MemoryItem, type MemoryView } from "../desktop/renderer-src/topic-memory.js";
import { ModelSelect } from "../desktop/renderer-src/views/ModelPicker.js";
import { BackgroundControls, ExperienceControls, experienceBlock } from "../desktop/renderer-src/views/BackgroundSettings.js";
import { readMemoryModels } from "../desktop/renderer-src/views/MemorySettings.js";
import * as switches from "../desktop/renderer-src/views/AgentConnections.js";
import TopicMemory from "../desktop/renderer-src/views/TopicMemory.js";

const available = vi.hoisted(() => ["claude", "opencode"]);
vi.mock("../desktop/renderer-src/views/localAgents.js", () => ({
  useLocalAgents: () => ({ ids: available, pending: false, failed: false }),
}));

const makeItem = (i: number): MemoryItem => ({
  id: "M" + i, day: "2026-12-29", text: "研究决定 " + i, revision: 1, scope: "topic",
  starred: false, archived: false,
});
const view: MemoryView = {
  items: [], history: [], status: {}, preview: "", version: "1", enabled: true,
};
const target = { provider: "claude", model: "", effort: "" };
const background: BackgroundAgent = {
  version: "v1", providers: ["claude", "opencode", "mcode"], target,
  enhancementProviders: ["claude", "opencode"], experience: { enabled: false, version: "e1" },
};

describe("课题记忆前台", () => {
  it("关闭增强后仍能统计普通和收藏内容，不暴露调度策略", () => {
    const items = [makeItem(1), { ...makeItem(2), starred: true }, { ...makeItem(3), archived: true }];
    expect(memorySummary({ ...view, enabled: false, items })).toEqual({ total: 2, stars: 1, ordinary: 1 });
  });
  it("按首次保存日期倒序展示，支持编号、全文、收藏和归档过滤", () => {
    const first = { ...makeItem(1), day: "2026-12-01", starred: true };
    const second = { ...makeItem(2), scope: "local" as const };
    const third = { ...makeItem(3), starred: true, archived: true };
    const items = [first, second, third];
    expect(memoryDays(items, "active", "", "")).toEqual([[second.day, [second]], [first.day, [first]]]);
    expect(memoryDays(items, "stars", " m1 ", first.day)).toEqual([[first.day, [first]]]);
    expect(memoryDays(items, "active", "决定 2", first.day)).toEqual([]);
    expect(memoryDays(items, "archived", "决定", "")).toEqual([[third.day, [third]]]);
  });
  it("仅补查选定 Agent，保留同名 DSH 模型的原始路由和强度", async () => {
    const ids = ["a", "b"].map(route => JSON.stringify([route, "same"]));
    const rows = ids.map(id => ({ id, label: "same", efforts: ["off", "max"] }));
    const calls: unknown[] = [];
    const { models } = await readMemoryModels("dsh", false, async input => {
      calls.push(input);
      return { byProvider: { dsh: input.refresh ? rows : [], claude: rows } };
    });
    expect(calls).toEqual([{ provider: "dsh", refresh: false }, { provider: "dsh", refresh: true }]);
    expect(models.map(row => row.id)).toEqual(ids);
    const render = (model?: string) => renderToStaticMarkup(
      React.createElement(ModelSelect, { provider: "dsh", ariaLabel: "整理", model, models, onChange() {} }),
    );
    const html = render(ids[1]);
    expect(html).toContain('value="[&quot;b&quot;,&quot;same&quot;]" selected');
    expect(html).toContain('value="off"');
    expect(html).not.toContain('value="medium"');
    expect(render()).not.toContain('value="medium"');
    expect(render("custom")).not.toContain('value="custom"');
  });
  it("命中目录或出现错误时不重复探测", async () => {
    const calls: unknown[] = [];
    const read = async (input: { refresh: boolean }) => {
      calls.push(input);
      return input.refresh ? { byProvider: {}, error: "未登录" } : { byProvider: { codex: [{ id: "demo", label: "demo" }] } };
    };
    expect((await readMemoryModels("codex", false, read)).models[0].id).toBe("demo");
    expect((await readMemoryModels("codex", true, read)).error).toBe("未登录");
    expect(calls).toEqual([{ provider: "codex", refresh: false }, { provider: "codex", refresh: true }]);
  });
  it("全局后台 Agent 说明任务、额度、修复权限和模型服务边界", () => {
    const target = { provider: "claude", model: "compact", effort: "low" };
    const html = renderToStaticMarkup(React.createElement(BackgroundControls, {
      view: { ...background, target }, target, update() {}, enroll: false, onNavigate() {},
    }));
    for (const text of ["通用后台 Agent", "Claude Code", "原模型不在当前目录", "额外消耗额度", "低成本", "模型服务商", "自动修复插件元数据", "异常摘要"]) {
      expect(html).toContain(text);
    }
  });
  it("增强页只展示一个全局开关，说明费用与材料，默认模型可用", () => {
    expect(experienceBlock(background, available, false)).toBeUndefined();
    for (const enabled of [false, true]) {
      const html = renderToStaticMarkup(React.createElement(ExperienceControls, {
        view: { ...background, experience: { enabled, version: "e1" } }, saving: false, toggle() {}, onNavigate() {},
      }));
      expect(html.match(/role="switch"/g)).toHaveLength(1);
      expect(html).toContain('aria-checked="' + enabled + '"');
      for (const text of ["所有课题", "下一句建议", "不会自动发送", "近期文字问答", "额外消耗额度", "保存在本机"]) expect(html).toContain(text);
      expect(html).not.toMatch(/<select|选择课题|推理强度|警戒线|提示词|保存更改/);
    }
  });
  it("缺少接收方、未安装、检测失败和不支持隔离的客户端分别引导", () => {
    const withProvider = (provider: string) => ({ ...background, target: { ...target, provider } });
    expect(experienceBlock(withProvider(""), available, false)).toContain("尚未设置");
    expect(experienceBlock(background, [], false)).toContain("不可用");
    expect(experienceBlock(background, [], true)).toContain("未能检测");
    expect(experienceBlock(withProvider("mcode"), ["mcode"], false)).toContain("禁用内置工具");
  });
  it("一次点击即提交，缺少合格接收方仅导航，离线也能关闭", () => {
    const change = vi.spyOn(switches, "LinkSwitch");
    try {
      const toggle = vi.fn(), onNavigate = vi.fn();
      const click = (provider: string, enabled = false) => {
        const view = { ...background, target: { ...target, provider }, experience: { enabled, version: "e1" } };
        renderToStaticMarkup(React.createElement(ExperienceControls, { view, saving: false, toggle, onNavigate }));
        change.mock.calls.at(-1)![0].change(!enabled);
      };
      click("");
      click("mcode");
      expect(onNavigate.mock.calls).toEqual([["background", true], ["background", true]]);
      expect(toggle).not.toHaveBeenCalled();
      click("claude");
      click("unavailable", true);
      expect(toggle.mock.calls).toEqual([[true], [false]]);
      expect(onNavigate).toHaveBeenCalledTimes(2);
    } finally {
      change.mockRestore();
    }
  });
  it("按宿主返回的四个增强客户端筛选，普通配置保留原有选项", () => {
    const providers = ["codex", "claude", "agy", "mcode", "dsh", "opencode"];
    const enhancementProviders = ["codex", "claude", "dsh", "opencode"];
    const current = available.slice();
    available.splice(0, available.length, ...providers);
    try {
      const render = (enroll: boolean) => renderToStaticMarkup(React.createElement(BackgroundControls, {
        view: { ...background, providers, enhancementProviders }, target, update() {}, enroll, onNavigate() {},
      }));
      const regular = render(false), combined = render(true);
      for (const provider of providers) {
        expect(regular).toContain('value="' + provider + '"');
        expect(combined.includes('value="' + provider + '"')).toBe(enhancementProviders.includes(provider));
      }
    } finally {
      available.splice(0, available.length, ...current);
    }
  });
  it("增强名单随宿主能力变化，联动开启提示只在主动开启时出现", () => {
    const html = (enroll: boolean) => renderToStaticMarkup(React.createElement(BackgroundControls, {
      view: { ...background, enhancementProviders: ["claude"] }, target, update() {}, enroll, onNavigate() {},
    }));
    expect(html(false)).toContain('value="opencode"');
    expect(html(true)).not.toContain('value="opencode"');
    expect(html(true)).toContain("将为所有课题开启体验增强");
    expect(html(false)).not.toContain("将为所有课题开启体验增强");
  });
  it("记忆面板保留独立的课题选择，未选课题时仍可去全局体验增强", () => {
    const html = renderToStaticMarkup(React.createElement(TopicMemory, {
      topicId: "", topics: [{ id: "a", title: "一号课题" }], close() {}, selectTopic() {}, openSettings() {},
    }));
    expect(html).toContain("请选择课题");
    expect(html).toContain("一号课题");
    expect(html).toContain("打开全局体验增强设置");
    expect(html).not.toContain("立即整理");
    expect(html).not.toContain("保存更改");
  });
});
