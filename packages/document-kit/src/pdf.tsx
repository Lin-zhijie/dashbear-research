/// <reference types="vite/client" />
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getDocument, PDFWorker, TextLayer, type PDFDocumentProxy } from "pdfjs-dist";
import WorkerPort from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import { SideRailHandle } from "@dashbear/ui-tokens/side-rail";
import "@dashbear/ui-tokens/side-rail.css";
import "./pdf.css";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.15;
// Base the drawer on the space left to the reader, after any host sidebars.
const OUTLINE_OVERLAY_WIDTH = 780;
const MAX_PRELOAD_OUTLINE_PAGES = 400;

type View = { doc: PDFDocumentProxy; ratio: number };

type RawOutlineNode = {
  title: string;
  dest: string | unknown[] | null;
  url?: string | null;
  items?: RawOutlineNode[];
};

type OutlineNode = {
  id: string;
  title: string;
  dest: string | unknown[] | null;
  url?: string | null;
  items: OutlineNode[];
};

type ZoomAnchor = {
  ratioX: number;
  ratioY: number;
  offsetX: number;
  offsetY: number;
};

function normalizeOutline(items: RawOutlineNode[] | null | undefined, prefix = "o"): OutlineNode[] {
  if (!Array.isArray(items) || !items.length) return [];
  const result: OutlineNode[] = [];
  items.forEach((raw, idx) => {
    const title = typeof raw?.title === "string" ? raw.title.replace(/\s+/g, " ").trim() : "";
    const id = `${prefix}-${idx}`;
    const children = normalizeOutline(raw?.items, id);
    if (!title && !children.length) return;
    result.push({
      id,
      title: title || "未命名章节",
      dest: raw?.dest ?? null,
      url: raw?.url ?? null,
      items: children,
    });
  });
  return result;
}

function flattenOutline(nodes: OutlineNode[], out: OutlineNode[] = []): OutlineNode[] {
  for (const node of nodes) {
    out.push(node);
    if (node.items.length) flattenOutline(node.items, out);
  }
  return out;
}

async function resolveDestTarget(
  doc: PDFDocumentProxy,
  dest: string | unknown[] | null,
): Promise<{ page: number; topRatio?: number } | null> {
  if (!dest) return null;
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const ref = explicit[0];
    let pageIndex = -1;
    if (typeof ref === "number" && Number.isInteger(ref)) {
      pageIndex = ref;
    } else if (ref && typeof ref === "object") {
      pageIndex = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
    }
    if (pageIndex < 0 || pageIndex >= doc.numPages) return null;
    const page = pageIndex + 1;
    const modeObj = explicit[1] as { name?: string } | undefined;
    const mode = modeObj?.name;
    let pdfTop: number | undefined;
    if (mode === "XYZ" && typeof explicit[3] === "number" && Number.isFinite(explicit[3])) {
      pdfTop = explicit[3];
    } else if ((mode === "FitH" || mode === "FitBH") && typeof explicit[2] === "number" && Number.isFinite(explicit[2])) {
      pdfTop = explicit[2];
    }
    if (pdfTop !== undefined) {
      try {
        const pdfPage = await doc.getPage(page);
        const vp = pdfPage.getViewport({ scale: 1 });
        const [, viewY] = vp.convertToViewportPoint(0, pdfTop);
        if (Number.isFinite(viewY) && vp.height > 0) {
          const topRatio = Math.max(0, Math.min(0.95, viewY / vp.height));
          return { page, topRatio };
        }
      } catch {
        // 退回页顶跳转
      }
    }
    return { page };
  } catch {
    return null;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true'], .cm-editor, .ld-editor")) {
    return true;
  }
  return false;
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

function Page({ view, number, width, renderWidth, active }: {
  view: View;
  number: number;
  width: number;
  renderWidth: number;
  active: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [ratio, setRatio] = useState(view.ratio);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = container.current!;
    const observer = new IntersectionObserver(entries => {
      setNear(entries.at(-1)?.isIntersecting ?? false);
    }, { root: node.parentElement, rootMargin: "500px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!near || !active || !renderWidth) return;
    const node = container.current!;
    let live = true;
    let cancel: (() => void) | undefined;
    const canvas = document.createElement("canvas");
    const layer = document.createElement("div");
    layer.className = "textLayer";
    setFailed(false);
    void view.doc.getPage(number).then(async page => {
      if (!live) return;
      const base = page.getViewport({ scale: 1 });
      const scale = renderWidth / base.width;
      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12_000_000 / (renderWidth * viewport.height)));
      setRatio(base.height / base.width);
      node.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
      canvas.width = Math.round(renderWidth * dpr);
      canvas.height = Math.round(viewport.height * dpr);
      const paint = page.render({ canvas, viewport, transform: [dpr, 0, 0, dpr, 0, 0] });
      const text = new TextLayer({ textContentSource: page.streamTextContent(), viewport, container: layer });
      cancel = () => { paint.cancel(); text.cancel(); };
      node.append(canvas, layer);
      await Promise.all([paint.promise, text.render()]);
    }).catch(() => { if (live) setFailed(true); });
    return () => {
      live = false;
      cancel?.();
      canvas.remove();
      layer.remove();
      canvas.width = canvas.height = 0;
    };
  }, [near, active, view, number, renderWidth]);
  return <div className="db-pdf-page" ref={container} data-pdf-page={number}
    style={{ width, height: Math.round(width * ratio) }}>
    {failed && <span className="db-pdf-wait">本页解析失败，可切换到原生阅读器。</span>}
  </div>;
}

function pageIndexAt(container: HTMLElement, y: number) {
  let first = 0, last = container.children.length - 1;
  while (first < last) {
    const mid = Math.ceil((first + last) / 2);
    if ((container.children[mid] as HTMLElement).offsetTop <= y) first = mid;
    else last = mid - 1;
  }
  return first;
}

function OutlineTree({
  nodes,
  depth,
  pages,
  activeId,
  collapsed,
  onToggle,
  onSelect,
}: {
  nodes: OutlineNode[];
  depth: number;
  pages: Record<string, number>;
  activeId: string | null;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  onSelect: (node: OutlineNode) => void;
}) {
  return (
    <ul className="db-pdf-outline-list" role={depth === 0 ? "tree" : "group"}>
      {nodes.map((node) => {
        const hasChildren = node.items.length > 0;
        const isCollapsed = collapsed.has(node.id);
        const pageNum = pages[node.id];
        const isActive = activeId === node.id;
        return (
          <li key={node.id} role="treeitem" aria-expanded={hasChildren ? !isCollapsed : undefined}>
            <div
              className={`db-pdf-outline-row${isActive ? " is-active" : ""}`}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className="db-pdf-outline-caret"
                  aria-label={isCollapsed ? "展开子目录" : "收起子目录"}
                  onClick={() => onToggle(node.id)}
                >
                  {isCollapsed ? "▸" : "▾"}
                </button>
              ) : (
                <span className="db-pdf-outline-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="db-pdf-outline-item"
                title={pageNum ? `${node.title} (第 ${pageNum} 页)` : node.title}
                onClick={() => onSelect(node)}
              >
                <span className="db-pdf-outline-title">{node.title}</span>
                {pageNum !== undefined && <span className="db-pdf-outline-page">{pageNum}</span>}
              </button>
            </div>
            {hasChildren && !isCollapsed && (
              <OutlineTree
                nodes={node.items}
                depth={depth + 1}
                pages={pages}
                activeId={activeId}
                collapsed={collapsed}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function PdfView({
  src,
  title,
  active = true,
  initialPage,
  initialScrollTop,
  initialZoom,
  onPageChange,
  onScrollChange,
  onZoomChange,
  onPageError,
}: {
  src: string;
  title: string;
  active?: boolean;
  initialPage?: number;
  initialScrollTop?: number;
  initialZoom?: number;
  onPageChange?: (page: number) => void;
  onScrollChange?: (scrollTop: number) => void;
  onZoomChange?: (zoom: number) => void;
  onPageError?: (message: string) => void;
}) {
  const [view, setView] = useState<View>();
  const external = /^https?:/i.test(src) && new URL(src).origin !== location.origin;
  const [native, setNative] = useState(external);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(1);
  const [input, setInput] = useState("1");
  const [zoom, setZoom] = useState(() => (typeof initialZoom === "number" && Number.isFinite(initialZoom) ? clampZoom(initialZoom) : 1));
  const [fit, setFit] = useState(0);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [renderWidth, setRenderWidth] = useState(0);
  const [outline, setOutline] = useState<OutlineNode[]>([]);
  const [outlinePages, setOutlinePages] = useState<Record<string, number>>({});
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(() => new Set());
  const bodyRef = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLElement>(null);
  const editing = useRef(false);
  const hoveredRef = useRef(false);
  const zoomRef = useRef(zoom);
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null);
  const outlineId = React.useId();
  const outlineButton = useRef<HTMLButtonElement>(null);
  const resizeAnchor = useRef<{ page: HTMLElement; fraction: number } | null>(null);
  const lastScrollTopRef = useRef(typeof initialScrollTop === "number" && initialScrollTop > 0 ? initialScrollTop : 0);
  const scrollCbRef = useRef(onScrollChange);
  scrollCbRef.current = onScrollChange;
  const zoomCbRef = useRef(onZoomChange);
  zoomCbRef.current = onZoomChange;
  zoomRef.current = zoom;

  const pageWidth = fit ? Math.round(fit * zoom) : 0;

  // 缩放防抖：布局尺寸实时变化，高清重绘在停手 120ms 后执行，首次加载 0ms 立即渲染
  useEffect(() => {
    if (!pageWidth) {
      setRenderWidth(0);
      return;
    }
    if (!renderWidth) {
      setRenderWidth(pageWidth);
      return;
    }
    if (renderWidth === pageWidth) return;
    const timer = window.setTimeout(() => setRenderWidth(pageWidth), 120);
    return () => window.clearTimeout(timer);
  }, [pageWidth, renderWidth]);

  useEffect(() => {
    if (native || error) return;
    const el = scroll.current;
    const body = bodyRef.current;
    if (!el || !body) return;
    const measure = () => {
      const width = el.clientWidth;
      if (width) {
        const nextFit = Math.max(150, width - 24);
        // Pages have fixed vertical gaps. Remember a point inside a particular
        // page so a change in column width cannot move a long article by pages.
        if (nextFit !== fit && fit && el.scrollTop > 0 && !zoomAnchorRef.current) {
          const page = el.children[pageIndexAt(el, el.scrollTop + 10)] as HTMLElement | undefined;
          if (page?.offsetHeight) resizeAnchor.current = {
            page, fraction: (el.scrollTop + 10 - page.offsetTop) / page.offsetHeight,
          };
        }
        setFit(nextFit);
      }
      if (body.clientWidth) setBodyWidth(body.clientWidth);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    resize.observe(body);
    return () => resize.disconnect();
  }, [native, error, fit]);

  useLayoutEffect(() => {
    const anchor = resizeAnchor.current;
    resizeAnchor.current = null;
    const el = scroll.current;
    if (!el || !anchor || anchor.page.parentElement !== el || zoomAnchorRef.current) return;
    el.scrollTop = anchor.page.offsetTop + anchor.page.offsetHeight * anchor.fraction - 10;
    lastScrollTopRef.current = el.scrollTop;
  }, [fit]);

  useEffect(() => {
    if (native || error) return;
    let live = true;
    const stop = new AbortController();
    let port: Worker | undefined;
    let worker: PDFWorker | undefined;
    const base = new URL("./pdfjs/", document.baseURI).href;
    let task: ReturnType<typeof getDocument> | undefined;
    setOutline([]);
    setOutlinePages({});
    setOutlineOpen(false);
    setCollapsedNodes(new Set());
    async function open() {
      const response = await fetch(src, { signal: stop.signal });
      if (!response.ok) throw Error("PDF " + response.status);
      const data = await response.arrayBuffer();
      if (!live) return;
      port = new WorkerPort();
      worker = PDFWorker.create({ port });
      task = getDocument({ data, worker, cMapUrl: base + "cmaps/", standardFontDataUrl: base + "standard_fonts/",
        wasmUrl: base + "wasm/", iccUrl: base + "iccs/", useWorkerFetch: false });
      const doc = await task.promise;
      const first = (await doc.getPage(1)).getViewport({ scale: 1 });
      if (!live) return;
      setView({ doc, ratio: first.height / first.width });
      // 异步读取内置目录书签，不阻塞正文首屏渲染
      void doc.getOutline().then(async (rawOutline) => {
        if (!live) return;
        const normalized = normalizeOutline(rawOutline as RawOutlineNode[] | null);
        setOutline(normalized);
        if (!normalized.length) return;
        // 默认展开前 2 级，深层收起保持清晰
        const defaultCollapsed = new Set<string>();
        const walkDepth = (nodes: OutlineNode[], depth: number) => {
          for (const n of nodes) {
            if (depth >= 2 && n.items.length) defaultCollapsed.add(n.id);
            if (n.items.length) walkDepth(n.items, depth + 1);
          }
        };
        walkDepth(normalized, 0);
        setCollapsedNodes(defaultCollapsed);
        // 后台温和解析目录项页码
        const flat = flattenOutline(normalized).slice(0, MAX_PRELOAD_OUTLINE_PAGES);
        const resolved: Record<string, number> = {};
        let dirtyCount = 0;
        for (const item of flat) {
          if (!live) return;
          if (!item.dest) continue;
          const target = await resolveDestTarget(doc, item.dest);
          if (target) {
            resolved[item.id] = target.page;
            dirtyCount++;
            if (dirtyCount % 24 === 0 && live) {
              setOutlinePages((prev) => ({ ...prev, ...resolved }));
            }
          }
        }
        if (live && dirtyCount > 0) {
          setOutlinePages((prev) => ({ ...prev, ...resolved }));
        }
      }).catch(() => {});
    }
    void open().catch(() => { if (live) setError(true); });
    return () => {
      live = false;
      stop.abort();
      void Promise.resolve(task?.destroy()).catch(() => {}).finally(() => { worker?.destroy(); port?.terminate(); });
    };
  }, [src, native, error]);

  const jump = useCallback((n: number, topRatio?: number) => {
    if (!view || !fit || !scroll.current) return;
    const target = Math.max(1, Math.min(view.doc.numPages, Math.round(n) || page));
    const el = scroll.current;
    const child = el.children[target - 1] as HTMLElement | undefined;
    if (!child) return;
    const extra = topRatio && topRatio > 0 ? Math.round(child.offsetHeight * topRatio) : 0;
    const nextTop = Math.max(0, child.offsetTop - 10 + extra);
    el.scrollTop = nextTop;
    lastScrollTopRef.current = nextTop;
    scrollCbRef.current?.(nextTop);
    setPage(target);
    setInput(String(target));
  }, [view, fit, page]);

  const [restored, setRestored] = useState(false);
  const report = useRef(onPageError);
  report.current = onPageError;
  useEffect(() => {
    if (error) report.current?.("PDF 无法读取，请检查文件是否可用。");
  }, [error]);
  useLayoutEffect(() => {
    if (native || !view || !fit || restored) return;
    setRestored(true);
    if (initialPage !== undefined && (!Number.isInteger(initialPage) || initialPage < 1 || initialPage > view.doc.numPages)) {
      report.current?.("PDF 共 " + view.doc.numPages + " 页，无法定位到第 " + initialPage + " 页。");
    }
    const el = scroll.current;
    if (typeof initialScrollTop === "number" && initialScrollTop > 0 && el) {
      el.scrollTop = initialScrollTop;
      lastScrollTopRef.current = initialScrollTop;
      const nextPage = pageIndexAt(el, el.scrollTop + el.clientHeight * .35) + 1;
      setPage(nextPage);
      setInput(String(nextPage));
    } else if (initialPage && initialPage > 1) {
      jump(initialPage);
    }
  }, [native, view, fit, initialPage, initialScrollTop, restored, jump]);
  // 从 display:none 恢复可见时，还原被浏览器重置的滚动位置
  useLayoutEffect(() => {
    if (!active || native || !view || !restored || !scroll.current) return;
    if (lastScrollTopRef.current > 0 && Math.abs(scroll.current.scrollTop - lastScrollTopRef.current) > 2) {
      scroll.current.scrollTop = lastScrollTopRef.current;
    }
  }, [active, native, view, restored]);
  useEffect(() => {
    if (view && restored && !native) onPageChange?.(page);
  }, [page, view, native, onPageChange, restored]);

  // 缩放后在同帧恢复锚点位置，视线所在段落不跳动
  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const el = scroll.current;
    if (!anchor || !el) return;
    zoomAnchorRef.current = null;
    el.scrollTop = Math.max(0, anchor.ratioY * el.scrollHeight - anchor.offsetY);
    el.scrollLeft = Math.max(0, anchor.ratioX * el.scrollWidth - anchor.offsetX);
  }, [zoom, fit]);

  const applyZoom = useCallback((nextValue: number, pointer?: { x: number; y: number }) => {
    const clamped = clampZoom(nextValue);
    if (clamped === zoomRef.current) return;
    const el = scroll.current;
    if (el && el.scrollHeight > 0) {
      const offsetX = pointer ? pointer.x : el.clientWidth * 0.5;
      const offsetY = pointer ? pointer.y : el.clientHeight * 0.35;
      zoomAnchorRef.current = {
        ratioX: (el.scrollLeft + offsetX) / Math.max(1, el.scrollWidth),
        ratioY: (el.scrollTop + offsetY) / Math.max(1, el.scrollHeight),
        offsetX,
        offsetY,
      };
    }
    zoomRef.current = clamped;
    setZoom(clamped);
    zoomCbRef.current?.(clamped);
  }, []);

  // Ctrl/Cmd + 滚轮（含触控板捏合）缩放
  useEffect(() => {
    if (native || error) return;
    const el = scroll.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const rect = el.getBoundingClientRect();
      const pointer = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const cur = zoomRef.current;
      const next = Math.abs(e.deltaY) >= 40
        ? cur + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP)
        : cur * Math.exp(-e.deltaY * 0.01);
      applyZoom(next, pointer);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [native, error, applyZoom]);

  // Ctrl/Cmd + =/+/-/0 快捷键缩放
  useEffect(() => {
    if (!active || native || error) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey) return;
      if (e.key !== "=" && e.key !== "+" && e.key !== "-" && e.key !== "_" && e.key !== "0") return;
      const body = bodyRef.current;
      const pdfRoot = body?.parentElement;
      if (!pdfRoot) return;
      const inside = e.target instanceof Node && pdfRoot.contains(e.target);
      if (!inside && (!hoveredRef.current || isEditableTarget(e.target))) return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "=" || e.key === "+") applyZoom(zoomRef.current + ZOOM_STEP);
      else if (e.key === "-" || e.key === "_") applyZoom(zoomRef.current - ZOOM_STEP);
      else applyZoom(1);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, native, error, applyZoom]);

  const flatOutline = useMemo(() => flattenOutline(outline), [outline]);
  const activeOutlineId = useMemo(() => {
    let matched: string | null = null;
    for (const item of flatOutline) {
      const p = outlinePages[item.id];
      if (p !== undefined && p <= page) matched = item.id;
    }
    return matched;
  }, [flatOutline, outlinePages, page]);

  useEffect(() => {
    if (!outlineOpen || !activeOutlineId || !outlineRef.current) return;
    outlineRef.current.querySelector(".db-pdf-outline-row.is-active")?.scrollIntoView({ block: "nearest" });
  }, [outlineOpen, activeOutlineId]);

  const hasOutline = outline.length > 0;
  const overlayOutline = bodyWidth < OUTLINE_OVERLAY_WIDTH;
  const closeOutline = useCallback(() => {
    setOutlineOpen(false);
    outlineButton.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!outlineOpen) return;
    const rail = outlineRef.current;
    const current = rail?.querySelector<HTMLButtonElement>(".is-active .db-pdf-outline-item");
    (current ?? rail?.querySelector<HTMLButtonElement>(".db-pdf-outline-item"))?.focus({ preventScroll: true });
  }, [outlineOpen]);

  const onEscape = (event: React.KeyboardEvent) => {
    if (outlineOpen && event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      closeOutline();
    }
  };

  const handleToggleNode = useCallback((id: string) => {
    setCollapsedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSelectOutline = useCallback(async (node: OutlineNode) => {
    if (!view) return;
    const target = await resolveDestTarget(view.doc, node.dest);
    if (target) {
      setOutlinePages((prev) => (prev[node.id] === target.page ? prev : { ...prev, [node.id]: target.page }));
      jump(target.page, target.topRatio);
      if (overlayOutline) closeOutline();
    }
  }, [view, jump, overlayOutline, closeOutline]);

  if (error) return <div className="db-pdf-recovery" role="alert" data-no-annotation="">
    <span>PDF 无法读取，请检查文件是否可用。</span>
    <button type="button" className="db-btn" onClick={() => setError(false)}>重试</button>
    <button type="button" className="db-btn" onClick={() => { setError(false); setNative(true); }}>使用原生预览</button>
  </div>;
  if (native) return <>
    {!external && <div className="db-pdf-tools" data-no-annotation="">
      <button onClick={() => {
        setView(undefined); setPage(1); setInput("1"); setError(false); setNative(false);
      }}>返回文字阅读</button>
    </div>}
    <iframe src={src} title={title} />
  </>;
  return <>
    <div className="db-pdf-tools" data-no-annotation="" onKeyDown={onEscape}>
      <button disabled={page <= 1} onClick={() => jump(page - 1)} title="上一页">‹</button>
      <input aria-label="PDF 页码" inputMode="numeric" value={input} onFocus={() => { editing.current = true; }}
        onChange={event => setInput(event.target.value)} onBlur={() => { editing.current = false; jump(Number(input)); }}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      <span>/ {view?.doc.numPages ?? "…"}</span>
      <button disabled={!view || !fit || page >= view.doc.numPages} onClick={() => jump(page + 1)} title="下一页">›</button>
      <span className="db-pdf-sep" aria-hidden="true" />
      <button onClick={() => applyZoom(zoomRef.current - ZOOM_STEP)} title="缩小 (Ctrl + - / Ctrl + 滚轮)">−</button>
      <button onClick={() => applyZoom(1)} title="适应宽度 (Ctrl + 0)">{zoom === 1 ? "适宽" : Math.round(zoom * 100) + "%"}</button>
      <button onClick={() => applyZoom(zoomRef.current + ZOOM_STEP)} title="放大 (Ctrl + + / Ctrl + 滚轮)">+</button>
      <span className="db-pdf-reader-actions">
        <button title="使用原生阅读器查看、打印或下载" onClick={() => setNative(true)}>原生</button>
        <span className="db-pdf-sep" aria-hidden="true" />
        <button
          ref={outlineButton}
          type="button"
          className={outlineOpen ? "is-active" : undefined}
          data-pdf-outline-toggle=""
          aria-expanded={outlineOpen}
          aria-controls={outlineOpen ? outlineId : undefined}
          disabled={!hasOutline}
          title={hasOutline ? (outlineOpen ? "收起文档目录" : "展开文档目录") : "此 PDF 无内置目录"}
          onClick={() => setOutlineOpen(open => !open)}
        >
          目录
        </button>
      </span>
    </div>
    <div
      className={`db-pdf-body${overlayOutline ? " is-outline-overlay" : ""}`}
      ref={bodyRef}
      onKeyDown={onEscape}
      onPointerEnter={() => { hoveredRef.current = true; }}
      onPointerLeave={() => { hoveredRef.current = false; }}
    >
      <div className="db-pdf-pages" ref={scroll} tabIndex={-1}
        onPointerDown={() => { if (outlineOpen && overlayOutline) setOutlineOpen(false); }}
        onScroll={e => {
          const el = e.currentTarget;
          if (!view || !restored || el.clientHeight === 0) return;
          lastScrollTopRef.current = el.scrollTop;
          scrollCbRef.current?.(el.scrollTop);
          const nextPage = pageIndexAt(el, el.scrollTop + el.clientHeight * .35) + 1;
          if (nextPage !== page) {
            setPage(nextPage);
            if (!editing.current) setInput(String(nextPage));
          }
        }}>
        {view && pageWidth ? Array.from({ length: view.doc.numPages }, (_, i) =>
          <Page key={i} view={view} number={i + 1} width={pageWidth} renderWidth={renderWidth || pageWidth} active={active} />)
          : <div className="db-pdf-wait">正在读取 PDF…</div>}
      </div>
      {outlineOpen && hasOutline && (
        <aside
          id={outlineId}
          ref={outlineRef}
          className="db-pdf-outline"
          data-no-annotation=""
          data-testid="pdf-outline"
          aria-label="PDF 目录"
        >
          <SideRailHandle />
          <div className="db-pdf-outline-head">
            <span>目录</span>
            <button type="button" aria-label="关闭目录" title="收起目录" onClick={closeOutline}>×</button>
          </div>
          <nav className="db-pdf-outline-scroll">
            <OutlineTree
              nodes={outline}
              depth={0}
              pages={outlinePages}
              activeId={activeOutlineId}
              collapsed={collapsedNodes}
              onToggle={handleToggleNode}
              onSelect={(node) => void handleSelectOutline(node)}
            />
          </nav>
        </aside>
      )}
    </div>
  </>;
}
