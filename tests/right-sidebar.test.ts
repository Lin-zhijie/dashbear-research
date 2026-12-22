import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  materialReference, minPage, minSidebar, mountSidebar, preference, savePreference, sessionChoice, sidebarWidth, stillOpen,
} from "../desktop/renderer-src/views/page-chat/sidebar.js";
import { RightSidebar } from "../desktop/renderer-src/views/page-chat/RightSidebar.js";
import { draftReady, writingDraft } from "../desktop/renderer-src/views/sessions/draftHandoff.js";

it("临时来源只借用一个位置，关闭、固定与重开都不跨课题", () => {
  const preferences = new Map<string,string>();
  vi.stubGlobal("localStorage", {
    getItem: preferences.get.bind(preferences), setItem: preferences.set.bind(preferences),
    removeItem: preferences.delete.bind(preferences),
  });
  function render(topicId: string, origin?: string) {
    return renderToStaticMarkup(createElement(RightSidebar, {
      topicId, origin, pageId: "tasks", visible: true, context: { key: "a", title: "任务" },
      toolLabel: "文件与大纲", setToolHost: vi.fn(), onOpenSession: vi.fn(), onResult: vi.fn(),
    }));
  }
  try {
    savePreference("open", "true");
    expect(render("t")).not.toMatch(/本页讨论|原会话|固定会话/);
    savePreference("pinned.t","a");
    expect(render("t")).toContain("固定会话");
    expect(render("t","a")).not.toContain("关闭临时会话视图");
    expect(render("t","b")).toContain("关闭临时会话视图");
    expect(render("t","b")).not.toContain("固定会话");
    expect(render("u")).not.toContain("固定会话");
    expect(preference("pinned.t")).toBe("a");
    expect(sessionChoice("a","b")).toEqual({ id: "b", temporary: true });
    expect(sessionChoice("a",undefined)).toEqual({ id: "a", temporary: false });
    savePreference("open","false");
    expect(render("t")).toContain("hidden");
    expect(render("t","b")).toContain("原会话 · 临时");
    expect(preference("open")).toBe("false");
  } finally { vi.unstubAllGlobals(); }
});

it("迟到的旧页卸载不能断开当前页，同一面板换对象后原回调失效", () => {
  const slot = {
    topicId:"a", host:{} as HTMLDivElement, sessionId:"s", pinned:undefined, messageId:"m",
    material:{ key:"diagram-a", title:"图" }, pin:vi.fn(), open:vi.fn(),
  };
  const next = { ...slot, material: { ...slot.material, key:"diagram-b" } };
  const stop = mountSidebar({ open:true, toggle:vi.fn(), slot });
  expect(stillOpen(slot)).toBe(true);
  const leave = mountSidebar({ open:true, toggle:vi.fn(), slot:next });
  stop();
  expect(stillOpen(slot)).toBe(false);
  expect(stillOpen(next)).toBe(true);
  expect(stillOpen({ ...next, sessionId:"other" })).toBe(false);
  leave();
  expect(stillOpen(next)).toBe(false);
});

it("宽度保留材料最小区域，用户插入的引用只反映点击时的材料", () => {
  expect(sidebarWidth(880, minPage + minSidebar)).toEqual(minSidebar);
  expect(sidebarWidth(375, 1200)).toEqual(375);
  const context = { key:"a", title:"图 A", path:"a.xml", selection:"图元 1" };
  const ref = materialReference(context);
  context.title = "图 B";
  expect(ref).toContain("图 A");
  expect(ref).toContain("a.xml");
  expect(ref).toContain("图元 1");
});

it("同会话写入和迟到附件全部完成后才读取新快照，换课题与换会话不受影响", async () => {
  const scope = {topicId:"t",sessionId:"s"};
  const finishUpload = writingDraft(scope);
  const read = vi.fn();
  const ready = draftReady(scope).then(read);
  await draftReady({...scope,topicId:"other"});
  await draftReady({...scope,sessionId:"other"});
  expect(read).not.toHaveBeenCalled();
  const saveFile = writingDraft(scope);
  finishUpload();
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  saveFile();
  await ready;
  expect(read).toHaveBeenCalledTimes(1);
});
