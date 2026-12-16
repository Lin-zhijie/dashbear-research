const { createHash } = require("node:crypto");
const { promises: fs } = require("node:fs");
const path = require("node:path");

const README_FILENAME = "README.md";
const MAX_CONTENT_CHARS = 1_000_000;

function contentHash(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function topicReadmePath(workspaceRoot) {
  return path.join(workspaceRoot, README_FILENAME);
}

async function canonicalWorkspace(workspaceRoot) {
  if (typeof workspaceRoot !== "string" || !path.isAbsolute(workspaceRoot)) {
    throw new Error("课题工作区必须是绝对路径");
  }
  const realRoot = await fs.realpath(workspaceRoot);
  const stat = await fs.stat(realRoot);
  if (!stat.isDirectory()) throw new Error("课题工作区不是目录");
  return realRoot;
}

async function assertRegularTarget(targetPath) {
  try {
    const stat = await fs.lstat(targetPath);
    if (stat.isSymbolicLink()) throw new Error("README.md 不能是符号链接");
    if (!stat.isFile()) throw new Error("README.md 必须是普通文件");
    return stat;
  } catch (error) {
    if (error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeFileAtomic(targetPath, content) {
  const temporary = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(temporary, content, "utf8");
    await fs.rename(temporary, targetPath);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** 读取课题工作区根目录的 README.md；不存在时返回 exists:false，不创建文件。 */
async function readTopicReadme(workspaceRoot) {
  const root = await canonicalWorkspace(workspaceRoot);
  const targetPath = topicReadmePath(root);
  const stat = await assertRegularTarget(targetPath);
  if (stat === undefined) {
    return {
      workspaceRoot: root,
      targetPath,
      exists: false,
      content: "",
      hash: null,
      size: 0,
      modifiedAt: null,
      maxContentChars: MAX_CONTENT_CHARS,
    };
  }
  const content = await fs.readFile(targetPath, "utf8");
  return {
    workspaceRoot: root,
    targetPath,
    exists: true,
    content,
    hash: contentHash(content),
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    maxContentChars: MAX_CONTENT_CHARS,
  };
}

/**
 * 整份写入课题 README.md。expectedHash 必须等于当前磁盘内容哈希（或 null 表示文件尚不存在），
 * 否则说明文件已在其他位置被修改，直接拒绝，避免覆盖别人的改动。
 */
async function writeTopicReadme(workspaceRoot, input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("README 写入参数无效");
  }
  if (typeof input.content !== "string") throw new Error("README 内容必须是字符串");
  if (input.expectedHash !== null && typeof input.expectedHash !== "string") {
    throw new Error("README 基线哈希无效");
  }
  if (input.content.length > MAX_CONTENT_CHARS) {
    throw new Error(`README 内容不能超过 ${MAX_CONTENT_CHARS} 字符`);
  }

  const current = await readTopicReadme(workspaceRoot);
  if (current.hash !== input.expectedHash) {
    throw new Error("README.md 已在其他位置修改，请刷新后再保存");
  }
  if (!current.exists || current.content !== input.content) {
    await writeFileAtomic(current.targetPath, input.content);
  }
  return readTopicReadme(current.workspaceRoot);
}

module.exports = {
  MAX_CONTENT_CHARS,
  README_FILENAME,
  contentHash,
  readTopicReadme,
  topicReadmePath,
  writeTopicReadme,
};
