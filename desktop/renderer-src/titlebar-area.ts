import { resolveTitleBarHeight, resolveTitleBarReserve, type WindowControlsOverlayLike } from "./titlebar-theme.js";

// 窗口可处于不同的缩放比例。独立窗将尺寸写在自己的外壳上，避免主题同步覆盖测量值。
export function watchTitleBarArea(view: Window, host: HTMLElement = view.document.documentElement) {
  const overlay = (view.navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike })
    .windowControlsOverlay;
  const apply = () => {
    const rect = overlay?.getTitlebarAreaRect?.();
    const reserve = resolveTitleBarReserve(rect, view.innerWidth);
    const height = resolveTitleBarHeight(rect);
    // 首帧几何信息可能尚未到达，此时先沿用主窗的预留值。
    if (!height && host !== view.document.documentElement) return;
    host.style.setProperty("--db-titlebar-reserve", reserve + "px");
    host.style.setProperty("--db-titlebar-height", height + "px");
  };
  apply();
  overlay?.addEventListener?.("geometrychange", apply);
  view.addEventListener("resize", apply);
  return () => {
    overlay?.removeEventListener?.("geometrychange", apply);
    view.removeEventListener("resize", apply);
  };
}
