/// <reference types="vite/client" />

// 按需懒加载 pdfjs-dist 渲染 PDF 第一页微缩封面图，带容量上限缓存与并发去重，
// 不阻塞输入/粘贴路径，解码失败时静默回退到矢量文档图标。
const MAX_CACHE = 40;
const thumbCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

function rememberThumb(key: string, url: string) {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, url);
  while (thumbCache.size > MAX_CACHE) {
    const oldest = thumbCache.keys().next().value;
    if (oldest !== undefined) thumbCache.delete(oldest);
    else break;
  }
}

export function cachedPdfThumbnail(cacheKey: string): string | undefined {
  return thumbCache.get(cacheKey);
}

export function renderPdfThumbnail(bytes: Uint8Array, cacheKey: string): Promise<string> {
  const cached = thumbCache.get(cacheKey);
  if (cached !== undefined) return Promise.resolve(cached);
  const existing = inflight.get(cacheKey);
  if (existing) return existing;

  const job = (async () => {
    if (typeof document === "undefined" || typeof Worker === "undefined") return "";
    let port: Worker | undefined;
    let worker: { destroy?: () => void } | undefined;
    let task: { promise: Promise<any>; destroy?: () => Promise<void> | void } | undefined;
    try {
      const [{ getDocument, PDFWorker }, { default: WorkerPort }] = await Promise.all([
        import("pdfjs-dist"),
        import("pdfjs-dist/build/pdf.worker.min.mjs?worker&inline"),
      ]);
      const base = new URL("./pdfjs/", document.baseURI).href;
      port = new WorkerPort();
      worker = PDFWorker.create({ port });
      task = getDocument({
        data: bytes.slice(),
        worker: worker as any,
        cMapUrl: base + "cmaps/",
        standardFontDataUrl: base + "standard_fonts/",
        wasmUrl: base + "wasm/",
        iccUrl: base + "iccs/",
        useWorkerFetch: false,
      });
      const doc = await task.promise;
      const page = await doc.getPage(1);
      const baseVp = page.getViewport({ scale: 1 });
      const targetWidth = 84;
      const scale = targetWidth / Math.max(1, baseVp.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      const maxHeight = 112;
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.min(maxHeight, Math.round(viewport.height)));
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, viewport }).promise;
      const url = canvas.toDataURL("image/png");
      canvas.width = 0;
      canvas.height = 0;
      if (url) rememberThumb(cacheKey, url);
      return url;
    } catch {
      return "";
    } finally {
      try {
        await Promise.resolve(task?.destroy?.());
      } catch {}
      try {
        worker?.destroy?.();
      } catch {}
      try {
        port?.terminate();
      } catch {}
      inflight.delete(cacheKey);
    }
  })();

  inflight.set(cacheKey, job);
  return job;
}
