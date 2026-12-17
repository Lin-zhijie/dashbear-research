const { promises: fs } = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const PENDING_MARKER = "<!-- dashbear-readme:pending -->";

const CODE_EXTENSIONS = new Map([
  [".json", "json"],
  [".txt", "text"],
  [".log", "text"],
  [".patch", "diff"],
  [".diff", "diff"],
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".js", "javascript"],
  [".cjs", "javascript"],
  [".mjs", "javascript"],
  [".css", "css"],
  [".html", "html"],
  [".yml", "yaml"],
  [".yaml", "yaml"],
  [".csv", "csv"],
  [".toml", "toml"],
  [".xml", "xml"],
  [".sql", "sql"],
  [".sh", "bash"],
  [".ps1", "powershell"],
  [".py", "python"],
]);

const IMAGE_MIME_TYPES = new Map([
  [".bmp", "image/bmp"], [".ico", "image/x-icon"], [".avif", "image/avif"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".svg", "image/svg+xml"],
]);

function normalizeKey(value) {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function isInsideRoot(rootPath, candidatePath) {
  const resolvedRoot = path.resolve(rootPath);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(normalizeKey(resolvedRoot), normalizeKey(resolvedCandidate));
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

function normalizeRelativeInput(relativePath) {
  if (relativePath === undefined || relativePath === null || String(relativePath).trim() === "") {
    return "README.md";
  }
  const raw = String(relativePath).trim();
  if (/^[a-zA-Z]:/.test(raw) || raw.startsWith("\\\\") || raw.startsWith("/")) {
    throw new Error("只允许读取当前 Run 目录内的相对路径");
  }
  const stripped = raw.split("#")[0].split("?")[0].replaceAll("\\", "/").trim();
  if (stripped === "" || stripped === ".") return ".";
  return stripped.replace(/^\.\//, "").replace(/\/+$/, "");
}

function toPosixRelative(rootPath, targetPath) {
  const rel = path.relative(path.resolve(rootPath), path.resolve(targetPath)).replaceAll("\\", "/");
  return rel === "" ? "." : rel;
}

/**
 * 将相对路径安全解析到 runDirectory 内部，阻止目录穿越与越界符号链接。
 */
async function resolveRunFilePath(runDirectory, relativePath = "README.md") {
  if (typeof runDirectory !== "string" || runDirectory.trim().length === 0) {
    throw new Error("Run 目录路径无效");
  }
  const normalizedRoot = path.resolve(runDirectory);
  return resolveWorkspacePath(normalizedRoot, normalizeRelativeInput(relativePath), "Run");
}

// 文件浏览器传入的是磁盘上的实际文件名，不能把 # 当成 Markdown 锚点。
async function resolveWorkspacePath(normalizedRoot, normalizedRel, scope = "课题") {
  normalizedRoot = path.resolve(normalizedRoot);
  if (typeof normalizedRel !== "string" || path.isAbsolute(normalizedRel) ||
      /^[a-z]:/i.test(normalizedRel) || normalizedRel.includes("\0")) {
    throw new Error("仅支持工作区内的相对路径");
  }
  const candidate = normalizedRel === "."
    ? normalizedRoot
    : path.resolve(normalizedRoot, normalizedRel);
  if (!isInsideRoot(normalizedRoot, candidate)) {
    throw new Error("路径超出当前 " + scope + " 目录边界");
  }
  let realRoot;
  try {
    realRoot = await fs.realpath(normalizedRoot);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return {
        exists: false,
        directoryMissing: true,
        absolutePath: candidate,
        relativePath: normalizedRel,
      };
    }
    throw error;
  }
  let stat;
  try {
    stat = await fs.lstat(candidate);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return {
        exists: false,
        directoryMissing: false,
        absolutePath: candidate,
        relativePath: toPosixRelative(normalizedRoot, candidate),
      };
    }
    throw error;
  }
  const realTarget = await fs.realpath(candidate);
  if (!isInsideRoot(realRoot, realTarget)) {
    throw new Error("禁止通过符号链接访问当前 " + scope + " 目录以外的文件");
  }
  const targetStat = stat.isSymbolicLink() ? await fs.stat(realTarget) : stat;
  return {
    exists: true,
    directoryMissing: false,
    absolutePath: realTarget,
    logicalPath: candidate,
    relativePath: toPosixRelative(normalizedRoot, candidate),
    isDirectory: targetStat.isDirectory(),
    isFile: targetStat.isFile(),
    size: targetStat.size,
    updatedAt: targetStat.mtime.toISOString(),
  };
}

function extractMarkdownTitle(markdown, fallbackName) {
  const match = String(markdown ?? "").replaceAll("\r", "").match(/^#\s+(.+)$/m);
  return match ? match[1].trim() : fallbackName;
}

function extractReportIndexLinks(markdown) {
  const lines = String(markdown ?? "").replaceAll("\r", "").split("\n");
  const start = lines.findIndex(line => line.trim() === "## 报告索引");
  if (start === -1) return [];
  const section = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    section.push(line);
  }
  const text = section.join("\n");
  const links = [];
  for (const match of text.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    const label = match[1].trim();
    const target = match[2].trim();
    if (/^(?:[a-z]+:|#)/i.test(target)) continue;
    links.push({
      label,
      relativePath: target.replace(/^\.\//, "").replaceAll("\\", "/"),
    });
  }
  return links;
}

function isLegacyMainReportPath(relativePath) {
  const lower = relativePath.toLowerCase();
  return lower === "docs/report.md"
    || lower === "docs/报告.md"
    || lower === "report.md"
    || lower === "报告.md";
}

function reportSortRank(relativePath) {
  if (isLegacyMainReportPath(relativePath)) return 0;
  const lower = relativePath.toLowerCase();
  if (lower.includes("plan")) return 1;
  if (lower.includes("ui")) return 2;
  if (lower.includes("requirement")) return 3;
  return 10;
}

async function discoverRunReports(runDirectory, rootMarkdown) {
  const discovered = new Map();
  const tryAddReport = async (relativePath, labelHint) => {
    const resolved = await resolveRunFilePath(runDirectory, relativePath).catch(() => undefined);
    if (!resolved || !resolved.exists || !resolved.isFile) return;
    const ext = path.extname(resolved.relativePath).toLowerCase();
    if (![".md", ".markdown", ".pdf"].includes(ext)) return;
    if (resolved.relativePath.toLowerCase() === "readme.md") return;
    if (discovered.has(resolved.relativePath)) return;
    const content = ext !== ".pdf"
      ? await fs.readFile(resolved.absolutePath, "utf8").catch(() => "")
      : "";
    const title = extractMarkdownTitle(content, labelHint || path.basename(resolved.relativePath));
    discovered.set(resolved.relativePath, {
      relativePath: resolved.relativePath,
      title,
      isLegacyMainReport: isLegacyMainReportPath(resolved.relativePath),
    });
  };

  if (typeof rootMarkdown === "string" && rootMarkdown.length > 0) {
    for (const item of extractReportIndexLinks(rootMarkdown)) {
      await tryAddReport(item.relativePath, item.label);
    }
  }

  const docsDir = path.join(runDirectory, "docs");
  const docsEntries = await fs.readdir(docsDir, { withFileTypes: true }).catch(() => []);
  for (const entry of docsEntries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (![".md", ".markdown", ".pdf"].includes(ext)) continue;
    if (entry.name.toLowerCase() === "readme.md") continue;
    await tryAddReport(`docs/${entry.name}`);
  }

  const rootEntries = await fs.readdir(runDirectory, { withFileTypes: true }).catch(() => []);
  for (const entry of rootEntries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (![".md", ".markdown", ".pdf"].includes(ext)) continue;
    if (entry.name.toLowerCase() === "readme.md") continue;
    await tryAddReport(entry.name);
  }

  return [...discovered.values()].sort((left, right) => {
    const rankDiff = reportSortRank(left.relativePath) - reportSortRank(right.relativePath);
    if (rankDiff !== 0) return rankDiff;
    return left.relativePath.localeCompare(right.relativePath);
  });
}

async function readTextWithLimit(filePath, maxBytes, source = false) {
  const handle = await fs.open(filePath, "r");
  try {
    const stat = await handle.stat();
    const truncated = stat.size > maxBytes;
    const length = Math.min(stat.size, maxBytes);
    const buffer = Buffer.alloc(length);
    if (length > 0) {
      await handle.read(buffer, 0, length, 0);
    }
    if (source) {
      const size = stat.size;
      let content;
      try {
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
          .decode(buffer, { stream: truncated });
      } catch { return { kind: "binary", size }; }
      if (content.includes("\0")) return { kind: "binary", size };
      return {
        content: content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"), size, truncated,
        hash: truncated ? undefined : createHash("sha256").update(buffer).digest("hex"),
        eol: content.includes("\r\n") ? "CRLF" : "LF",
        bom: content.startsWith("\uFEFF"),
      };
    }
    return {
      content: buffer.toString("utf8"),
      truncated,
      size: stat.size,
    };
  } finally {
    await handle.close();
  }
}

// 阅读器单独请求报告索引，不在读取正文、图片或补丁时扫描其他文档。
async function listRunReports(runDirectory, folder = "docs") {
  if (typeof folder !== "string" || folder.split("/")[0] !== "docs" ||
      folder.split("/").some(part => !part || part === "." || part === ".." || part.includes("\\"))) {
    throw new Error("报告目录必须位于 docs 内");
  }
  const directory = await resolveWorkspacePath(runDirectory, folder, "Run");
  if (!directory.isDirectory) return [];
  const entries = await fs.readdir(directory.absolutePath, { withFileTypes: true });
  const names = new Intl.Collator("zh-CN", { numeric: true });
  return entries
    .filter(entry => entry.isDirectory() || (entry.isFile() && /\.(md|markdown|pdf)$/i.test(entry.name)))
    .map(entry => ({
      relativePath: folder + "/" + entry.name, title: entry.name, directory: entry.isDirectory(),
    }))
    .sort((a, b) => Number(b.directory) - Number(a.directory) || names.compare(a.title, b.title));
}

// 兼容独立文档读取的历史报告发现，不用于管理台侧栏。
async function legacyReportIndex(runDirectory) {
  const root = await resolveRunFilePath(runDirectory, "README.md");
  const markdown = root.isFile
    ? (await readTextWithLimit(root.absolutePath, MAX_TEXT_BYTES)).content
    : "";
  return discoverRunReports(runDirectory, markdown);
}

async function readRunDocument(runDirectory, relativePath = "README.md", includeReports = true) {
  const resolved = await resolveRunFilePath(runDirectory, relativePath);
  const discoveredReports = includeReports && !resolved.directoryMissing
    ? await legacyReportIndex(runDirectory) : [];

  if (!resolved.exists) {
    return {
      exists: false,
      directoryMissing: resolved.directoryMissing,
      kind: "missing",
      relativePath: resolved.relativePath,
      title: path.basename(resolved.relativePath) || "README.md",
      discoveredReports,
    };
  }

  if (resolved.isDirectory) {
    const dirReadmeRel = resolved.relativePath === "."
      ? "README.md"
      : `${resolved.relativePath}/README.md`;
    const dirReadme = await resolveRunFilePath(runDirectory, dirReadmeRel).catch(() => undefined);
    if (dirReadme && dirReadme.exists && dirReadme.isFile) {
      const result = await readRunDocument(runDirectory, dirReadme.relativePath, includeReports);
      return {
        ...result,
        resolvedFromDirectory: resolved.relativePath,
      };
    }
    const dirEntries = await fs.readdir(resolved.absolutePath, { withFileTypes: true });
    const entries = (await Promise.all(dirEntries.map(async entry => {
      const childRel = resolved.relativePath === "."
        ? entry.name
        : `${resolved.relativePath}/${entry.name}`;
      const childResolved = await resolveRunFilePath(runDirectory, childRel).catch(() => undefined);
      if (!childResolved || !childResolved.exists) return undefined;
      return {
        name: entry.name,
        relativePath: childResolved.relativePath,
        type: childResolved.isDirectory ? "directory" : "file",
        size: childResolved.size,
      };
    }))).filter(Boolean).sort((left, right) => (
      left.type === right.type
        ? left.name.localeCompare(right.name)
        : left.type === "directory" ? -1 : 1
    ));
    return {
      exists: true,
      directoryMissing: false,
      kind: "directory-listing",
      relativePath: resolved.relativePath,
      title: resolved.relativePath === "." ? "Run 根目录" : `${resolved.relativePath}/`,
      entries,
      updatedAt: resolved.updatedAt,
      discoveredReports,
    };
  }

  return previewFile(resolved, discoveredReports);
}

async function previewFile(resolved, discoveredReports) {
  const extension = path.extname(resolved.relativePath).toLowerCase();
  if (extension === ".md" || extension === ".markdown") {
    const { content, truncated, size } = await readTextWithLimit(resolved.absolutePath, MAX_TEXT_BYTES);
    return {
      exists: true,
      directoryMissing: false,
      kind: "markdown",
      relativePath: resolved.relativePath,
      title: extractMarkdownTitle(content, path.basename(resolved.relativePath)),
      content,
      truncated,
      size,
      updatedAt: resolved.updatedAt,
      isPending: content.includes(PENDING_MARKER),
      discoveredReports,
    };
  }

  if (extension === ".pdf") {
    return {
      exists: true, directoryMissing: false, kind: "pdf", relativePath: resolved.relativePath, discoveredReports,
      title: path.basename(resolved.relativePath), size: resolved.size, updatedAt: resolved.updatedAt,
    };
  }

  if (IMAGE_MIME_TYPES.has(extension)) {
    if (resolved.size > MAX_IMAGE_BYTES) {
      // Stream large images through the workspace protocol, without duplicating bytes in IPC.
      return {
        exists: true,
        directoryMissing: false,
        kind: "image",
        relativePath: resolved.relativePath,
        title: path.basename(resolved.relativePath),
        extension,
        size: resolved.size,
        updatedAt: resolved.updatedAt,
        discoveredReports,
      };
    }
    const buffer = await fs.readFile(resolved.absolutePath);
    const mimeType = IMAGE_MIME_TYPES.get(extension);
    return {
      exists: true,
      directoryMissing: false,
      kind: "image",
      relativePath: resolved.relativePath,
      title: path.basename(resolved.relativePath),
      mimeType,
      dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
      size: resolved.size,
      updatedAt: resolved.updatedAt,
      discoveredReports,
    };
  }

  if (CODE_EXTENSIONS.has(extension)) {
    const { content, truncated, size } = await readTextWithLimit(resolved.absolutePath, MAX_TEXT_BYTES);
    let formatted = content;
    if (extension === ".json" && !truncated && !content.includes("\n")) {
      try {
        formatted = JSON.stringify(JSON.parse(content), null, 2);
      } catch {
        // 保留原始文本，不因格式异常报错。
      }
    }
    return {
      exists: true,
      directoryMissing: false,
      kind: "code",
      language: CODE_EXTENSIONS.get(extension),
      relativePath: resolved.relativePath,
      title: path.basename(resolved.relativePath),
      content: formatted,
      truncated,
      size,
      updatedAt: resolved.updatedAt,
      discoveredReports,
    };
  }

  return {
    exists: true,
    directoryMissing: false,
    kind: "binary",
    relativePath: resolved.relativePath,
    title: path.basename(resolved.relativePath),
    extension,
    size: resolved.size,
    updatedAt: resolved.updatedAt,
    discoveredReports,
  };
}

const TREE_IGNORED = new Set(["tmp", ".git", "node_modules"]);

async function listRunTree(runDirectory, maxDepth = 4) {
  const root = path.resolve(runDirectory);
  const stat = await fs.stat(root).catch(() => undefined);
  if (!stat || !stat.isDirectory()) return [];

  async function walk(dir, relPrefix, depth) {
    if (depth > maxDepth) return [];
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    const nodes = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (TREE_IGNORED.has(entry.name)) continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const children = await walk(path.join(dir, entry.name), rel, depth + 1);
        nodes.push({
          name: entry.name,
          relativePath: rel,
          type: "directory",
          children,
        });
      } else if (entry.isFile()) {
        nodes.push({
          name: entry.name,
          relativePath: rel,
          type: "file",
          extension: path.extname(entry.name).toLowerCase(),
        });
      }
    }
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      if (a.name === "README.md") return -1;
      if (b.name === "README.md") return 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    return nodes;
  }

  return walk(root, "", 0);
}

// 只读当前一级。隐藏文件、未登记目录与深层目录和普通文件一样可访问。
async function listTopicFiles(root, relativePath) {
  const directory = await resolveWorkspacePath(root, relativePath);
  if (!directory.isDirectory) throw new Error("目录不存在或不是文件夹");
  const entries = await fs.readdir(directory.absolutePath, { withFileTypes: true });
  const names = new Intl.Collator("zh-CN", { numeric: true });
  return entries.map(entry => ({
    name: entry.name,
    directory: entry.isDirectory(),
    link: entry.isSymbolicLink(),
  })).sort((a, b) => Number(b.directory) - Number(a.directory) || names.compare(a.name, b.name));
}

const MAX_EDIT_BYTES = 8 * 1024 * 1024;
async function readTopicFile(root, relativePath, options = {}) {
  const file = await resolveWorkspacePath(root, relativePath);
  if (file.isDirectory) return { kind: "directory", relativePath: file.relativePath };
  if (!file.isFile) throw new Error("文件不存在或不可读取");
  const ext = path.extname(relativePath).toLowerCase();
  if (options.forceText) {
    const text = await readTextWithLimit(file.absolutePath, MAX_TEXT_BYTES);
    return { kind: "code", relativePath, ...text };
  }
  if (ext === ".pdf" || IMAGE_MIME_TYPES.has(ext)) return previewFile(file, []);
  const limit = options.full && file.size <= MAX_EDIT_BYTES ? MAX_EDIT_BYTES : MAX_TEXT_BYTES;
  const text = await readTextWithLimit(file.absolutePath, limit, true);
  const kind = ext === ".md" || ext === ".markdown" ? "markdown" : "code";
  return { kind, relativePath, ...text, canExpand: text.truncated && file.size <= MAX_EDIT_BYTES };
}

const savingFiles = new Set();
async function saveTopicFile(root, { relativePath, content, expectedHash }) {
  if (typeof content !== "string" || content.includes("\0") || !/^[0-9a-f]{64}$/.test(expectedHash)) {
    throw new Error("缺少有效的文件内容或读取版本");
  }
  const file = await resolveWorkspacePath(root, relativePath);
  if (!file.isFile) throw new Error("原文件不存在，已保留草稿");
  const target = file.absolutePath;
  const key = normalizeKey(target);
  if (savingFiles.has(key)) throw new Error("文件正在保存，请稍后再试");
  savingFiles.add(key);
  const temp = path.join(path.dirname(target), ".dashbear-" + randomUUID() + ".tmp");
  let created = false;
  try {
    const original = await readTopicFile(root, relativePath, { full: true });
    if (original.hash !== expectedHash) throw new Error("文件已在其他位置修改，请先核对磁盘内容。草稿已保留。");
    const bytes = Buffer.from((original.bom ? "\uFEFF" : "") +
      content.replace(/\r\n?|\n/g, original.eol === "CRLF" ? "\r\n" : "\n"), "utf8");
    if (bytes.length > MAX_EDIT_BYTES) throw new Error("文本超过 8 MB，已保留草稿");
    const stat = await fs.stat(target);
    const handle = await fs.open(temp, "wx", stat.mode);
    created = true;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const latest = await resolveWorkspacePath(root, relativePath);
    if (!latest.isFile || latest.absolutePath !== target || latest.size > MAX_EDIT_BYTES ||
        createHash("sha256").update(await fs.readFile(target)).digest("hex") !== expectedHash) {
      throw new Error("保存时原文件已变化，未覆盖磁盘文件。草稿已保留。");
    }
    await fs.rename(temp, target);
    created = false;
    return { hash: createHash("sha256").update(bytes).digest("hex"), size: bytes.length };
  } finally {
    savingFiles.delete(key);
    if (created) await fs.unlink(temp).catch(() => {});
  }
}

module.exports = {
  listTopicFiles,
  saveTopicFile,
  readTopicFile,
  resolveWorkspacePath,
  listRunReports,
  listRunTree,
  readRunDocument,
  resolveRunFilePath,
};
