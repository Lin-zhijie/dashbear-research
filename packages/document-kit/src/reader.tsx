import React, { useEffect, useMemo, useRef } from "react";
import { renderMarkdown, renderMarkdownWithToc, type MarkdownImageState } from "./markdown.js";
import { classifyImageSource } from "./paths.js";

/**
 * 为容器内的普通围栏代码块挂载语言角标与一键复制按钮（跳过 Mermaid 源块）。
 * 控件标记 data-no-annotation=""，绝不污染划词批注或代码文本选区。
 */
export function attachCodeBlockControls(container: HTMLElement): () => void {
  const blocks = Array.from(container.querySelectorAll<HTMLPreElement>("pre:not(.db-md-mermaid-source)"));
  const added: Array<{ pre: HTMLPreElement; bar: HTMLElement }> = [];
  for (const pre of blocks) {
    const code = pre.querySelector(":scope > code");
    if (!code || pre.querySelector(":scope > .db-md-code-bar")) continue;
    pre.classList.add("db-md-code");
    const bar = document.createElement("div");
    bar.className = "db-md-code-bar";
    bar.setAttribute("data-no-annotation", "");
    const lang = pre.dataset.lang?.trim();
    const badge = document.createElement("span");
    badge.className = "db-md-code-lang";
    badge.textContent = lang || "代码";
    bar.append(badge);
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "db-md-code-copy";
    copyBtn.textContent = "复制";
    copyBtn.title = "复制代码";
    let timer: ReturnType<typeof setTimeout> | undefined;
    copyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const raw = code.textContent ?? "";
      void navigator.clipboard?.writeText(raw).then(
        () => {
          copyBtn.textContent = "已复制";
          copyBtn.dataset.copied = "1";
          clearTimeout(timer);
          timer = setTimeout(() => {
            copyBtn.textContent = "复制";
            delete copyBtn.dataset.copied;
          }, 1500);
        },
        () => {
          copyBtn.textContent = "复制失败";
          clearTimeout(timer);
          timer = setTimeout(() => {
            copyBtn.textContent = "复制";
          }, 1500);
        },
      );
    });
    bar.append(copyBtn);
    pre.prepend(bar);
    added.push({ pre, bar });
  }
  return () => {
    for (const { pre, bar } of added) {
      bar.remove();
      pre.classList.remove("db-md-code");
    }
  };
}

/**
 * 统一的 Markdown 交互增强挂钩（Mermaid 渲染与主题同步 + 代码块语言标与复制按钮）：
 * 供 MarkdownReader、MarkdownView 与聊天消息复用，确保全站任意 Markdown 界面能力完全一致。
 */
export function attachMermaidRendering(container: HTMLElement, isAlive: () => boolean): () => void {
  const cleanupCode = attachCodeBlockControls(container);
  if (!container.querySelector(".db-md-mermaid")) return cleanupCode;
  const runMermaid = (force = false) => {
    void import("./mermaid.js")
      .then(({ renderMermaidIn }) => renderMermaidIn(container, isAlive, force))
      .catch(() => {});
  };
  runMermaid(false);
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") {
    return cleanupCode;
  }
  const themeObserver = new MutationObserver(() => runMermaid(true));
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => {
    cleanupCode();
    themeObserver.disconnect();
  };
}

export type MarkdownViewProps = Omit<
  React.HTMLAttributes<HTMLElement>,
  "children" | "dangerouslySetInnerHTML"
> & {
  text?: string;
  html?: string;
  passive?: boolean;
  visible?: boolean;
  as?: "div" | "article";
};

/**
 * 统一的轻量 Markdown 渲染组件（不含工作区本地图片懒加载）：
 * 复用 @dashbear/document-kit 唯一解析器，自动获得 LaTeX、Mermaid、嵌套列表、裸链接与文件图标样式。
 */
export function MarkdownView({
  text,
  html,
  passive,
  visible = true,
  as = "div",
  className,
  ...rest
}: MarkdownViewProps) {
  const root = useRef<HTMLElement>(null);
  const markup = useMemo(
    () => ({
      __html: html ?? renderMarkdown(text ?? "", passive ? { passive: true } : undefined),
    }),
    [html, text, passive],
  );
  useEffect(() => {
    const container = root.current;
    if (!visible || !container || passive) return;
    let live = true;
    const cleanup = attachMermaidRendering(container, () => live);
    return () => {
      live = false;
      cleanup();
    };
  }, [markup, visible, passive]);
  const mergedClass = className
    ? (/\bdb-prose\b/.test(className) ? className : `db-prose ${className}`)
    : "db-prose";
  const Tag = as;
  return (
    <Tag
      ref={root as React.RefObject<never>}
      className={mergedClass}
      dangerouslySetInnerHTML={markup}
      {...rest}
    />
  );
}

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

    const cleanupMermaid = attachMermaidRendering(container, () => live);

    return () => {
      live = false;
      observer.disconnect();
      cleanupMermaid();
      for (const [image, placeholder] of replacements) image.replaceWith(placeholder);
      for (const [node, alt] of errors) {
        node.className = "db-md-image db-md-image-pending";
        node.textContent = "图片加载中：" + alt;
      }
    };
  }, [markup, path, workspaceRoot, visible, loadImage]);
  return <div key={path} data-document-path={path} ref={root} className="db-prose" onClick={onClick} dangerouslySetInnerHTML={markup} />;
}

// A stale import or a rendering exception must not unmount the workspace.
// A rejected dynamic import is cached for this document. Reload the affected frame
// only on request, giving the reader a chance to save drafts first.
class PdfBoundary extends React.Component<React.PropsWithChildren> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="db-pdf-recovery" role="alert" data-no-annotation="">
      <span>PDF 阅读器加载失败。请先保存草稿，再重新加载{window.self === window.top ? "页面" : "当前插件"}。</span>
      <button type="button" className="db-btn" onClick={() => window.location.reload()}>
        {window.self === window.top ? "重新加载页面" : "重新加载插件"}
      </button>
    </div>;
  }
}

const PdfView = React.lazy(() => import("./pdf.js"));
export function PdfReader(props: {
  src: string;
  title: string;
  path: string;
  className?: string;
  active?: boolean;
  initialPage?: number;
  initialScrollTop?: number;
  initialZoom?: number;
  onPageChange?: (page: number) => void;
  onScrollChange?: (scrollTop: number) => void;
  onZoomChange?: (zoom: number) => void;
  onPageError?: (message: string) => void;
}) {
  return <div className={"db-pdf " + (props.className ?? "")} data-pdf-src={props.src} data-document-path={props.path}>
    <PdfBoundary key={props.src}>
      <React.Suspense fallback={<div className="db-pdf-wait">正在打开 PDF…</div>}>
        <PdfView {...props} />
      </React.Suspense>
    </PdfBoundary>
  </div>;
}

export function ImageReader(props: React.ComponentProps<"img"> & { alt: string }) {
  return <img {...props} />;
}

export function TextReader({ text }: { text: string }) {
  return <pre className="db-code-block">{text}</pre>;
}
