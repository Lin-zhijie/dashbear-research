/**
 * 窗口标题栏（Window Controls Overlay）配色解析。
 *
 * Windows 上窗口隐藏原生标题栏后，顶栏自己承担标题栏职责：系统只在右上角绘制
 * 最小化 / 最大化 / 关闭按钮，并按这里给出的颜色绘制该区域。这里只做纯计算，
 * 不依赖 React、DOM 或 Electron，便于单测。
 */

export interface TitleBarOverlayColors {
  /** 标题栏区域背景色，与应用顶栏表面（--sidebar-bg）保持一致 */
  color: string;
  /** 最小化 / 最大化 / 关闭按钮的符号色，取正文前景色（--fg） */
  symbolColor: string;
}

export interface TitleBarThemeTokens {
  background: string;
  foreground: string;
}

/** 主题变量无法识别时的兜底配色：与应用默认浅色主题的 --bg / --fg 一致。 */
export const FALLBACK_TITLE_BAR_COLORS: TitleBarOverlayColors = {
  color: "#ffffff",
  symbolColor: "#18181b",
};

const HEX_PATTERN = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const RGB_PATTERN = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i;

/** 把 CSS 颜色（#rgb / #rrggbb / rgb() / rgba()）规范成小写 #rrggbb；无法识别时返回 null。 */
export function normalizeHexColor(input: string | null | undefined): string | null {
  const value = (input ?? "").trim().toLowerCase();
  const hex = HEX_PATTERN.exec(value);
  if (hex) {
    const body = hex[0].slice(1);
    const full = body.length === 3 ? body.replace(/./g, ch => ch + ch) : body;
    return `#${full}`;
  }
  const rgb = RGB_PATTERN.exec(value);
  if (!rgb) return null;
  const channels = [rgb[1], rgb[2], rgb[3]].map(Number);
  if (channels.some(channel => !Number.isInteger(channel) || channel < 0 || channel > 255)) return null;
  return `#${channels.map(channel => channel.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * 把主题变量解析成标题栏配色。
 * 任一颜色无法识别时整体回退到兜底配色：只回退一半会让标题栏与顶栏出现异色边。
 */
export function resolveTitleBarColors(
  tokens: TitleBarThemeTokens,
  fallback: TitleBarOverlayColors = FALLBACK_TITLE_BAR_COLORS,
): TitleBarOverlayColors {
  const color = normalizeHexColor(tokens.background);
  const symbolColor = normalizeHexColor(tokens.foreground);
  if (!color || !symbolColor) return { ...fallback };
  return { color, symbolColor };
}

/** Window Controls Overlay 提供的标题栏可用区矩形（仅在启用标题栏覆盖时存在）。 */
export interface WindowControlsOverlayLike {
  getTitlebarAreaRect?: () => { x: number; y: number; width: number; height: number };
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/**
 * 计算顶栏右侧需要为系统窗口按钮让出的宽度（像素）。
 * titlebar-area-width 是「标题栏可用区」宽度而不是按钮区宽度，所以按钮区宽度要用
 * 视口宽度减去可用区右边界得到；未启用覆盖或矩形不可用时返回 0。
 */
export function resolveTitleBarReserve(
  rect: { x: number; width: number } | null | undefined,
  viewportWidth: number,
): number {
  if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.width) || rect.width <= 0) return 0;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return 0;
  const reserve = viewportWidth - rect.x - rect.width;
  return reserve > 0 ? Math.round(reserve) : 0;
}

/**
 * 计算全屏弹层（如 Mermaid 放大灯箱）顶部需要为系统窗口控制按钮让出的高度（像素）。
 * 仅在标题栏覆盖激活（存在有效可用区高度）时返回向上取整的高度，否则返回 0。
 */
export function resolveTitleBarHeight(
  rect: { y?: number; width: number; height: number } | null | undefined,
): number {
  if (!rect || !Number.isFinite(rect.width) || rect.width <= 0) return 0;
  if (!Number.isFinite(rect.height) || rect.height <= 0) return 0;
  const top = Number.isFinite(rect.y) && (rect.y as number) > 0 ? (rect.y as number) : 0;
  return Math.ceil(top + rect.height);
}

/** 用给定的变量读取器（通常是 getComputedStyle(...).getPropertyValue）解析当前主题的标题栏配色。 */
export function readTitleBarColors(readVariable: (name: string) => string): TitleBarOverlayColors {
  return resolveTitleBarColors({
    background: readVariable("--sidebar-bg").trim() || readVariable("--bg"),
    foreground: readVariable("--fg"),
  });
}
