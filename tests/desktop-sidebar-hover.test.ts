import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchSidebarHover } from "../desktop/renderer-src/sidebar-hover.js";

function setup() {
  const host = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const sidebar = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: host },
    querySelector: vi.fn(),
  });
  const changes: boolean[] = [];
  const stop = watchSidebarHover(sidebar as unknown as HTMLElement, open => changes.push(open));
  const enter = (buttons = 0, pointerType = "mouse") =>
    sidebar.dispatchEvent(Object.assign(new Event("pointerenter"), { pointerType, buttons }));
  const leave = () => sidebar.dispatchEvent(new Event("pointerleave"));
  return { host, sidebar, changes, stop, enter, leave };
}

describe("collapsed session navigation", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("waits for a deliberate hover, tolerates brief exits and dismisses on leave", () => {
    const { enter, leave, changes } = setup();
    enter();
    vi.advanceTimersByTime(180);
    leave();
    vi.advanceTimersByTime(300);
    expect(changes).toEqual([]);
    enter();
    vi.advanceTimersByTime(250);
    leave();
    vi.advanceTimersByTime(100);
    enter();
    vi.advanceTimersByTime(500);
    expect(changes).toEqual([true]);
    leave();
    vi.advanceTimersByTime(200);
    expect(changes).toEqual([true, false]);
  });

  it("ignores drags, touch and a press that interrupts the dwell", () => {
    const { enter, leave, sidebar, changes } = setup();
    enter(1);
    vi.advanceTimersByTime(600);
    leave();
    enter(0, "touch");
    vi.advanceTimersByTime(600);
    leave();
    enter();
    sidebar.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(600);
    expect(changes).toEqual([]);
  });

  it("keeps a focused editor or action menu alive while the pointer is outside", () => {
    const { enter, leave, host, sidebar, changes } = setup();
    enter();
    vi.advanceTimersByTime(250);
    sidebar.querySelector.mockReturnValueOnce({});
    leave();
    vi.advanceTimersByTime(1000);
    expect(changes).toEqual([true]);
    host.dispatchEvent(new Event("focusout"));
    vi.advanceTimersByTime(200);
    expect(changes).toEqual([true, false]);
  });

  it("cancels on window blur, Escape or disabling hover, with no delayed reopen", () => {
    const { enter, leave, host, stop, changes } = setup();
    enter();
    host.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(400);
    expect(changes).toEqual([]);
    leave();
    enter();
    vi.advanceTimersByTime(250);
    host.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
    expect(changes).toEqual([true, false]);
    leave();
    enter();
    stop();
    enter();
    vi.advanceTimersByTime(500);
    expect(changes).toEqual([true, false]);
  });
});
