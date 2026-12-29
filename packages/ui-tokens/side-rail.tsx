import * as React from "react";

export const DEFAULT_SIDE_RAIL_WIDTH = 336;
const MIN = 256;
const MAX = 480;
const key = "dashbear.side-rail.width.v1";
const listeners = new Set<() => void>();
let sendToHost: ((width: number) => void) | undefined;

function readPreference() {
  try {
    const saved = Number(window.localStorage.getItem(key));
    if (Number.isFinite(saved) && saved >= MIN && saved <= MAX) return Math.round(saved);
  } catch { /* Storage can be unavailable inside a sandboxed plugin. */ }
  return DEFAULT_SIDE_RAIL_WIDTH;
}

let width = readPreference();
export const getSideRailWidth = () => width;

function paint() {
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--db-side-rail-width", width + "px");
  }
}

function update(value: number) {
  if (value === width) return false;
  width = value;
  paint();
  listeners.forEach(listener => listener());
  return true;
}

paint();
if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (!sendToHost && (event.key === key || event.key === null)) update(readPreference());
  });
}

/** Apply an authenticated host snapshot without echoing it or overwriting standalone settings. */
export function connectSideRail(value: unknown, send?: (width: number) => void) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < MIN || value > MAX) return;
  if (send) sendToHost = send;
  update(Math.round(value));
}

/** Host or standalone commit. Only the host persists embedded edits. */
export function setSideRailWidth(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < MIN || value > MAX) return;
  if (!update(Math.round(value))) return;
  if (sendToHost) {
    sendToHost(width);
    return;
  }
  try { window.localStorage.setItem(key, String(width)); } catch { /* Session-only preference. */ }
}

export function subscribeSideRail(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useSideRailWidth() {
  return React.useSyncExternalStore(subscribeSideRail, getSideRailWidth, () => DEFAULT_SIDE_RAIL_WIDTH);
}

function resize(value: number) {
  setSideRailWidth(Math.max(MIN, Math.min(MAX, value)));
}

/** Place inside the non-scrolling edge of a positioned rail. The rail owns narrow-screen layout. */
export function SideRailHandle({ edge = "left" }: { edge?: "left" | "right" }) {
  const current = useSideRailWidth();
  const drag = React.useRef<{ id: number; x: number; start: number } | null>(null);
  const direction = edge === "left" ? -1 : 1;
  return (
    <div className="db-side-rail-handle" data-edge={edge} role="separator" tabIndex={0}
      aria-label="侧栏宽度" aria-orientation="vertical" aria-valuemin={MIN} aria-valuemax={MAX}
      aria-valuenow={current} aria-valuetext={current + " 像素"}
      title="拖动调整侧栏宽度，双击恢复默认"
      onPointerDown={event => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, start: current };
      }}
      onPointerMove={event => {
        const origin = drag.current;
        if (!origin || origin.id !== event.pointerId) return;
        resize(origin.start + direction * (event.clientX - origin.x));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={event => {
        event.stopPropagation();
        resize(DEFAULT_SIDE_RAIL_WIDTH);
      }}
      onKeyDown={event => {
        const step = event.shiftKey ? 32 : 8;
        switch (event.key) {
          case "ArrowLeft": resize(current - direction * step); break;
          case "ArrowRight": resize(current + direction * step); break;
          case "Home": resize(MIN); break;
          case "End": resize(MAX); break;
          case "Enter": resize(DEFAULT_SIDE_RAIL_WIDTH); break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
