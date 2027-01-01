// 课题级「重大报告」只读聚合扫描器（<topicRoot>/reports/）。
// 零人工状态、零门禁：仅依据磁盘真实目录、日期前缀/mtime 与 Markdown 结构自动提取元数据，
// 严格限制在 topicRoot/reports/ 真实路径内，跳过符号链接越界，不扫描全仓库。
const fs = require("node:fs/promises");
const path = require("node:path");
const { resolveWorkspacePath } = require("./run-documents.cjs");

const REPORTS_DIR = "reports";
const MAX_REPORTS = 200;
const MAX_ASSETS_PER_REPORT = 40;
const MAX_PARSE_BYTES = 128 * 1024;
const DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:[\s_-]+(.+))?$/;
const IGNORE_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini", ".gitkeep"]);

const REPORT_EXT_KIND = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".mdx": "markdown",
  ".pdf": "pdf",
  ".html": "html",
  ".htm": "html",
  ".pptx": "slides",
  ".ppt": "slides",
  ".docx": "doc",
  ".doc": "doc",
  ".txt": "text",
};

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const ASSET_CATEGORIES = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".webp": "image",
  ".gif": "image",
  ".svg": "image",
  ".pdf": "pdf",
  ".pptx": "slides",
  ".ppt": "slides",
  ".docx": "doc",
  ".doc": "doc",
  ".xlsx": "data",
  ".csv": "data",
  ".json": "data",
  ".html": "html",
  ".htm": "html",
  ".md": "markdown",
};

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function stripInlineMarkdown(raw) {
  return String(raw || "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function headingSlug(text) {
  return stripInlineMarkdown(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]+/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

function countReadableUnits(text) {
  const withoutCode = String(text || "").replace(/```[\s\S]*?```/g, " ");
  const plain = stripInlineMarkdown(withoutCode.replace(/^#{1,6}\s+/gm, ""));
  const cjk = (plain.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const words = (plain.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, " ").match(/[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g) || []).length;
  return cjk + words;
}

function parseMarkdownSummary(rawText) {
  const clean = stripBom(String(rawText || "")).replace(/\r\n?/g, "\n");
  // Skip YAML frontmatter if present
  let body = clean;
  if (body.startsWith("---\n")) {
    const endIdx = body.indexOf("\n---\n", 4);
    if (endIdx !== -1 && endIdx < 2048) body = body.slice(endIdx + 5);
  }

  let title = "";
  let excerpt = "";
  const outline = [];
  const paragraphLines = [];
  let inCodeFence = false;
  let inFrontHeadingDone = false;

  const flushParagraph = () => {
    if (excerpt || !paragraphLines.length) {
      paragraphLines.length = 0;
      return;
    }
    const candidate = stripInlineMarkdown(paragraphLines.join(" "));
    paragraphLines.length = 0;
    if (candidate.length >= 6) {
      excerpt = candidate.length > 220 ? candidate.slice(0, 217).trimEnd() + "…" : candidate;
    }
  };

  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      flushParagraph();
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed) {
      flushParagraph();
      continue;
    }
    if (/^<!--[\s\S]*-->$/.test(trimmed)) continue;
    const hMatch = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (hMatch) {
      flushParagraph();
      const level = hMatch[1].length;
      const text = stripInlineMarkdown(hMatch[2]);
      if (level === 1 && !title && text) {
        title = text;
        inFrontHeadingDone = true;
      } else if (level >= 2 && text && outline.length < 36) {
        outline.push({ level, text, id: headingSlug(text) });
        inFrontHeadingDone = true;
      }
      continue;
    }
    // Skip table separators, horizontal rules, HTML-only lines for excerpt
    if (/^(\|?[\s:-]+\|)+$/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
      flushParagraph();
      continue;
    }
    if (/^\|/.test(trimmed) || /^!\[/.test(trimmed) || /^<[^>]+>$/.test(trimmed)) {
      continue;
    }
    if (!excerpt && (inFrontHeadingDone || !title)) {
      const stripped = trimmed.replace(/^>\s*/, "");
      if (stripped && !/^[-*+]\s+/.test(stripped) && !/^\d+\.\s+/.test(stripped)) {
        paragraphLines.push(stripped);
      } else if (paragraphLines.length) {
        flushParagraph();
      }
    }
  }
  flushParagraph();

  // Extract reference statistics (deduplicated, lightweight regex scan)
  const imageMatches = [...body.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)];
  const linkMatches = [...body.matchAll(/(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)];

  const runRefs = new Set();
  const pluginRefs = new Set();
  const externalRefs = new Set();
  const docRefs = new Set();
  const refSamples = [];
  const pushSample = (kind, label, href) => {
    if (refSamples.length >= 24) return;
    if (refSamples.some((r) => r.href === href)) return;
    refSamples.push({ kind, label: stripInlineMarkdown(label).slice(0, 80) || href.slice(0, 60), href });
  };

  for (const m of body.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const label = m[1];
    const href = m[2].replace(/^<|>$/g, "");
    if (!href || href.startsWith("#")) continue;
    if (/^dashbear:\/\/plugin\//i.test(href)) {
      pluginRefs.add(href);
      pushSample("plugin", label, href);
    } else if (/^https?:\/\//i.test(href)) {
      externalRefs.add(href);
      pushSample("external", label, href);
    } else if (/^dashbear:\/\/run\/[\w.-]+(?:[?#]|$)/.test(href)) {
      runRefs.add(href.split(/[?#]/, 1)[0]);
      pushSample("run", label, href);
    } else if (!/^dashbear:/i.test(href) && /(^|\/)runs\/(explore|change|daily|archive)\/[^/]+/i.test(href)) {
      const runKey = href.match(/(runs\/(?:explore|change|daily|archive\/[^/#?]+)\/[^/#?]+)/i)?.[1] || href;
      runRefs.add(runKey);
      pushSample("run", label, href);
    } else if (!/^mailto:/i.test(href)) {
      docRefs.add(href);
      pushSample("file", label, href);
    }
  }

  const wordCount = countReadableUnits(body);
  const readingMinutes = Math.max(1, Math.round(wordCount / 360));
  const tableCount = (body.match(/^\|?[\s:-]+\|[\s|:-]*$/gm) || []).length;

  return {
    title,
    excerpt,
    outline,
    wordCount,
    readingMinutes,
    stats: {
      images: imageMatches.length,
      tables: tableCount,
      runs: runRefs.size,
      plugins: pluginRefs.size,
      files: docRefs.size,
      external: externalRefs.size,
      links: linkMatches.length,
    },
    references: refSamples,
  };
}

function parseDateAndFallbackTitle(entryName, mtimeIso) {
  const stem = entryName.replace(/\.[^.]+$/, "");
  const match = DATE_PREFIX_RE.exec(stem);
  if (match) {
    const date = match[1];
    const rest = (match[2] || stem).replace(/[-_]+/g, " ").trim();
    return { date, hasExplicitDate: true, fallbackTitle: rest || stem };
  }
  const fallbackDate = String(mtimeIso || "").slice(0, 10) || "";
  return { date: fallbackDate, hasExplicitDate: false, fallbackTitle: stem.replace(/[-_]+/g, " ").trim() || stem };
}

function isInsideReal(base, target) {
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function readMarkdownHead(absPath) {
  const fh = await fs.open(absPath, "r");
  try {
    const stat = await fh.stat();
    const len = Math.min(stat.size, MAX_PARSE_BYTES);
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fh.close();
  }
}

async function collectBundleAssets(bundleReal, bundleRel, primaryRel, depth = 0, out = []) {
  if (depth > 2 || out.length >= MAX_ASSETS_PER_REPORT) return out;
  let entries;
  try {
    entries = await fs.readdir(bundleReal, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= MAX_ASSETS_PER_REPORT) break;
    if (entry.name.startsWith(".") || IGNORE_FILES.has(entry.name)) continue;
    const childPath = path.join(bundleReal, entry.name);
    let real;
    let stat;
    try {
      real = await fs.realpath(childPath);
      if (!isInsideReal(bundleReal, real)) continue;
      stat = await fs.stat(real);
    } catch {
      continue;
    }
    const rel = `${bundleRel}/${entry.name}`;
    if (stat.isDirectory()) {
      await collectBundleAssets(real, rel, primaryRel, depth + 1, out);
    } else if (stat.isFile() && rel !== primaryRel) {
      const ext = path.extname(entry.name).toLowerCase();
      out.push({
        name: entry.name,
        relativePath: rel,
        ext,
        category: ASSET_CATEGORIES[ext] || "other",
        size: stat.size,
        updatedAt: stat.mtime.toISOString(),
      });
    }
  }
  return out;
}

function choosePrimaryBundleEntry(dirName, files) {
  const lower = (n) => n.toLowerCase();
  const preferred = [
    (f) => lower(f.name) === "readme.md",
    (f) => lower(f.name) === "index.md",
    (f) => lower(f.name) === lower(dirName) + ".md",
    (f) => /\.(md|markdown)$/i.test(f.name),
    (f) => /\.pdf$/i.test(f.name),
    (f) => /\.(html|htm)$/i.test(f.name),
    (f) => /\.(pptx|ppt|docx|doc)$/i.test(f.name),
  ];
  for (const match of preferred) {
    const found = files.find(match);
    if (found) return found;
  }
  return files[0] || null;
}

async function listTopicReports(workspaceRoot) {
  const reportsPath = path.join(workspaceRoot, REPORTS_DIR);
  let realBase;
  let realReports;
  try {
    realBase = await fs.realpath(workspaceRoot);
    const stat = await fs.lstat(reportsPath);
    if (!stat.isDirectory()) {
      return { exists: false, directory: REPORTS_DIR, items: [], summary: emptySummary() };
    }
    realReports = await fs.realpath(reportsPath);
    if (!isInsideReal(realBase, realReports)) {
      return { exists: false, directory: REPORTS_DIR, items: [], summary: emptySummary() };
    }
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { exists: false, directory: REPORTS_DIR, items: [], summary: emptySummary() };
    }
    throw err;
  }

  let dirents;
  try {
    dirents = await fs.readdir(realReports, { withFileTypes: true });
  } catch {
    return { exists: true, directory: REPORTS_DIR, items: [], summary: emptySummary() };
  }

  const items = [];
  for (const entry of dirents) {
    if (items.length >= MAX_REPORTS) break;
    if (entry.name.startsWith(".") || IGNORE_FILES.has(entry.name)) continue;
    const target = path.join(realReports, entry.name);
    let realTarget;
    let stat;
    try {
      realTarget = await fs.realpath(target);
      if (!isInsideReal(realReports, realTarget)) continue;
      stat = await fs.stat(realTarget);
    } catch {
      continue;
    }

    if (stat.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      const kind = REPORT_EXT_KIND[ext];
      if (!kind) continue;
      const relPath = `${REPORTS_DIR}/${entry.name}`;
      const mtimeIso = stat.mtime.toISOString();
      const { date, hasExplicitDate, fallbackTitle } = parseDateAndFallbackTitle(entry.name, mtimeIso);
      let meta = null;
      if (kind === "markdown" || kind === "text") {
        try {
          meta = parseMarkdownSummary(await readMarkdownHead(realTarget));
        } catch {}
      }
      items.push({
        key: relPath,
        isBundle: false,
        kind,
        fileName: entry.name,
        primaryPath: relPath,
        containerPath: REPORTS_DIR,
        title: meta?.title || fallbackTitle,
        date,
        hasExplicitDate,
        updatedAt: mtimeIso,
        size: stat.size,
        excerpt: meta?.excerpt || "",
        outline: meta?.outline || [],
        wordCount: meta?.wordCount || 0,
        readingMinutes: meta?.readingMinutes || 0,
        stats: meta?.stats || { images: 0, tables: 0, runs: 0, plugins: 0, files: 0, external: 0, links: 0 },
        references: meta?.references || [],
        assets: [],
        imageAssetCount: 0,
      });
    } else if (stat.isDirectory()) {
      const bundleRel = `${REPORTS_DIR}/${entry.name}`;
      let topFiles = [];
      try {
        const sub = await fs.readdir(realTarget, { withFileTypes: true });
        for (const f of sub) {
          if (f.name.startsWith(".") || IGNORE_FILES.has(f.name)) continue;
          const fp = path.join(realTarget, f.name);
          try {
            const rf = await fs.realpath(fp);
            if (!isInsideReal(realTarget, rf)) continue;
            const sf = await fs.stat(rf);
            if (sf.isFile()) topFiles.push({ name: f.name, realPath: rf, stat: sf });
          } catch {}
        }
      } catch {}
      topFiles.sort((a, b) => a.name.localeCompare(b.name));
      const primary = choosePrimaryBundleEntry(entry.name, topFiles);
      const primaryRel = primary ? `${bundleRel}/${primary.name}` : null;
      const ext = primary ? path.extname(primary.name).toLowerCase() : "";
      const kind = primary ? REPORT_EXT_KIND[ext] || "bundle" : "bundle";
      const updatedMs = primary ? Math.max(stat.mtimeMs, primary.stat.mtimeMs) : stat.mtimeMs;
      const mtimeIso = new Date(updatedMs).toISOString();
      const { date, hasExplicitDate, fallbackTitle } = parseDateAndFallbackTitle(entry.name, mtimeIso);

      let meta = null;
      if (primary && (kind === "markdown" || kind === "text")) {
        try {
          meta = parseMarkdownSummary(await readMarkdownHead(primary.realPath));
        } catch {}
      }
      const assets = await collectBundleAssets(realTarget, bundleRel, primaryRel, 0, []);
      if (!primary && assets.length === 0) continue;
      const imageAssetCount = assets.filter((a) => IMAGE_EXTS.has(a.ext)).length;
      const totalSize = (primary?.stat.size || 0) + assets.reduce((sum, a) => sum + a.size, 0);

      items.push({
        key: bundleRel,
        isBundle: true,
        kind,
        fileName: entry.name,
        primaryPath: primaryRel,
        containerPath: bundleRel,
        title: meta?.title || fallbackTitle,
        date,
        hasExplicitDate,
        updatedAt: mtimeIso,
        size: totalSize,
        excerpt: meta?.excerpt || "",
        outline: meta?.outline || [],
        wordCount: meta?.wordCount || 0,
        readingMinutes: meta?.readingMinutes || 0,
        stats: meta?.stats || { images: 0, tables: 0, runs: 0, plugins: 0, files: 0, external: 0, links: 0 },
        references: meta?.references || [],
        assets,
        imageAssetCount,
      });
    }
  }

  // Sort newest first by explicit/derived date, then updatedAt desc, then title asc
  items.sort((a, b) => {
    const dCmp = String(b.date || "").localeCompare(String(a.date || ""));
    if (dCmp !== 0) return dCmp;
    const tCmp = String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    if (tCmp !== 0) return tCmp;
    return String(a.title || "").localeCompare(String(b.title || ""));
  });

  return {
    exists: true,
    directory: REPORTS_DIR,
    items,
    summary: buildSummary(items),
  };
}

function emptySummary() {
  return {
    total: 0,
    markdownCount: 0,
    pdfCount: 0,
    bundleCount: 0,
    totalWords: 0,
    totalAssets: 0,
    totalEvidenceLinks: 0,
    latestDate: null,
    months: [],
  };
}

function buildSummary(items) {
  if (!items.length) return emptySummary();
  const monthCounts = new Map();
  let markdownCount = 0;
  let pdfCount = 0;
  let bundleCount = 0;
  let totalWords = 0;
  let totalAssets = 0;
  let totalEvidenceLinks = 0;
  for (const item of items) {
    if (item.kind === "markdown") markdownCount++;
    if (item.kind === "pdf") pdfCount++;
    if (item.isBundle) bundleCount++;
    totalWords += item.wordCount || 0;
    totalAssets += (item.assets?.length || 0) + (item.stats?.images || 0);
    totalEvidenceLinks += (item.stats?.runs || 0) + (item.stats?.plugins || 0) + (item.stats?.files || 0);
    const month = /^\d{4}-\d{2}/.test(item.date) ? item.date.slice(0, 7) : "";
    if (month) monthCounts.set(month, (monthCounts.get(month) || 0) + 1);
  }
  const months = [...monthCounts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([month, count]) => ({ month, count }));
  return {
    total: items.length,
    markdownCount,
    pdfCount,
    bundleCount,
    totalWords,
    totalAssets,
    totalEvidenceLinks,
    latestDate: items[0]?.date || null,
    months,
  };
}

async function ensureReportsDir(workspaceRoot) {
  const realBase = await fs.realpath(workspaceRoot);
  const resolved = await resolveWorkspacePath(realBase, REPORTS_DIR);
  if (!resolved.exists) {
    await fs.mkdir(resolved.absolutePath, { recursive: true });
  }
  return REPORTS_DIR;
}

module.exports = {
  REPORTS_DIR,
  parseMarkdownSummary,
  parseDateAndFallbackTitle,
  listTopicReports,
  ensureReportsDir,
};
