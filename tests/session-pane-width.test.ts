import { describe, expect, it } from "vitest";
import { fitPane, savedFraction } from "../desktop/renderer-src/views/sessions/pane-width.js";

function preference(values: Record<string, string>) {
  const keys = Object.keys(values);
  return savedFraction({
    length: keys.length,
    key: (i: number) => keys[i] ?? null,
    getItem: (key: string) => values[key] ?? null,
  } as Storage);
}

describe("shared right pane width", () => {
  it("uses a single default and respects manual resizing", () => {
    expect(fitPane(1650).width).toBe(1100);
    expect(fitPane(1096).width).toBe(731);
    expect(fitPane(1688, 0.4).width).toBe(675);
    expect(fitPane(1688, 4)).toEqual(fitPane(1688));
  });
  it("keeps chat usable and never overrides the preferred fraction on smaller windows", () => {
    expect(fitPane(1688, 0.01).width).toBe(320);
    expect(fitPane(699, 0.5).width).toBe(699);
    for (const n of [700, 800, 900, 1100, 1350, 1688, 2350]) {
      const { width, max } = fitPane(n, 0.95);
      expect(width).toBe(max);
      expect(width).toBeLessThanOrEqual(n * 0.74);
      expect(n - width - 5).toBeGreaterThanOrEqual(320);
    }
  });
  it("can reuse a prior explicit preference without selecting by page", () => {
    const root = "dashbear.sessionPane.width";
    const one = { [root + ".v2.files"]: "0.45" };
    expect(preference({})).toBeUndefined();
    expect(preference({ [root]: "60" })).toBe(0.6);
    expect(preference(one)).toBe(0.45);
    expect(preference({ ...one, [root + ".v2.tasks"]: "0.48" })).toBeUndefined();
    expect(preference({ ...one, [root + ".v3"]: "0.62" })).toBe(0.62);
    expect(preference({ ...one, [root + ".v3"]: "auto" })).toBeUndefined();
  });
});
