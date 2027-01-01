import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { memoryDays, memorySummary, validMemoryLimits, type MemoryItem, type MemoryView } from "../desktop/renderer-src/topic-memory.js";
import { ModelSelect } from "../desktop/renderer-src/views/ModelPicker.js";
import BackgroundSettings, { BackgroundControls } from "../desktop/renderer-src/views/BackgroundSettings.js";
import { MemoryControls, MemoryPrompts, readMemoryModels, validMemorySettings } from "../desktop/renderer-src/views/MemorySettings.js";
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
  items: [], history: [], status: {}, preview: "", version: "1", settingsVersion: "2",
  settings: {
    enabled: true, autoExtract: true, autoTidy: true, warning: 160, immediate: 200,
    provider: "claude", model: "test-model", effort: "medium",
    extractAddition: "保留条件", tidyAddition: "保留例外",
  },
  prompts: { extract: "生成短句 <内置>", tidy: "只合并等价内容" }, providers: ["claude"],
};

describe("课题记忆前台", () => {
  it.each([[160, "未超过警戒线"], [161, "凌晨 3 点整理"], [200, "凌晨 3 点整理"], [201, "已超过立即整理线"]] as const)(
    "%i 条普通记忆，收藏和归档不占额度", (ordinary, action) => {
      const items = [
        ...Array.from({ length: ordinary }, (_, i) => makeItem(i)),
        ...Array.from({ length: 300 }, (_, i) => ({ ...makeItem(300 + i), starred: true })),
        { ...makeItem(650), archived: true },
        { ...makeItem(651), starred: true, archived: true },
      ];
      expect(memorySummary({ ...view, items })).toEqual({ total: ordinary + 300, stars: 300, ordinary, action });
      expect(memorySummary({ ...view, items, settings: { ...view.settings, autoTidy: false } }).action).toBe("自动整理已关");
    },
  );
  it("尊重自定义条数，拒绝相同、越界和小数阈值", () => {
    const settings = { ...view.settings, warning: 1, immediate: 2 };
    expect(validMemoryLimits(settings)).toBe(true);
    expect(memorySummary({ ...view, settings, items: [makeItem(1), makeItem(2), makeItem(3)] }).action).toBe("已超过立即整理线");
    for (const [warning, immediate] of [[0, 1], [4, 4], [1.5, 2], [3, 10001]]) {
      expect(validMemoryLimits({ ...settings, warning, immediate })).toBe(false);
    }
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
  it("展示两份只读内置提示词与独立的可编辑追加项，渲染不启动 CLI", () => {
    const props = { view, settings: view.settings, update() {} };
    const prompts = renderToStaticMarkup(React.createElement(MemoryPrompts, props));
    expect(prompts).toContain("<pre>生成短句 &lt;内置&gt;</pre>");
    expect(prompts).toContain("<pre>只合并等价内容</pre>");
    expect(prompts).toMatch(/<textarea id="extractAddition"[^>]*>保留条件<\/textarea>/);
    expect(prompts).toMatch(/<textarea id="tidyAddition"[^>]*>保留例外<\/textarea>/);
    expect(prompts).toContain("清空提炼记忆补充");
    expect(prompts).toContain("清空整理记忆补充");
    const controls = renderToStaticMarkup(React.createElement(MemoryControls, props));
    expect(controls.match(/type="checkbox"/g)).toHaveLength(4);
    expect(controls).toContain("累计 6 轮问答或你最后发言满 90 秒");
    expect(controls).toContain("最多回看前 3 轮");
    expect(controls).not.toContain("test-model");
    expect(controls).toContain("原模型不在当前目录");
    expect(controls).toContain("Claude Code");
    expect(controls).not.toContain('value="max"');
  });
  it("共用配置只显示一组选项，独立整理不要求开启提炼", () => {
    const full = { ...view, providers: ["claude", "codex", "dsh", "agy", "mcode", "opencode"] };
    const controls = (settings: MemoryView["settings"]) => renderToStaticMarkup(
      React.createElement(MemoryControls, { view: full, settings, update() {} }),
    );
    const shared = controls(view.settings);
    expect(shared).toContain("提炼与整理共用");
    expect(shared.match(/mp-rule-agent-sel/g)).toHaveLength(1);
    for (const id of available) expect(shared).toContain('value="' + id + '"');
    for (const id of full.providers.filter(id => !available.includes(id))) expect(shared).not.toContain('value="' + id + '"');
    const tidyTarget = { provider: "opencode", model: "team/test", effort: "" };
    const split = controls({ ...view.settings, tidyTarget });
    expect(split.match(/mp-rule-agent-sel/g)).toHaveLength(2);
    expect(split).not.toContain("team/test");
    expect(split).toContain("拒绝后台授权请求");
    const settings = { ...view.settings, provider: "", model: "", effort: "", autoExtract: false, tidyTarget };
    expect(memorySummary({ ...full, settings }).action).toBe("未超过警戒线");
    expect(memorySummary({ ...full, settings: { ...settings, tidyTarget: null } }).action).toBe("待选择整理 Agent");
    expect(controls(settings)).not.toContain('value="high"');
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
      view: { version: "v1", providers: ["claude"], target }, target, update() {},
    }));
    for (const text of ["通用后台 Agent", "Claude Code", "原模型不在当前目录", "额外消耗额度", "低成本", "模型服务商", "自动修复插件元数据", "异常摘要"]) {
      expect(html).toContain(text);
    }
  });
  it("跟随默认会显示最新目标，显式覆盖与独立整理分别解析，草稿保持原值", () => {
    const unset = { provider: "", model: "", effort: "" };
    const fallback = { provider: "claude", model: "compact", effort: "low" };
    const settings = { ...view.settings, ...unset };
    const render = (s: MemoryView["settings"], model = "compact") => renderToStaticMarkup(React.createElement(MemoryControls, {
      view: { ...view, defaultTarget: { ...fallback, model } }, settings: s, update() {},
    }));
    expect(render(settings)).toContain("全局默认 · Claude Code · compact · low");
    expect(render(settings, "updated")).toContain("updated");
    expect(render(view.settings)).not.toContain("compact");
    expect(render(view.settings)).toContain("恢复默认");
    expect(render({ ...view.settings, tidyTarget: unset })).toContain("compact");
    expect(settings.provider).toBe("");
    expect(validMemorySettings(settings, fallback)).toBe(true);
    expect(validMemorySettings(settings, unset)).toBe(false);
    expect(validMemorySettings(view.settings, unset)).toBe(true);
    expect(validMemorySettings({ ...view.settings, tidyTarget: unset }, unset)).toBe(false);
    expect(memorySummary({ ...view, settings, defaultTarget: fallback }).action).toBe("未超过警戒线");
  });
  it("课题设置嵌在设置页，未选课题时不打开弹窗或显示写入操作", () => {
    const html = renderToStaticMarkup(React.createElement(BackgroundSettings, {
      section: "memory", topicId: "", topics: [{ id: "a", title: "一号课题" }], selectTopic() {}, onEdit() {},
    }));
    expect(html).toContain("请选择课题");
    expect(html).toContain("一号课题");
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain("保存更改");
  });
  it("记忆面板保留独立的课题选择，未选课题时禁用去设置入口", () => {
    const html = renderToStaticMarkup(React.createElement(TopicMemory, {
      topicId: "", topics: [{ id: "a", title: "一号课题" }], close() {}, selectTopic() {}, openSettings() {},
    }));
    expect(html).toContain("请选择课题");
    expect(html).toContain("一号课题");
    expect(html).toMatch(/<button[^>]*title="打开当前课题的记忆设置"[^>]*disabled=""[^>]*>.*?去设置<\/button>/s);
    expect(html).not.toContain("保存更改");
  });
});
