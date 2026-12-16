import React, { useEffect, useRef } from "react";
import { renderMarkdown, type MarkdownImageState } from "../markdown.js";
import { classifyImageSource } from "../run-image-paths.js";
import { TaskRequests } from "../task-requests.js";
import type { TopicFilePreview } from "../types.js";

// 仅加载出现在可视区域附近的本地图片，复用单文件预览的边界和体积限制。
export function TopicMarkdown({ path, topicId, text, visible, follow }: {
  path: string; topicId: string; text: string; visible: boolean; follow?: React.MouseEventHandler;
}) {
  const root = useRef<HTMLDivElement>(null);
  const images = useRef(new Map<string, string>());
  const requests = useRef(new TaskRequests());
  const html = React.useMemo(() => renderMarkdown(text, {
    imageState(src): MarkdownImageState {
      const source = classifyImageSource(path, src);
      if (source.kind === "data") return { status: "ready", url: source.url };
      if (source.kind === "external") return { status: "unavailable", reason: "外部图片", externalHref: source.url };
      if (source.kind === "run-relative") return { status: "pending" };
      return { status: "unavailable", reason: "路径不在课题内" };
    },
  }), [text, path]);
  useEffect(() => {
    if (!visible || !root.current) return;
    let live = true;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const node = entry.target as HTMLElement;
        observer.unobserve(node);
        const source = classifyImageSource(path, node.dataset.mdImageSrc ?? "");
        if (source.kind !== "run-relative") continue;
        const cached = images.current.get(source.path);
        void requests.current.read<Partial<TopicFilePreview>>(source.path, () => cached ? Promise.resolve({ dataUrl: cached })
          : window.dashbear.readTopicFile({ topicId, relativePath: source.path }))
          .then(image => {
            if (!live) return;
            if (!image.dataUrl) { node.textContent = image.reason || "图片不可用"; return; }
            if (images.current.size < 8) images.current.set(source.path, image.dataUrl);
            const img = new Image();
            img.alt = node.textContent?.replace(/^图片加载中：/, "") || source.path;
            img.className = "db-md-image";
            if (node.dataset.mdWidth) img.width = Number(node.dataset.mdWidth);
            img.src = image.dataUrl;
            node.replaceWith(img);
          }).catch(() => { if (live) node.textContent = "图片不可用"; });
      }
    }, { rootMargin: "200px" });
    root.current.querySelectorAll(".db-md-image-pending").forEach(node => observer.observe(node));
    return () => { live = false; observer.disconnect(); };
  }, [visible, topicId, path, html]);
  return <div ref={root} className="db-prose" onClick={follow} dangerouslySetInnerHTML={{ __html: html }} />;
}
