import React, { useState, useEffect, useLayoutEffect, useRef, memo } from "react";
import { classifyImageSource } from "@dashbear/document-kit/paths";
import { parseAddress } from "../../../../src/domain/links.js";
import { buildPluginAssetUrlBase } from "../../plugin-bridge-protocol.js";
import { requestLink, type LinkRequest } from "../../links.js";
import { ChevronRightIcon, CloseIcon, ShieldFileIcon, TerminalIcon } from "../../icons.js";
import type { ChatRequest, ChatScope } from "../../chat-types.js";
import { clickedMarkdownHref, renderMarkdown, type MarkdownImageState } from "../../markdown.js";

export const ChatWorkspace = React.createContext<string | undefined>(undefined);
type Origin = Pick<LinkRequest, "topicId" | "sessionId" | "messageId">;

function chatWorkspaceImageUrl(topicId: string, relPath: string): string {
  return buildPluginAssetUrlBase("workspace", topicId)
    + relPath.split("/").map(encodeURIComponent).join("/") + "?workspace-image=1";
}

export type ChatImageResolution =
  | { kind: "ready"; url: string }
  | { kind: "workspace"; url: string; relativePath: string }
  | { kind: "unavailable"; reason: string; externalHref?: string; relativePath?: string };

/**
 * 解析聊天 Markdown 中出现的图片地址。
 * 只允许 data:image 内联图和当前课题目录内的图片（含 dashbear://file/...、相对路径、课题内绝对路径），
 * 外链、跨课题或越界路径一律降级，不发起越界读取或外网请求。
 */
export function resolveChatImage(
  src: string,
  topicId?: string,
  workspaceRoot?: string,
): ChatImageResolution {
  const value = src.trim();
  if (!value) return { kind: "unavailable", reason: "图片地址为空" };
  if (/^data:image\//i.test(value)) return { kind: "ready", url: value };
  if (/^https?:\/\//i.test(value)) {
    return { kind: "unavailable", reason: "外部图片", externalHref: value };
  }
  if (!topicId) {
    return { kind: "unavailable", reason: "当前会话未关联课题" };
  }
  if (/^dashbear:\/\//i.test(value)) {
    try {
      const target = parseAddress(value, topicId, []);
      if (target.type === "file" && target.topicId === topicId) {
        return {
          kind: "workspace",
          url: chatWorkspaceImageUrl(topicId, target.path),
          relativePath: target.path,
        };
      }
      return { kind: "unavailable", reason: "点击查看图片对象", relativePath: value };
    } catch {
      return { kind: "unavailable", reason: "图片链接无效" };
    }
  }
  if (!workspaceRoot) {
    return { kind: "unavailable", reason: "未绑定课题目录" };
  }
  const classified = classifyImageSource("", value, workspaceRoot);
  if (classified.kind === "data") return { kind: "ready", url: classified.url };
  if (classified.kind === "external") {
    return { kind: "unavailable", reason: "外部图片", externalHref: classified.url };
  }
  if (classified.kind === "run-relative") {
    return {
      kind: "workspace",
      url: chatWorkspaceImageUrl(topicId, classified.path),
      relativePath: classified.path,
    };
  }
  return { kind: "unavailable", reason: "图片路径超出课题目录" };
}

function toImageState(
  resolution: ChatImageResolution,
  loadedUrls?: Map<string, string>,
  failedSrcs?: Set<string>,
  src = "",
): MarkdownImageState {
  if (resolution.kind === "ready") return { status: "ready", url: resolution.url };
  if (resolution.kind === "unavailable") {
    return {
      status: "unavailable",
      reason: resolution.reason,
      ...(resolution.externalHref ? { externalHref: resolution.externalHref } : {}),
      ...(resolution.relativePath ? { relativePath: resolution.relativePath } : {}),
    };
  }
  if (failedSrcs?.has(src)) {
    return { status: "unavailable", reason: "文件不存在或无法解码", relativePath: resolution.relativePath };
  }
  const cached = loadedUrls?.get(src);
  if (cached) return { status: "ready", url: cached };
  return { status: "pending" };
}

function makeUnavailableNode(alt: string, src: string, relativePath: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "db-md-image db-md-image-unavailable";
  span.dataset.mdImageSrc = src;
  span.append(`图片无法显示：${alt}（文件不存在或无法解码） `);
  const link = document.createElement("a");
  link.href = `#rel:${encodeURIComponent(relativePath)}`;
  link.dataset.relHref = relativePath;
  link.dataset.linkKind = "media";
  link.textContent = "在任务文件中打开";
  span.append(link);
  return span;
}

// 代码由 document-kit 转义，语言标签只写 textContent，避免插入原始 HTML。
export const Markdown = memo(function Markdown({ text, origin }: { text: string; origin: Origin }) {
  const workspace = React.useContext(ChatWorkspace);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState<{ url: string; alt: string; relativePath?: string }>();
  const scopeRef = useRef("");
  const loadedUrls = useRef(new Map<string, string>());
  const failedSrcs = useRef(new Set<string>());

  useLayoutEffect(() => {
    const scopeKey = `${origin.topicId || ""}\0${workspace || ""}`;
    if (scopeRef.current !== scopeKey) {
      scopeRef.current = scopeKey;
      loadedUrls.current.clear();
      failedSrcs.current.clear();
    }
    const node = root.current!;
    // A copied address pasted on its own should be usable just like a Markdown link.
    const address = text.trim();
    const content = /^(?:dashbear|https?):\/\/[^\s<>\[\]]+$/i.test(address)
      ? "[" + address + "](<" + address + ">)"
      : text;
    node.innerHTML = renderMarkdown(content, {
      imageState: (src) => toImageState(
        resolveChatImage(src, origin.topicId, workspace),
        loadedUrls.current,
        failedSrcs.current,
        src,
      ),
    });
    const fences = text
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter((x) => /^(`{3,}|~{3,})/.test(x));
    node.querySelectorAll("pre:not(.db-md-mermaid-source)").forEach((pre, i) => {
      const bar = document.createElement("div"),
        copy = document.createElement("button");
      bar.className = "bc-codebar";
      bar.textContent = (pre as HTMLElement).dataset.lang || fences[2 * i]?.slice(3).trim().split(/\s/)[0] || "代码";
      copy.textContent = "复制";
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.textContent || "");
          copy.textContent = "已复制";
        } catch {
          copy.textContent = "复制失败";
        }
      };
      bar.append(copy);
      pre.before(bar);
    });

    let alive = true;
    const cleanups: Array<() => void> = [];

    // 按需加载占位图片；成功/失败状态缓存到 ref，流式重绘不闪烁、不重复请求。
    const pendingNodes = node.querySelectorAll<HTMLElement>(".db-md-image-pending");
    if (pendingNodes.length && typeof IntersectionObserver !== "undefined") {
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const placeholder = entry.target as HTMLElement;
          observer.unobserve(placeholder);
          const src = placeholder.dataset.mdImageSrc ?? "";
          const resolved = resolveChatImage(src, origin.topicId, workspace);
          if (resolved.kind !== "workspace") continue;
          const alt = placeholder.textContent?.replace(/^图片加载中：/, "") || resolved.relativePath;
          const width = placeholder.dataset.mdWidth;
          const img = new Image();
          img.className = "db-md-image";
          img.alt = alt;
          img.dataset.mdImageSrc = src;
          img.dataset.mdImagePath = resolved.relativePath;
          if (width) img.width = Number(width);
          img.onerror = () => {
            if (scopeRef.current === scopeKey) failedSrcs.current.add(src);
            if (!alive || !node.contains(placeholder)) return;
            placeholder.replaceWith(makeUnavailableNode(alt, src, resolved.relativePath));
          };
          img.onload = () => {
            if (scopeRef.current === scopeKey) loadedUrls.current.set(src, resolved.url);
            if (!alive || !node.contains(placeholder)) return;
            placeholder.replaceWith(img);
          };
          img.src = resolved.url;
        }
      }, { rootMargin: "200px" });
      pendingNodes.forEach((item) => observer.observe(item));
      cleanups.push(() => observer.disconnect());
    }

    // 对缓存命中的 img 补上加载失败兜底（如磁盘文件在会话中途被删除）。
    node.querySelectorAll<HTMLImageElement>("img.db-md-image").forEach((img) => {
      const src = img.dataset.mdImageSrc ?? "";
      const resolved = resolveChatImage(src, origin.topicId, workspace);
      if (resolved.kind !== "workspace") return;
      img.dataset.mdImagePath = resolved.relativePath;
      img.onerror = () => {
        if (!alive || !node.contains(img)) return;
        loadedUrls.current.delete(src);
        failedSrcs.current.add(src);
        img.replaceWith(makeUnavailableNode(img.alt || resolved.relativePath, src, resolved.relativePath));
      };
    });

    if (node.querySelector(".db-md-mermaid")) {
      const render = (force = false) => {
        void import("@dashbear/document-kit/mermaid")
          .then(({ renderMermaidIn }) => renderMermaidIn(node, () => alive, force))
          .catch(() => {});
      };
      render(false);
      const themeObserver = new MutationObserver(() => render(true));
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
      cleanups.push(() => themeObserver.disconnect());
    }

    return () => {
      alive = false;
      cleanups.forEach((fn) => fn());
    };
  }, [text, origin.topicId, workspace]);

  useEffect(() => {
    if (zoom) dialog.current?.showModal();
  }, [zoom]);

  function follow(event: React.MouseEvent<HTMLDivElement>) {
    const href = clickedMarkdownHref(event);
    if (href !== undefined) {
      requestLink({ ...origin, href, workspaceRoot: workspace });
      return;
    }
    if (event.button !== 0 || event.type !== "click") return;
    const img = (event.target as Element | null)?.closest?.<HTMLImageElement>("img.db-md-image");
    if (!img || img.closest("a")) return;
    const url = img.currentSrc || img.src;
    if (!url) return;
    event.preventDefault();
    setZoom({
      url,
      alt: img.alt || img.dataset.mdImagePath || "图片预览",
      ...(img.dataset.mdImagePath ? { relativePath: img.dataset.mdImagePath } : {}),
    });
  }

  return (
    <>
      <div className="bc-md" data-note-body="" ref={root} onClick={follow} onAuxClick={follow} />
      {zoom && (
        <dialog
          ref={dialog}
          className="bc-zoom"
          aria-label={zoom.alt}
          onClose={() => setZoom(undefined)}
          onClick={(e) => {
            if (e.target === dialog.current) dialog.current.close();
          }}
        >
          <header>
            <b>{zoom.alt}</b>
            {zoom.relativePath && (
              <button
                type="button"
                className="bc-save-copy"
                onClick={() => {
                  const path = zoom.relativePath!;
                  dialog.current?.close();
                  requestLink({ ...origin, href: path, workspaceRoot: workspace });
                }}
              >
                在文件中打开
              </button>
            )}
            <button type="button" aria-label="关闭预览" onClick={() => dialog.current?.close()}>
              <CloseIcon />
            </button>
          </header>
          <div className="bc-zoom-stage">
            <img src={zoom.url} alt={zoom.alt} onClick={() => dialog.current?.close()} />
          </div>
        </dialog>
      )}
    </>
  );
});

type Answers = Record<string, string[]>;

function isLongOrCommand(raw: string) {
  return (
    raw.length > 140 ||
    raw.includes("\n") ||
    /(?:powershell(?:\.exe)?|cmd\.exe|pwsh|bash|sh\s+-c|wsl\.exe|python3?)/i.test(raw)
  );
}

function summarizeRequestTitle(raw: string) {
  const flat = raw.replace(/\s+/g, " ").trim();
  // 去掉 Windows PowerShell 冗长外壳前缀，保留最有辨识度的命令摘要（展开后仍看完整原文）。
  const psMatch = flat.match(
    /^"?[A-Za-z]:\\(?:WINDOWS|Windows)\\System32\\WindowsPowerShell\\[^"]+\\powershell\.exe"?\s+(?:-[A-Za-z]+\s+)*-Command\s+["']?(.*?)["']?$/i,
  );
  const cleaned = psMatch?.[1]?.trim() ? "powershell · " + psMatch[1].trim() : flat;
  return cleaned.length > 120 ? cleaned.slice(0, 118).trimEnd() + "…" : cleaned;
}

export function RequestCard({
  scope,
  request: r,
  canUpgradePermission,
}: {
  scope: ChatScope;
  request: ChatRequest;
  canUpgradePermission?: boolean;
}) {
  const key = JSON.stringify(["dashbear.question", scope.topicId, scope.sessionId, r.requestId]);
  const [answers, set] = useState<Answers>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "{}");
    } catch {
      return {};
    }
  });
  const [busy, lock] = useState(false),
    [error, report] = useState(""),
    [detailOpen, setDetailOpen] = useState(false);
  const pending = r.state === "pending";
  useEffect(() => {
    if (!pending) {
      localStorage.removeItem(key);
      set({});
    }
  }, [key, r.state]);
  function change(id: string, value: string[]) {
    const next = { ...answers, [id]: value };
    set(next);
    localStorage.setItem(key, JSON.stringify(next));
  }
  async function respond(optionId?: string) {
    if (!pending || busy) return;
    lock(true);
    try {
      await window.dashbear.chat.respond({ ...scope, requestId: r.requestId, ...(r.questions ? { answers } : optionId ? { optionId } : {}) });
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }
  async function allowAndUpgrade() {
    if (!pending || busy) return;
    lock(true);
    try {
      await window.dashbear.chat.setOption({
        ...scope,
        permission: "autoReview",
        approvePending: true,
      });
    } catch (e) {
      report(String(e));
      lock(false);
    }
  }

  // 对齐 Orca NativeChatApprovalRecord：已处理或已失效的审批坍缩为一条安静的单行可展开记录，
  // 绝不以巨型展开卡片刷屏，点开后再看完整命令。
  if (!pending) {
    const statusText =
      r.state === "answered"
        ? r.decision
          ? "已选择 · " + r.decision
          : "已回答"
        : "请求已失效";
    const summary = summarizeRequestTitle(r.title);
    const isCommand = r.kind === "approval" && isLongOrCommand(r.title);
    return (
      <details
        className="bc-request-record"
        data-state={r.state}
        data-kind={r.kind}
        data-request={r.requestId}
      >
        <summary>
          <ShieldFileIcon size={14} className="bc-req-icon" />
          <span className="bc-req-status">{statusText}</span>
          {r.agentID && (
            <span className="bc-req-agent">{r.agentName || "子代理"}</span>
          )}
          <span className={`bc-req-chip${isCommand ? " is-mono" : ""}`} title={r.title}>
            {isCommand && <TerminalIcon size={12} />}
            <span>{summary}</span>
          </span>
          <ChevronRightIcon size={13} className="ct-chevron" />
        </summary>
        <div className="bc-req-detail">
          {r.agentID && (
            <div className="bc-req-meta">
              {r.agentName || "子代理"} · {r.agentID}
              {r.nativeAgentID && r.nativeAgentID !== r.agentID && " · 任务 " + r.nativeAgentID}
            </div>
          )}
          <pre className="bc-request-code">{r.title}</pre>
        </div>
      </details>
    );
  }

  const showUpgrade =
    pending &&
    canUpgradePermission &&
    r.kind === "approval" &&
    !r.questions &&
    r.options.some((o) => o.id === "allow");
  const clampable = r.kind === "approval" && !r.questions && isLongOrCommand(r.title);
  return (
    <section className="bc-request" data-state={r.state} data-request={r.requestId}>
      <div className="bc-line" tabIndex={-1} role="heading" aria-level={3} aria-label={r.title}>
        <ShieldFileIcon size={16} />
        <b>{r.kind === "approval" ? "操作确认" : "需要回答"}</b>
        <span>待处理</span>
      </div>
      {r.agentID && (
        <small>
          {r.agentName || "子代理"} · {r.agentID}
          {r.nativeAgentID && r.nativeAgentID !== r.agentID && " · 任务 " + r.nativeAgentID}
        </small>
      )}
      {clampable ? (
        <div className="bc-request-cmd-wrap">
          <pre className={`bc-request-cmd${detailOpen ? " is-open" : " is-clamped"}`}>
            {r.title}
          </pre>
          {r.title.length > 140 || r.title.split("\n").length > 3 ? (
            <button
              type="button"
              className="bc-request-toggle"
              aria-expanded={detailOpen}
              onClick={() => setDetailOpen((v) => !v)}
            >
              {detailOpen ? "收起命令" : "展开完整命令"}
            </button>
          ) : null}
        </div>
      ) : (
        <p>{r.title}</p>
      )}
      {r.questions?.map((q) => (
        <fieldset key={q.id} disabled={busy}>
          <legend>{q.text}</legend>
          {q.options.map((v) => (
            <label key={v}>
              <input
                type={q.multiple ? "checkbox" : "radio"}
                name={key + q.id}
                checked={!!answers[q.id]?.includes(v)}
                onChange={(e) =>
                  change(
                    q.id,
                    !q.multiple
                      ? [v]
                      : e.target.checked
                        ? [...(answers[q.id] || []), v]
                        : (answers[q.id] || []).filter((x) => x !== v),
                  )
                }
              />
              {v}
            </label>
          ))}
          {!q.options.length && (
            <textarea
              aria-label={q.text}
              value={answers[q.id]?.[0] || ""}
              onChange={(e) => change(q.id, [e.target.value])}
            />
          )}
        </fieldset>
      ))}
      <div className="bc-choices">
        {r.questions ? (
          <button
            disabled={busy || r.questions.some((q) => !answers[q.id]?.some((a) => a.trim()))}
            onClick={() => void respond()}
          >
            提交回答
          </button>
        ) : (
          <>
            {r.options.map((o) => (
              <button disabled={busy} key={o.id} onClick={() => void respond(o.id)}>
                {o.label}
              </button>
            ))}
            {showUpgrade && (
              <button
                disabled={busy}
                title="放行本次操作，并将本会话权限升级为「自动审查」（后续轮次生效）"
                onClick={() => void allowAndUpgrade()}
              >
                放行并自动审查
              </button>
            )}
          </>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
    </section>
  );
}
