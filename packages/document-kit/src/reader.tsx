import React, { useEffect, useMemo, useRef } from "react";
import { renderMarkdownWithToc, type MarkdownImageState } from "./markdown.js";
import { classifyImageSource } from "./paths.js";

export type ImageLoader = (relativePath: string) => string | Promise<string>;

// One cache per resource scope. Never share URLs between workspaces or revisions.
export function imageLoader(load: ImageLoader): ImageLoader {
  const pending = new Map<string, Promise<string>>();
  const cache = new Map<string, string>();
  let bytes = 0;
  const budget = 16 * 1024 * 1024;
  return path => {
    const hit = cache.get(path) ?? pending.get(path);
    if (hit) return hit;
    const request = Promise.resolve().then(() => load(path)).then(url => {
      if (!url) throw Error("图片不可用");
      if (url.length <= budget) {
        while (cache.size && (cache.size >= 32 || bytes + url.length > budget)) {
          const oldest = cache.keys().next().value!;
          bytes -= cache.get(oldest)!.length;
          cache.delete(oldest);
        }
        bytes += url.length;
        cache.set(path, url);
      }
      return url;
    }).finally(() => pending.delete(path));
    pending.set(path, request);
    return request;
  };
}

export function prepareMarkdown(text: string, path: string, workspaceRoot?: string) {
  return renderMarkdownWithToc(text, {
    imageState(src): MarkdownImageState {
      const source = classifyImageSource(path, src, workspaceRoot);
      if (source.kind === "data") return { status: "ready", url: source.url };
      if (source.kind === "external") return { status: "unavailable", reason: "外部图片", externalHref: source.url };
      if (source.kind === "run-relative") return { status: "pending" };
      return { status: "unavailable", reason: "图片路径无效或超出允许范围" };
    },
  });
}

type ReaderProps = {
  workspaceRoot?: string | undefined;
  path: string;
  loadImage: ImageLoader;
  visible?: boolean;
  onClick?: React.MouseEventHandler<HTMLDivElement> | undefined;
} & ({ text: string; prepared?: never } | { text?: never; prepared: ReturnType<typeof prepareMarkdown> });

export function MarkdownReader({ text, path, workspaceRoot, prepared, loadImage, visible = true, onClick }: ReaderProps) {
  const root = useRef<HTMLDivElement>(null);
  const markup = useMemo(() => ({
    __html: (prepared ?? prepareMarkdown(text ?? "", path, workspaceRoot)).html,
  }), [prepared, text, path, workspaceRoot]);
  useEffect(() => {
    const container = root.current;
    if (!visible || !container) return;
    let live = true;
    const replacements = new Map<HTMLImageElement, HTMLElement>();
    const errors = new Map<HTMLElement, string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const node = entry.target as HTMLElement;
        observer.unobserve(node);
        const src = node.dataset.mdImageSrc ?? "";
        const source = classifyImageSource(path, src, workspaceRoot);
        if (source.kind !== "run-relative") continue;
        const alt = node.textContent?.replace(/^图片加载中：/, "") || source.path;
        const failed = () => {
          if (!live || !container.contains(node)) return;
          errors.set(node, alt);
          node.className = "db-md-image db-md-image-unavailable";
          node.textContent = "图片无法显示：" + alt;
        };
        void Promise.resolve().then(() => loadImage(source.path)).then(url => {
          if (!live || !container.contains(node)) return;
          const image = new Image();
          image.alt = alt;
          image.className = "db-md-image";
          image.dataset.mdImageSrc = src;
          if (node.dataset.mdWidth) image.width = Number(node.dataset.mdWidth);
          image.onerror = failed;
          image.onload = () => {
            if (live && container.contains(node)) {
              replacements.set(image, node);
              node.replaceWith(image);
            }
          };
          image.src = url;
        }).catch(failed);
      }
    }, { rootMargin: "200px" });
    container.querySelectorAll(".db-md-image-pending").forEach(node => observer.observe(node));
    return () => {
      live = false;
      observer.disconnect();
      for (const [image, placeholder] of replacements) image.replaceWith(placeholder);
      for (const [node, alt] of errors) {
        node.className = "db-md-image db-md-image-pending";
        node.textContent = "图片加载中：" + alt;
      }
    };
  }, [markup, path, workspaceRoot, visible, loadImage]);
  return <div key={path} data-document-path={path} ref={root} className="db-prose" onClick={onClick} dangerouslySetInnerHTML={markup} />;
}

const PdfView = React.lazy(() => import("./pdf.js"));
export function PdfReader(props: { src: string; title: string; path: string; className?: string; active?: boolean }) {
  return <div className={"db-pdf " + (props.className ?? "")} data-pdf-src={props.src} data-document-path={props.path}>
    <React.Suspense fallback={<div className="db-pdf-wait">正在打开 PDF…</div>}>
      <PdfView key={props.src} {...props} />
    </React.Suspense>
  </div>;
}

export function ImageReader(props: React.ComponentProps<"img"> & { alt: string }) {
  return <img {...props} />;
}

export function TextReader({ text }: { text: string }) {
  return <pre className="db-code-block">{text}</pre>;
}
