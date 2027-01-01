import { afterEach, describe, expect, it, vi } from "vitest";
import { startWindowDrag } from "../desktop/renderer-src/windows/controls.js";
import type { WindowItem } from "../desktop/renderer-src/windows/manager.js";

const windows = vi.hoisted(() => ({
  items: vi.fn(), get: vi.fn(), destination: vi.fn(), dock: vi.fn(), open: vi.fn(),
}));
vi.mock("../desktop/renderer-src/windows/manager.js", () => ({ windows }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function setup(detached: boolean, kind: WindowItem["kind"] = "pane") {
  const item = { kind, key: kind + ":A", title: "讨论", topicTitle: "论文", topicId: "T", sessionId: "A" };
  const makeWindow = (screenX: number) => Object.assign(new EventTarget(), {
    screenX, screenY: 0, outerWidth: 600, outerHeight: 500, innerWidth: 600, innerHeight: 500,
    setTimeout, document: {
      elementFromPoint: vi.fn(), body: { append: vi.fn() },
      createElement: () => ({ style: {}, remove: vi.fn() }),
    },
  });
  const main = makeWindow(0);
  const source = detached ? makeWindow(-800) : main;
  vi.stubGlobal("window", main);
  windows.get.mockReturnValue(detached ? source : undefined);
  windows.items.mockReturnValue(detached ? [item] : []);
  windows.destination.mockReturnValue(main);
  const zone = {
    dataset: { windowDrop: kind, dropTopic: "T", dropSession: "A", windowOver: undefined },
    ownerDocument: { ...main.document, defaultView: main },
    removeAttribute: () => { zone.dataset.windowOver = undefined; },
    querySelectorAll: vi.fn(),
  };
  main.document.elementFromPoint.mockReturnValue({ closest: () => zone });
  const anchor = {
    ownerDocument: { ...source.document, defaultView: source },
    setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  };
  const down = { currentTarget: anchor, pointerId: 1, button: 0, isPrimary: true, screenX: source.screenX + 20, screenY: 20 };
  startWindowDrag(down as unknown as Parameters<typeof startWindowDrag>[0], item);
  const send = (type: string, screenX = down.screenX) => source.dispatchEvent(Object.assign(
    new Event(type, { cancelable: true }), { pointerId: 1, screenX, screenY: 20, key: "Escape" },
  ));
  return { item, zone, send, main, source };
}

describe("工作台窗口把手", () => {
  it("短距离移动保留单击，拖出窗口边缘才创建独立窗", () => {
    const a = setup(false);
    a.send("pointermove", 23);
    a.send("pointerup", 23);
    expect(a.send("click")).toBe(true);
    expect(windows.open).not.toHaveBeenCalled();
    const b = setup(false);
    b.send("pointermove", 700);
    b.send("pointerup", 700);
    expect(b.send("click")).toBe(false);
    expect(windows.open).toHaveBeenCalledWith(b.item, 700, 20);
  });

  it.each(["dropSession", "dropTopic"] as const)("拒绝错误的 %s，松手时重新核实落点", field => {
    const { zone, send } = setup(true);
    send("pointermove", 20);
    expect(zone.dataset.windowOver).toBe("inside");
    zone.dataset[field] = "other";
    send("pointerup", 20);
    expect(windows.dock).not.toHaveBeenCalled();
    expect(zone.dataset.windowOver).toBeUndefined();
    expect(send("click")).toBe(false);
  });

  it("只在明确且未遮挡的目标上允许收回", () => {
    const { send, zone, main, source } = setup(true);
    main.document.elementFromPoint.mockReturnValueOnce(null);
    send("pointermove", 20);
    expect(zone.dataset.windowOver).toBeUndefined();
    windows.items.mockReturnValue([{ key: "other" }]);
    windows.get.mockImplementation(key => key === "other" ? { ...main } : source);
    send("pointermove", 20);
    send("pointerup", 20);
    expect(windows.dock).not.toHaveBeenCalled();
    expect(windows.open).not.toHaveBeenCalled();
  });

  it("失焦释放指针并清除高亮", () => {
    const { zone, send } = setup(true);
    send("pointermove", 20);
    send("blur");
    expect(zone.dataset.windowOver).toBeUndefined();
    send("pointerup", 20);
    expect(windows.dock).not.toHaveBeenCalled();
  });

  it("右边缘保留滚动条的指针事件，拖回时只认落区内坐标", () => {
    const { zone, send, main, item } = setup(true);
    const strip = Object.assign(zone, { getBoundingClientRect: () => ({ left: 572, right: 600, top: 0, bottom: 500 }) });
    main.document.elementFromPoint.mockReturnValue({
      closest: (selector: string) => selector === "section.bc" ? { querySelector: () => strip } : null,
    });
    send("pointermove", 571);
    expect(zone.dataset.windowOver).toBeUndefined();
    send("pointermove", 573);
    expect(zone.dataset.windowOver).toBe("inside");
    send("pointerup", 573);
    expect(windows.dock).toHaveBeenCalledWith(item.key, undefined);
  });

  it("跨负坐标屏幕拖回原会话", () => {
    const { send, item } = setup(true);
    send("pointermove", 20);
    send("pointerup", 20);
    expect(windows.dock).toHaveBeenCalledWith(item.key, undefined);
  });

  it("Esc 取消高亮并抑制随后的单击", () => {
    const { send, zone } = setup(true);
    send("pointermove", 20);
    send("keydown");
    expect(zone.dataset.windowOver).toBeUndefined();
    send("pointerup", 20);
    expect(send("click")).toBe(false);
    expect(windows.dock).not.toHaveBeenCalled();
  });

  it.each([[10, "first"], [90, "next"]] as const)("按标签落点 %i 选择插入位置", (x, before) => {
    const { send, main, zone, item } = setup(true, "topic");
    const tab = { dataset: { topicTab: "first" }, getBoundingClientRect: () => ({ left: 0, width: 100 }),
      ownerDocument: zone.ownerDocument, removeAttribute: vi.fn() };
    zone.querySelectorAll.mockReturnValue([tab, { dataset: { topicTab: "next" } }]);
    main.document.elementFromPoint.mockReturnValue({ closest: (selector: string) => selector.startsWith(".db-tab") ? tab : zone });
    send("pointermove", x);
    send("pointerup", x);
    expect(windows.dock).toHaveBeenCalledWith(item.key, before);
  });
});
