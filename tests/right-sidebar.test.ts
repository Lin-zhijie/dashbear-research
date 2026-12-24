import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  materialReference, minPage, minSidebar, mountSidebar, preference, savePreference, sessionChoice, sidebarWidth, stillOpen,
} from "../desktop/renderer-src/views/page-chat/sidebar.js";
import { RightSidebar } from "../desktop/renderer-src/views/page-chat/RightSidebar.js";
import { draftReady, writingDraft } from "../desktop/renderer-src/views/sessions/draftHandoff.js";

it("双页签显式切换原会话与本页专家，携带来源优先激活，不跨课题污染", () => {
  const preferences = new Map<string,string>();
  vi.stubGlobal("localStorage", {
    getItem: preferences.get.bind(preferences), setItem: preferences.set.bind(preferences),
    removeItem: preferences.delete.bind(preferences),
  });
  function render(topicId: string, origin?: string) {
    return renderToStaticMarkup(createElement(RightSidebar, {
      topicId, origin, pageId: "plugin:literature", visible: true, context: { key: "a", title: "文献 A" },
      toolLabel: "", setToolHost: vi.fn(), onOpenSession: vi.fn(), onResult: vi.fn(),
    }));
  }
  try {
    savePreference("open", "true");
    // 无携带来源、无固定会话时，绝不出现主聊天或双页签，仅展示本页专家
    const clean = render("t");
    expect(clean).not.toContain('data-testid="right-tab-session"');
    expect(clean).not.toContain('data-testid="right-tab-expert"');
    expect(clean).not.toContain("主聊天");
    // 有固定会话时，出现双页签（固定会话 | 本页专家）
    savePreference("pinned.t", "a");
    const withPin = render("t");
    expect(withPin).toContain('data-testid="right-tab-session"');
    expect(withPin).toContain('data-testid="right-tab-expert"');
    expect(withPin).toContain("本页专家");
    expect(withPin).toContain("固定");
    // 从会话携带跳转时，双页签默认选中原会话并展示“携带”徽标与“← 回会话”按钮
    const withOrigin = render("t", "b");
    expect(withOrigin).toContain('data-testid="right-tab-session"');
    expect(withOrigin).toContain("原会话");
    expect(withOrigin).toContain("携带");
    expect(withOrigin).toContain("← 回会话");
    expect(withOrigin).toMatch(/data-testid="right-tab-session"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-testid="right-tab-session"/);
    // 不跨课题污染固定会话
    expect(render("u")).not.toContain('data-testid="right-tab-session"');
    expect(preference("pinned.t")).toBe("a");
    expect(sessionChoice("a", "b")).toEqual({ id: "b", temporary: true });
    expect(sessionChoice("a", undefined)).toEqual({ id: "a", temporary: false });
    // 收起状态时，无携带来源则隐藏，有携带来源则自动展示
    savePreference("open", "false");
    expect(render("t")).toContain("hidden");
    expect(render("t", "b")).not.toContain('aria-label="右侧栏" data-testid="right-sidebar" hidden');
    expect(render("t", "b")).toContain("原会话");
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
