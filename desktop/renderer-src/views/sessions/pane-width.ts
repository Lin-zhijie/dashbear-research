import { useLayoutEffect, useRef, useState } from "react";

const KEY = "dashbear.sessionPane.width.v3";
const LEGACY = "dashbear.sessionPane.width";

export function fitPane(available: number, fraction?: number) {
  // Match the single-pane breakpoint. Only the workbench and its divider
  // determine width. A tool, a comparison, or a preview never changes it.
  if (available < 700) return { min: available, max: available, width: available };
  const min = 320;
  const max = Math.min(Math.floor(available * 0.74), available - 325);
  const ratio = fraction && fraction > 0 && fraction < 1 ? fraction : 2 / 3;
  return { min, max, width: Math.max(min, Math.min(max, Math.round(available * ratio))) };
}

export function savedFraction(storage: Storage) {
  const raw = storage.getItem(KEY);
  if (raw !== null) return raw === "auto" ? undefined : Number(raw) || undefined;
  // Only manual resizes wrote v2 values. Adopt an unambiguous choice, never
  // pick a preference according to which page happened to open first.
  const previous = new Set<number>();
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(LEGACY + ".v2.")) continue;
    const n = Number(storage.getItem(key));
    if (n > 0 && n <= 0.74) previous.add(n);
  }
  if (previous.size === 1) return previous.values().next().value;
  const percent = Number(storage.getItem(LEGACY));
  return percent >= 25 && percent <= 74 ? percent / 100 : undefined;
}

export function usePaneWidth(open: boolean) {
  const separator = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(0);
  const [fraction, setFraction] = useState<number>();
  useLayoutEffect(() => {
    if (!open) return;
    try {
      const saved = savedFraction(localStorage);
      setFraction(saved);
      if (localStorage.getItem(KEY) === null) localStorage.setItem(KEY, String(saved ?? "auto"));
    } catch { /* Keep the in-memory choice when storage is unavailable. */ }
    let observer: ResizeObserver | undefined;
    const attach = () => {
      observer?.disconnect();
      const host = separator.current?.closest<HTMLElement>(".bc");
      if (!host) return;
      const measure = () => { if (host.clientWidth) setAvailable(host.clientWidth); };
      measure();
      const view = host.ownerDocument.defaultView ?? window;
      observer = new view.ResizeObserver(measure);
      observer.observe(host);
    };
    // 外层 portal 在子级布局 effect 之后才接入文档。
    const ready = requestAnimationFrame(attach);
    window.addEventListener("db-workspace-moved", attach);
    return () => {
      cancelAnimationFrame(ready);
      window.removeEventListener("db-workspace-moved", attach);
      observer?.disconnect();
    };
  }, [open]);

  const size = fitPane(available, fraction);
  const resize = (pixels?: number) => {
    if (available < 700) return;
    const next = pixels == null ? undefined : Math.min(size.max, Math.max(size.min, pixels)) / available;
    setFraction(next);
    try { localStorage.setItem(KEY, String(next ?? "auto")); }
    catch { /* A private session can still resize the current pane. */ }
  };
  return { ...size, separator, resize };
}
