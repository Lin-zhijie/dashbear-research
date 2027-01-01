import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FALLBACK_TITLE_BAR_COLORS,
  normalizeHexColor,
  readTitleBarColors,
  resolveTitleBarColors,
  resolveTitleBarHeight,
  resolveTitleBarReserve,
} from "../desktop/renderer-src/titlebar-theme.js";

describe("normalizeHexColor", () => {
  it("接受 #rgb / #rrggbb 并统一成小写 #rrggbb", () => {
    expect(normalizeHexColor("#FFF")).toBe("#ffffff");
    expect(normalizeHexColor("  #1A1A1E  ")).toBe("#1a1a1e");
  });

  it("接受 rgb() / rgba() 写法", () => {
    expect(normalizeHexColor("rgb(255, 255, 255)")).toBe("#ffffff");
    expect(normalizeHexColor("rgba(26, 26, 30, 0.96)")).toBe("#1a1a1e");
  });

  it("拒绝无法识别或越界的颜色", () => {
    expect(normalizeHexColor("")).toBeNull();
    expect(normalizeHexColor(undefined)).toBeNull();
    expect(normalizeHexColor("transparent")).toBeNull();
    expect(normalizeHexColor("var(--bg)")).toBeNull();
    expect(normalizeHexColor("#12345")).toBeNull();
    expect(normalizeHexColor("rgb(300, 0, 0)")).toBeNull();
  });
});

describe("resolveTitleBarColors", () => {
  it("把浅色与深色主题变量解析成标题栏配色", () => {
    expect(resolveTitleBarColors({ background: "#ffffff", foreground: "#18181b" })).toEqual({
      color: "#ffffff",
      symbolColor: "#18181b",
    });
    expect(resolveTitleBarColors({ background: "#1a1a1e", foreground: "#ededf1" })).toEqual({
      color: "#1a1a1e",
      symbolColor: "#ededf1",
    });
  });

  it("任一颜色无法识别时整体回退，避免标题栏与顶栏出现异色边", () => {
    expect(resolveTitleBarColors({ background: "var(--bg)", foreground: "#18181b" })).toEqual(
      FALLBACK_TITLE_BAR_COLORS,
    );
    expect(resolveTitleBarColors({ background: "#ffffff", foreground: "" })).toEqual(
      FALLBACK_TITLE_BAR_COLORS,
    );
  });

  it("回退结果是副本，调用方修改不会污染兜底常量", () => {
    const colors = resolveTitleBarColors({ background: "oops", foreground: "oops" });
    colors.color = "#000000";
    expect(FALLBACK_TITLE_BAR_COLORS.color).toBe("#ffffff");
  });
});

describe("resolveTitleBarReserve", () => {
  it("用视口宽度减去标题栏可用区右边界得到按钮区宽度", () => {
    expect(resolveTitleBarReserve({ x: 0, width: 763 }, 900)).toBe(137);
    expect(resolveTitleBarReserve({ x: 0, width: 1783 }, 1920)).toBe(137);
  });

  it("未启用覆盖、矩形缺失或数值非法时返回 0", () => {
    expect(resolveTitleBarReserve({ x: 0, width: 0 }, 900)).toBe(0);
    expect(resolveTitleBarReserve(null, 900)).toBe(0);
    expect(resolveTitleBarReserve(undefined, 900)).toBe(0);
    expect(resolveTitleBarReserve({ x: Number.NaN, width: 763 }, 900)).toBe(0);
    expect(resolveTitleBarReserve({ x: 0, width: 763 }, 0)).toBe(0);
    expect(resolveTitleBarReserve({ x: 0, width: 1200 }, 900)).toBe(0);
  });
});

describe("resolveTitleBarHeight", () => {
  it("返回系统窗口标题栏覆盖区高度，并在未启用或非法矩形时返回 0", () => {
    expect(resolveTitleBarHeight({ y: 0, width: 763, height: 44 })).toBe(44);
    expect(resolveTitleBarHeight({ y: 2, width: 763, height: 43.2 })).toBe(46);
    expect(resolveTitleBarHeight({ y: 0, width: 0, height: 44 })).toBe(0);
    expect(resolveTitleBarHeight({ y: 0, width: 763, height: 0 })).toBe(0);
    expect(resolveTitleBarHeight(null)).toBe(0);
  });

  it("Mermaid 放大灯箱工具栏避让系统标题栏覆盖高度", () => {
    const css = readFileSync(resolve("packages/document-kit/src/styles.css"), "utf8");
    expect(css).toContain("--db-titlebar-height");
    expect(css).toContain("env(titlebar-area-height, 0px)");
  });
});

describe("readTitleBarColors", () => {
  it("系统按钮区域采用顶栏底色，避免在右上角留下色块", () => {
    const variables: Record<string, string> = { "--sidebar-bg": "#16161a", "--bg": "#1a1a1e", "--fg": "#ededf1" };
    expect(readTitleBarColors(name => variables[name] ?? "")).toEqual({ color: "#16161a", symbolColor: "#ededf1" });
  });

  it("从变量读取器取 --bg 与 --fg", () => {
    const variables: Record<string, string> = { "--bg": "#1a1a1e", "--fg": "#ededf1" };
    expect(readTitleBarColors(name => variables[name] ?? "")).toEqual({
      color: "#1a1a1e",
      symbolColor: "#ededf1",
    });
  });
});
