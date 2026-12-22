/// <reference types="vite/client" />
import React, { useEffect, useRef, useState } from "react";
import { getDocument, PDFWorker, TextLayer, type PDFDocumentProxy } from "pdfjs-dist";
import WorkerPort from "pdfjs-dist/build/pdf.worker.min.mjs?worker&inline";
import "./pdf.css";

type View = { doc: PDFDocumentProxy; ratio: number };
function Page({ view, number, width, active }: { view: View; number: number; width: number; active: boolean }) {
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
    if (!near || !active || !width) return;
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
      const scale = width / base.width;
      const viewport = page.getViewport({ scale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12_000_000 / (width * viewport.height)));
      setRatio(base.height / base.width);
      node.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
      canvas.width = Math.round(width * dpr);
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
  }, [near, active, view, number, width]);
  return <div className="db-pdf-page" ref={container} data-pdf-page={number}
    style={{width, height: Math.round(width * ratio)}}>
    {failed && <span className="db-pdf-wait">本页解析失败，可切换到原生阅读器。</span>}
  </div>;
}

export default function PdfView({ src, title, active = true, initialPage, onPageChange, onPageError }: {
  src: string; title: string; active?: boolean; initialPage?: number; onPageChange?: (page: number) => void; onPageError?: (message: string) => void;
}) {
  const [view, setView] = useState<View>();
  const external = /^https?:/i.test(src) && new URL(src).origin !== location.origin;
  const [native, setNative] = useState(external);
  const [error, setError] = useState(false);
  const [page, setPage] = useState(1);
  const [input, setInput] = useState("1");
  const [zoom, setZoom] = useState(1);
  const [fit, setFit] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const editing = useRef(false);
  useEffect(() => {
    if (native || error) return;
    const el = scroll.current!;
    const measure = () => {
      if (el.clientWidth) setFit(Math.max(150, el.clientWidth - 24));
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    return () => resize.disconnect();
  }, [native, error]);
  useEffect(() => {
    if (native || error) return;
    let live = true;
    const stop = new AbortController();
    let port: Worker | undefined;
    let worker: PDFWorker | undefined;
    const base = new URL("./pdfjs/", document.baseURI).href;
    let task: ReturnType<typeof getDocument> | undefined;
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
      if (live) setView({ doc, ratio: first.height / first.width });
    }
    void open().catch(() => { if (live) setError(true); });
    return () => {
      live = false;
      stop.abort();
      void Promise.resolve(task?.destroy()).catch(() => {}).finally(() => { worker?.destroy(); port?.terminate(); });
    };
  }, [src, native, error]);
  function jump(n: number) {
    if (!view || !fit || !scroll.current) return;
    const target = Math.max(1, Math.min(view.doc.numPages, Math.round(n) || page));
    const el = scroll.current!;
    const child = el.children[target - 1] as HTMLElement;
    if (!child) return;
    el.scrollTop = child.offsetTop - 10;
    setPage(target);
    setInput(String(target));
  }
  const [restored, setRestored] = useState(false);
  const report = useRef(onPageError);
  report.current = onPageError;
  useEffect(() => {
    if (error) report.current?.("PDF 无法读取，请检查文件是否可用。");
  }, [error]);
  React.useLayoutEffect(() => {
    if (native || !view || !fit || restored) return;
    setRestored(true);
    if (initialPage !== undefined && (!Number.isInteger(initialPage) || initialPage < 1 || initialPage > view.doc.numPages)) {
      report.current?.("PDF 共 " + view.doc.numPages + " 页，无法定位到第 " + initialPage + " 页。");
    }
    if (initialPage && initialPage > 1) jump(initialPage);
  }, [native, view, fit, initialPage, restored]);
  useEffect(() => {
    if (view && restored && !native) onPageChange?.(page);
  }, [page, view, native, onPageChange, restored]);
  function changeZoom(value: number) {
    setZoom(Math.min(3, Math.max(.5, value)));
    requestAnimationFrame(() => { if (scroll.current) jump(page); });
  }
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
    <div className="db-pdf-tools" data-no-annotation="">
      <button disabled={page <= 1} onClick={() => jump(page - 1)} title="上一页">‹</button>
      <input aria-label="PDF 页码" inputMode="numeric" value={input} onFocus={() => { editing.current = true; }}
        onChange={event => setInput(event.target.value)} onBlur={() => { editing.current = false; jump(Number(input)); }}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} />
      <span>/ {view?.doc.numPages ?? "…"}</span>
      <button disabled={!view || !fit || page >= view.doc.numPages} onClick={() => jump(page + 1)} title="下一页">›</button>
      <button onClick={() => changeZoom(zoom - .15)} title="缩小">−</button>
      <button onClick={() => changeZoom(1)} title="适应宽度">{zoom === 1 ? "适宽" : Math.round(zoom * 100) + "%"}</button>
      <button onClick={() => changeZoom(zoom + .15)} title="放大">+</button>
      <button title="使用原生阅读器查看、打印或下载" onClick={() => setNative(true)}>原生</button>
    </div>
    <div className="db-pdf-pages" ref={scroll} onScroll={e => {
      const el = e.currentTarget;
      if (!view) return;
      let left = 0, right = el.children.length - 1;
      while (left < right) {
        const mid = Math.ceil((left + right) / 2);
        if ((el.children[mid] as HTMLElement).offsetTop <= el.scrollTop + el.clientHeight * .35) left = mid;
        else right = mid - 1;
      }
      if (left + 1 !== page) {
        setPage(left + 1);
        if (!editing.current) setInput(String(left + 1));
      }
    }}>
      {view && fit ? Array.from({ length: view.doc.numPages }, (_, i) =>
        <Page key={i} view={view} number={i+1} width={Math.round(fit * zoom)} active={active} />)
        : <div className="db-pdf-wait">正在读取 PDF…</div>}
    </div>
  </>;
}
