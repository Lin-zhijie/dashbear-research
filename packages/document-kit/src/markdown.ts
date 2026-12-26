import katex from "katex";

export interface TocHeading {
  id: string;
  level: number;
  text: string;
}

/**
 * 单张 Markdown 图片的解析状态。渲染器只负责按状态出 HTML，
 * 不负责加载文件：加载由调用方（例如任务报告阅读器）完成。
 */
export type MarkdownImageState =
  | { status: "ready"; url: string }
  | { status: "pending" }
  | {
      status: "unavailable";
      reason: string;
      externalHref?: string;
      relativePath?: string;
    };

export interface MarkdownRenderOptions {
  /** 多条聊天消息共存时不生成全局锚点，也不激活外部链接和图片。 */
  passive?: boolean;
  /** 返回某张图片当前的状态；省略时图片降级为普通链接，不产生破损图标。 */
  imageState?: (src: string) => MarkdownImageState | undefined;
}

export interface MarkdownImageSource {
  src: string;
  alt: string;
}

type InlineSegment =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "math"; tex: string }
  | { kind: "link"; label: string; target: string }
  | { kind: "autolink"; url: string }
  | { kind: "image"; alt: string; src: string; width?: number };

/** 允许一层嵌套（图片包在链接里、链接包在图片 alt 里）的标签与目标片段。 */
const NESTED_LABEL = String.raw`(?:[^\[\]]|\[[^\]]*\]\([^)\s]*\))*`;
const LINK_TARGET = String.raw`(<[^<>]*>|[^\s)]+)`;
const LINK_TITLE = String.raw`(?:\s+(?:"[^"]*"|'[^']*'))?`;

const INLINE_TOKEN_PATTERN = new RegExp(
  [
    // 行内代码：内部不再解析任何语法
    String.raw`(` + "`+" + String.raw`)([^` + "`" + String.raw`]+?)\1`,
    String.raw`!\[(` + NESTED_LABEL + String.raw`)\]\(\s*` + LINK_TARGET + LINK_TITLE + String.raw`\s*\)`,
    String.raw`\[(` + NESTED_LABEL + String.raw`)\]\(\s*` + LINK_TARGET + LINK_TITLE + String.raw`\s*\)`,
    // 内嵌 HTML <img>：只取 src/alt 和数字宽度
    String.raw`<img\b[^>]*>`,
    // 尖括号自动链接：<https://...> / <http://...> / <dashbear://...>
    String.raw`<((?:https?|dashbear):\/\/[^\s<>]+)>`,
    // 行内 LaTeX：\(...\) 与严格 $...$（避开价格 $100 与代码块）
    String.raw`\\\(([^\n]+?)\\\)`,
    String.raw`(?<![\\$])\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?![0-9$])`,
    // 裸链接：正文、表格与列表中的 http(s):// 与 dashbear://（跳过中文/全角标点与空白）
    String.raw`(?<![A-Za-z0-9_])((?:https?|dashbear):\/\/[^\s<>[\]"'` + "`" + String.raw`\u3000\u3001\u3002\uff0c\uff1b\uff1a\uff01\uff1f\uff08\uff09\u3010\u3011\u300a\u300b\u300c\u300d\u300e\u300f\u2018\u2019\u201c\u201d]+)`,
  ].join("|"),
  "gi",
);

function isValidAutolink(url: string): boolean {
  if (/^dashbear:\/\//i.test(url)) {
    return /^dashbear:\/\/[^\s/?#\\]+/i.test(url);
  }
  if (!/^https?:\/\/[^/\\\s?#][^\\\s]*$/i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return !!(parsed.hostname && !parsed.username && !parsed.password);
  } catch {
    return false;
  }
}

function trimBareUrl(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (/[.,;:!?'"~*]/.test(ch)) {
      end--;
      continue;
    }
    if (ch === ")" || ch === "}" || ch === "]") {
      const open = ch === ")" ? "(" : ch === "}" ? "{" : "[";
      let balance = 0;
      for (let i = 0; i < end; i++) {
        if (raw[i] === open) balance++;
        else if (raw[i] === ch) balance--;
      }
      if (balance < 0) {
        end--;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

function renderMath(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
    });
  } catch {
    return escapeHtml(displayMode ? `$$${tex}$$` : `$${tex}$`);
  }
}

const MAX_INLINE_DEPTH = 3;

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function stripAngleBrackets(target: string): string {
  const value = String(target ?? "").trim();
  return value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1).trim() : value;
}

function parseHtmlImgTag(tag: string): (MarkdownImageSource & { width?: number }) | null {
  const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  if (!srcMatch) return null;
  const src = (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? "").trim();
  if (!src) return null;
  const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  const alt = (altMatch?.[1] ?? altMatch?.[2] ?? altMatch?.[3] ?? "").trim();
  const width = /\swidth\s*=\s*["']?([1-9]\d{0,3})["']?(?=\s|\/?>)/i.exec(tag);
  return { src, alt, ...(width ? { width: Number(width[1]) } : {}) };
}

function splitInlineSegments(line: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const pattern = new RegExp(INLINE_TOKEN_PATTERN.source, "gi");
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "text", text: line.slice(lastIndex, match.index) });
    }
    const [
      full,
      codeFence,
      codeBody,
      imageAlt,
      imageTarget,
      linkLabel,
      linkTarget,
      angleLink,
      parenMath,
      dollarMath,
      bareUrl,
    ] = match;
    if (codeFence !== undefined) {
      segments.push({ kind: "code", text: codeBody ?? "" });
    } else if (imageTarget !== undefined) {
      segments.push({ kind: "image", alt: imageAlt ?? "", src: stripAngleBrackets(imageTarget) });
    } else if (linkTarget !== undefined) {
      segments.push({ kind: "link", label: linkLabel ?? "", target: stripAngleBrackets(linkTarget) });
    } else if (angleLink !== undefined) {
      if (isValidAutolink(angleLink)) segments.push({ kind: "autolink", url: angleLink });
      else segments.push({ kind: "text", text: full });
    } else if (parenMath !== undefined) {
      segments.push({ kind: "math", tex: parenMath });
    } else if (dollarMath !== undefined) {
      segments.push({ kind: "math", tex: dollarMath });
    } else if (bareUrl !== undefined) {
      const { url, trailing } = trimBareUrl(bareUrl);
      if (isValidAutolink(url)) {
        segments.push({ kind: "autolink", url });
        if (trailing) segments.push({ kind: "text", text: trailing });
      } else {
        segments.push({ kind: "text", text: full });
      }
    } else {
      const parsed = parseHtmlImgTag(full);
      if (parsed) segments.push({ kind: "image", ...parsed });
      else segments.push({ kind: "text", text: full });
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < line.length) {
    segments.push({ kind: "text", text: line.slice(lastIndex) });
  }
  return segments;
}

function renderEmphasis(escaped: string): string {
  let out = escaped.replace(/&lt;br\s*\/?&gt;/gi, "<br />");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  return out.replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
}

/** Keep the original address for copying. Never use the browser-resolved #rel: URL. */
export function markdownHref(target: EventTarget | null): string | undefined {
  const link = (target as Element | null)?.closest?.<HTMLAnchorElement>("a[data-rel-href],a[data-external-href]");
  return link?.dataset.externalHref ?? link?.dataset.relHref;
}

export function clickedMarkdownHref(event: Pick<MouseEvent, "target" | "detail" | "button" | "preventDefault">) {
  const href = markdownHref(event.target);
  if (href === undefined) return;
  event.preventDefault();
  if (event.button !== 0) return;
  // Keyboard activation has detail 0, even if another range is still selected.
  if (event.detail && (event.target as Element).ownerDocument.getSelection()?.isCollapsed === false) return;
  return href;
}

type LinkKind = "external" | "doc" | "code" | "data" | "pdf" | "media" | "folder" | "plugin";

function classifyLinkKind(target: string): LinkKind {
  if (/^https?:\/\//i.test(target)) return "external";
  const pluginMatch = target.match(/^dashbear:\/\/plugin\/([^/?#]+)/i);
  if (pluginMatch) {
    const pluginId = pluginMatch[1]!.toLowerCase();
    if (pluginId === "diagram") return "media";
    if (pluginId === "literature") return "pdf";
    return "plugin";
  }
  let candidate = target;
  if (/^dashbear:\/\/run\//i.test(target)) {
    const m = target.match(/[?&]path=([^&#]+)/i);
    if (m?.[1]) {
      try {
        candidate = decodeURIComponent(m[1]);
      } catch {
        candidate = m[1];
      }
    } else {
      return "doc";
    }
  } else if (/^dashbear:\/\/file\//i.test(target)) {
    candidate = target.slice("dashbear://file/".length);
  } else if (/^dashbear:\/\/session\//i.test(target)) {
    return "plugin";
  }
  const clean = candidate.split(/[?#]/)[0] || "";
  if (clean.endsWith("/")) return "folder";
  const ext = clean.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  if (!ext) return "doc";
  if (ext === "pdf") return "pdf";
  if (["csv", "tsv", "xlsx", "xls", "ods", "parquet", "json", "jsonl", "yaml", "yml"].includes(ext))
    return "data";
  if (
    [
      "html", "htm", "py", "ts", "tsx", "js", "jsx", "cjs", "mjs", "c", "cc", "cpp", "h", "hpp",
      "rs", "go", "java", "kt", "sh", "ps1", "bat", "sql", "css", "scss", "tex", "bib", "xml",
      "toml", "ini", "sv", "v", "tcl", "ipynb",
    ].includes(ext)
  )
    return "code";
  if (
    ["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico", "mp4", "webm", "mov", "mp3", "wav"].includes(ext)
  )
    return "media";
  return "doc";
}

function renderAnchor(labelHtml: string, target: string): string {
  const safeTarget = escapeHtml(target);
  const kind = classifyLinkKind(target);
  if (kind === "external") {
    return `<a href="${safeTarget}" data-external-href="${safeTarget}" data-link-kind="external">${labelHtml}</a>`;
  }
  return `<a href="#rel:${encodeURIComponent(target)}" data-rel-href="${safeTarget}" data-link-kind="${kind}">${labelHtml}</a>`;
}

function renderImage(alt: string, src: string, options?: MarkdownRenderOptions, width?: number): string {
  const safeAlt = escapeHtml(alt);
  const safeSrc = escapeHtml(src);
  const label = safeAlt || safeSrc;

  if (!options?.imageState) {
    // 没有加载能力的视图：降级为可点击链接，避免出现破损图标。
    return renderAnchor(`图片：${label}`, src);
  }

  const state = options.imageState(src);
  if (state?.status === "ready" && state.url) {
    return `<img class="db-md-image" src="${escapeHtml(state.url)}" alt="${safeAlt}"${width ? ` width="${width}"` : ""} data-md-image-src="${safeSrc}" />`;
  }
  if (state?.status === "pending") {
    return `<span class="db-md-image db-md-image-pending"${width ? ` data-md-width="${width}"` : ""} data-md-image-src="${safeSrc}">图片加载中：${label}</span>`;
  }

  const parts = [`<span class="db-md-image db-md-image-unavailable" data-md-image-src="${safeSrc}">图片无法显示：${label}`];
  if (state?.status === "unavailable") {
    if (state.reason) parts.push(`（${escapeHtml(state.reason)}）`);
    if (state.externalHref) {
      parts.push(` ${renderAnchor("打开外部链接", state.externalHref)}`);
    } else if (state.relativePath) {
      parts.push(` ${renderAnchor("在任务文件中打开", state.relativePath)}`);
    }
  } else {
    parts.push("（无法解析图片地址）");
  }
  parts.push("</span>");
  return parts.join("");
}

function renderInline(raw: string, options?: MarkdownRenderOptions, depth = 0, insideLink = false): string {
  const out: string[] = [];
  // 先转义正文，再用正文无法生成的占位符跨行内代码与链接匹配强调，确保 **[链接](...)** 正常加粗且代码星号保持字面量。
  const codes: string[] = [];
  const maths: string[] = [];
  const links: string[] = [];
  let pending = "";
  function flush() {
    let codeIndex = 0;
    let mathIndex = 0;
    let linkIndex = 0;
    if (pending) {
      out.push(
        renderEmphasis(pending)
          .replaceAll("<code/>", () => codes[codeIndex++]!)
          .replaceAll("<math/>", () => maths[mathIndex++]!)
          .replaceAll("<link/>", () => links[linkIndex++]!),
      );
    }
    codes.length = 0;
    maths.length = 0;
    links.length = 0;
    pending = "";
  }
  for (const segment of splitInlineSegments(String(raw ?? ""))) {
    if (segment.kind === "text") {
      pending += escapeHtml(segment.text);
      continue;
    }
    if (segment.kind === "code") {
      pending += "<code/>";
      codes.push(`<code>${escapeHtml(segment.text)}</code>`);
      continue;
    }
    if (segment.kind === "math") {
      pending += "<math/>";
      maths.push(renderMath(segment.tex, false));
      continue;
    }
    if (segment.kind === "link") {
      const inner = depth < MAX_INLINE_DEPTH
        ? renderInline(segment.label, options, depth + 1, true)
        : escapeHtml(segment.label);
      pending += "<link/>";
      links.push(options?.passive || insideLink ? inner : renderAnchor(inner, segment.target));
      continue;
    }
    if (segment.kind === "autolink") {
      const escapedUrl = escapeHtml(segment.url);
      if (options?.passive || insideLink) {
        pending += escapedUrl;
      } else {
        pending += "<link/>";
        links.push(renderAnchor(escapedUrl, segment.url));
      }
      continue;
    }
    flush();
    if (!segment.src) {
      out.push(escapeHtml(`![${segment.alt}]()`));
    } else {
      out.push(options?.passive ? escapeHtml(segment.alt || segment.src) : renderImage(segment.alt, segment.src, options, segment.width));
    }
  }
  flush();
  return out.join("");
}

// 围栏内的内容整体保留为纯文本。渲染、引用检查和图片收集共用边界与原文行号。
function documentLines(markdown: string) {
  const lines = String(markdown ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const result: { line: number; text: string; code: boolean; lang?: string; math?: boolean }[] = [];
  let comment = false;
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    let text = lines[i]!;
    if (comment || text.trimStart().startsWith("<!--")) {
      const end = text.indexOf("-->");
      comment = end === -1;
      text = comment ? "" : text.slice(end + 3);
    }
    const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(text);
    if (open && !(open[2]![0] === "`" && open[3]!.includes("`"))) {
      const marker = open[2]!;
      const indent = open[1]!.length;
      const lang = open[3]!.trim().split(/\s+/)[0]?.toLowerCase() || "";
      const body: string[] = [];
      while (++i < lines.length) {
        const raw = lines[i]!;
        const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(raw);
        if (close?.[1]?.startsWith(marker)) break;
        let offset = 0;
        while (offset < indent && raw[offset] === " ") offset++;
        body.push(raw.slice(offset));
      }
      result.push({ line, text: body.join("\n"), code: true, ...(lang ? { lang } : {}) });
      continue;
    }

    const trimmed = text.trim();
    // Single-line display math: $$...$$ or \[...\]
    const singleDollar = /^\$\$(.+?)\$\$$/.exec(trimmed);
    if (singleDollar) {
      result.push({ line, text: singleDollar[1]!.trim(), code: false, math: true });
      continue;
    }
    const singleBracket = /^\\\[(.+?)\\\]$/.exec(trimmed);
    if (singleBracket) {
      result.push({ line, text: singleBracket[1]!.trim(), code: false, math: true });
      continue;
    }
    // Multi-line display math: $$ ... $$ or \[ ... \]
    if (trimmed === "$$" || trimmed === "\\[") {
      const endMarker = trimmed === "$$" ? "$$" : "\\]";
      const body: string[] = [];
      let closed = false;
      const startIndex = i;
      while (++i < lines.length) {
        const raw = lines[i]!;
        if (raw.trim() === endMarker) {
          closed = true;
          break;
        }
        body.push(raw);
      }
      if (closed) {
        result.push({ line, text: body.join("\n").trim(), code: false, math: true });
        continue;
      }
      i = startIndex;
    }

    result.push({ line, text, code: false });
  }
  return result;
}

/**
 * 收集文档中出现的图片来源（去重、跳过围栏代码块与行内代码）。
 * 调用方据此决定要加载哪些图片文件。
 */
export function collectMarkdownImageSources(markdown: string): MarkdownImageSource[] {
  const lines = documentLines(markdown);
  const sources: MarkdownImageSource[] = [];
  const seen = new Set<string>();

  const push = (src: string, alt: string) => {
    const value = src.trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    sources.push({ src: value, alt });
  };

  const scan = (line: string, depth: number) => {
    for (const segment of splitInlineSegments(line)) {
      if (segment.kind === "image") {
        push(segment.src, segment.alt);
      } else if (segment.kind === "link" && depth < MAX_INLINE_DEPTH) {
        scan(segment.label, depth + 1);
      }
    }
  };

  for (const { text, code, math } of lines) {
    if (!code && !math) scan(text, 0);
  }
  return sources;
}

/** 与阅读器共用行内语法，保留原文行号。调用方决定文件作用域与是否检查磁盘。 */
export function inspectMarkdown(markdown: string) {
  const references: Array<{ line: number; target: string; kind: "link" | "image" }> = [];
  const headings: Array<{ line: number; level: number; text: string }> = [];
  for (const { line, text: raw, code, math } of documentLines(markdown)) {
    if (code || math) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(raw);
    if (heading && heading[2]!.trim()) {
      headings.push({ line, level: heading[1]!.length, text: heading[2]!.trim() });
    }
    for (const part of splitInlineSegments(raw)) {
      if (part.kind === "link") references.push({ line, kind: part.kind, target: part.target });
      if (part.kind === "image") references.push({ line, kind: part.kind, target: part.src });
    }
  }
  return { headings, references };
}

export function renderMarkdownWithToc(
  markdown: string,
  options?: MarkdownRenderOptions,
): { html: string; toc: TocHeading[] } {
  const lines = documentLines(markdown);
  const out: string[] = [];
  const toc: TocHeading[] = [];
  type ListFrame = { tag: "ul" | "ol"; indent: number; liOpen: boolean };
  const listStack: ListFrame[] = [];
  let headingSeq = 0;
  const blocks: { name: string; tag: string }[] = [];

  const UL_ITEM_RE = /^([ \t]*)[-*+]\s+(.+)$/;
  const OL_ITEM_RE = /^([ \t]*)(\d+)\.\s+(.+)$/;
  const measureIndent = (prefix: string) => {
    let width = 0;
    for (const ch of prefix) width += ch === "\t" ? 4 : 1;
    return width;
  };
  const openListTag = (tag: "ul" | "ol", start?: number) =>
    tag === "ol" && start !== undefined && Number.isSafeInteger(start) && start !== 1
      ? `<ol start="${start}">`
      : `<${tag}>`;
  const closeTopLi = () => {
    const top = listStack.at(-1);
    if (!top?.liOpen) return;
    top.liOpen = false;
    if (out.length && out[out.length - 1]!.startsWith("<li>")) {
      out[out.length - 1] += "</li>";
    } else {
      out.push("</li>");
    }
  };
  const closeListTo = (minLength = 0) => {
    while (listStack.length > minLength) {
      closeTopLi();
      const frame = listStack.pop()!;
      out.push(`</${frame.tag}>`);
    }
  };
  const closeList = () => closeListTo(0);
  const pushListItem = (tag: "ul" | "ol", indent: number, content: string, start?: number) => {
    while (listStack.length && indent < listStack.at(-1)!.indent) {
      closeListTo(listStack.length - 1);
    }
    const top = listStack.at(-1);
    if (!top || indent > top.indent) {
      out.push(openListTag(tag, start));
      listStack.push({ tag, indent, liOpen: true });
      out.push(`<li>${renderInline(content, options)}`);
      return;
    }
    if (top.tag !== tag) {
      closeListTo(listStack.length - 1);
      out.push(openListTag(tag, start));
      listStack.push({ tag, indent, liOpen: true });
      out.push(`<li>${renderInline(content, options)}`);
      return;
    }
    closeTopLi();
    top.liOpen = true;
    out.push(`<li>${renderInline(content, options)}`);
  };

  for (let i = 0; i < lines.length; i++) {
    const { text: line, code, lang, math } = lines[i]!;
    if (code) {
      closeList();
      if (lang === "mermaid" && !options?.passive) {
        out.push(
          `<div class="db-md-mermaid" data-mermaid-pending="1">` +
            `<pre class="db-md-mermaid-source"><code class="language-mermaid">${escapeHtml(line)}</code></pre>` +
            `</div>`,
        );
      } else {
        const langAttr = lang && /^[a-z0-9_+-]+$/i.test(lang) ? ` data-lang="${escapeHtml(lang)}"` : "";
        out.push(`<pre${langAttr}><code>${escapeHtml(line)}</code></pre>`);
      }
      continue;
    }
    if (math) {
      closeList();
      out.push(`<div class="db-md-math-block">${renderMath(line, true)}</div>`);
      continue;
    }
    if (!line.trim()) {
      if (listStack.length) {
        let j = i + 1;
        while (j < lines.length && !lines[j]!.code && !lines[j]!.math && !lines[j]!.text.trim()) j++;
        const upcoming = lines[j];
        const upcomingIsList =
          !!upcoming &&
          !upcoming.code &&
          !upcoming.math &&
          (UL_ITEM_RE.test(upcoming.text) || OL_ITEM_RE.test(upcoming.text));
        if (!upcomingIsList) closeList();
      }
      continue;
    }

    // Generate only known layout elements. Never copy arbitrary HTML or attributes.
    const closing = /^\s*<\/(div|p|center|details|summary)\s*>\s*$/i.exec(line);
    if (closing) {
      closeList();
      if (blocks.at(-1)?.name === closing[1]!.toLowerCase()) out.push(`</${blocks.pop()!.tag}>`);
      continue;
    }
    const block = /^\s*<(div|p|center|details|summary)(\s[^>]*)?>(?:(.*)<\/\1\s*>)?\s*$/i.exec(line);
    if (block) {
      closeList();
      const name = block[1]!.toLowerCase();
      const attrs = block[2] ?? "";
      const tag = name === "details" || name === "summary" ? name : "div";
      const align = name === "center" ? "center"
        : /\salign\s*=\s*["']?(left|center|right)["']?(?=\s|$)/i.exec(attrs)?.[1]?.toLowerCase();
      const open = tag === "details" && /\sopen(?:\s|=|$)/i.test(attrs);
      out.push(`<${tag}${align ? ` class="db-md-${align}"` : ""}${open ? " open" : ""}>`);
      if (block[3] !== undefined) {
        out.push(renderInline(block[3], options), `</${tag}>`);
      } else {
        blocks.push({ name, tag });
      }
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1]!.length;
      const text = heading[2]!.trim();
      const id = `md-h-${++headingSeq}`;
      if (level <= 3) toc.push({ id, level, text });
      const anchor = options?.passive ? "" : ` id="${id}"`;
      out.push(`<h${level}${anchor}>${renderInline(text, options)}</h${level}>`);
      continue;
    }

    if (/^[-*_]{3,}\s*$/.test(line.trim())) {
      closeList();
      out.push("<hr />");
      continue;
    }

    if (line.trim().startsWith(">")) {
      closeList();
      out.push(`<blockquote>${renderInline(line.trim().replace(/^>\s?/, ""), options)}</blockquote>`);
      continue;
    }

    const next = lines[i + 1];
    if (line.includes("|") && next && !next.code && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(next.text)) {
      closeList();
      const parseRow = (row: string) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map(c => c.replaceAll("\\|", "|").trim());
      const headers = parseRow(line);
      i += 1;
      const rows: string[][] = [];
      while (i + 1 < lines.length && !lines[i + 1]!.code && lines[i + 1]!.text.includes("|")) {
        i += 1;
        rows.push(parseRow(lines[i]!.text));
      }
      out.push(
        `<table><thead><tr>${headers.map(h => `<th>${renderInline(h, options)}</th>`).join("")}</tr></thead><tbody>${rows
          .map(r => `<tr>${headers.map((_h, idx) => `<td>${renderInline(r[idx] ?? "", options)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }

    const ulMatch = UL_ITEM_RE.exec(line);
    if (ulMatch) {
      pushListItem("ul", measureIndent(ulMatch[1]!), ulMatch[2]!);
      continue;
    }

    const olMatch = OL_ITEM_RE.exec(line);
    if (olMatch) {
      pushListItem("ol", measureIndent(olMatch[1]!), olMatch[3]!, Number(olMatch[2]!));
      continue;
    }

    // 紧随列表项的缩进续行（未隔空行），保留在当前 <li> 内而不是打断列表。
    if (
      listStack.length &&
      i > 0 &&
      !lines[i - 1]!.code &&
      !lines[i - 1]!.math &&
      lines[i - 1]!.text.trim() !== ""
    ) {
      const leading = /^[ \t]+/.exec(line)?.[0] ?? "";
      if (leading && measureIndent(leading) > listStack.at(-1)!.indent) {
        const top = listStack.at(-1)!;
        if (top.liOpen && out.length && out[out.length - 1]!.startsWith("<li>")) {
          out[out.length - 1] += `<br />${renderInline(line.trim(), options)}`;
          continue;
        }
      }
    }

    closeList();
    out.push(`<p>${renderInline(line, options)}</p>`);
  }

  closeList();
  while (blocks.length) out.push(`</${blocks.pop()!.tag}>`);
  return { html: out.join("\n"), toc };
}

export function renderMarkdown(markdown: string, options?: MarkdownRenderOptions): string {
  return renderMarkdownWithToc(markdown, options).html;
}
