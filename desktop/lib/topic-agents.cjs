const { createHash } = require("node:crypto");
const { promises: fs } = require("node:fs");
const path = require("node:path");

const {
  BEGIN,
  END,
  removeManagedBlock,
  renderManagedBlock,
  upsertManagedBlock,
} = require("../../shared/agent-attachments.cjs");

const AGENTS_FILENAME = "AGENTS.md";
const MAX_CONTENT_CHARS = 1_000_000;

function contentHash(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function topicAgentsPath(workspaceRoot) {
  return path.join(workspaceRoot, AGENTS_FILENAME);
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
    if (stat.isSymbolicLink()) throw new Error("AGENTS.md 不能是符号链接");
    if (!stat.isFile()) throw new Error("AGENTS.md 必须是普通文件");
    return stat;
  } catch (error) {
    if (error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** 受管区块是内核自有内容：读取时拆出来只展示，写入时按当前模板重新合成。 */
function splitManagedBlock(content) {
  const start = content.indexOf(BEGIN);
  if (start === -1) return { managedBlock: undefined, userContent: content };
  const end = content.indexOf(END, start);
  if (end === -1) return { managedBlock: undefined, userContent: content };
  return {
    managedBlock: content.slice(start, end + END.length),
    userContent: removeManagedBlock(content),
  };
}

async function readTopicAgents(workspaceRoot, options = {}) {
  const root = await canonicalWorkspace(workspaceRoot);
  const targetPath = topicAgentsPath(root);
  const stat = await assertRegularTarget(targetPath);
  const template = await renderManagedBlock({ plugins: options.plugins });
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
      managedBlock: template,
      managedBlockInstalled: false,
      userContent: "",
    };
  }
  const content = await fs.readFile(targetPath, "utf8");
  const split = splitManagedBlock(content);
  return {
    workspaceRoot: root,
    targetPath,
    exists: true,
    content,
    hash: contentHash(content),
    size: stat.size,
    modifiedAt: stat.mtime.toISOString(),
    maxContentChars: MAX_CONTENT_CHARS,
    managedBlock: split.managedBlock ?? template,
    managedBlockInstalled: split.managedBlock !== undefined,
    userContent: split.userContent,
  };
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

/**
 * 只接受用户维护部分：受管区块按内核模板重新合成，写入内容永远与内核一致。
 * 用户内容里出现受管标记一律拒绝，避免伪造或截断内核区块。
 */
async function writeTopicAgents(workspaceRoot, input, options = {}) {
  if (input === null || typeof input !== "object") throw new Error("AGENTS 写入参数无效");
  if (input.content !== undefined) {
    throw new Error("AGENTS 写入只接受 userContent；内核受管区块不可由管理台编辑");
  }
  if (typeof input.userContent !== "string") throw new Error("AGENTS 用户内容必须是字符串");
  if (input.userContent.includes(BEGIN) || input.userContent.includes(END)) {
    throw new Error("用户内容不能包含 DashBear 受管标记");
  }
  if (input.expectedHash !== null && typeof input.expectedHash !== "string") {
    throw new Error("AGENTS 基线哈希无效");
  }

  const current = await readTopicAgents(workspaceRoot, options);
  if (current.hash !== input.expectedHash) {
    throw new Error("AGENTS.md 已在其他位置修改，请刷新后再保存");
  }

  const composed = upsertManagedBlock(
    input.userContent,
    await renderManagedBlock({ plugins: options.plugins }),
  ).content;
  if (composed.length > MAX_CONTENT_CHARS) {
    throw new Error(`AGENTS 内容不能超过 ${MAX_CONTENT_CHARS} 字符`);
  }

  if (current.exists && current.content !== composed) {
    await writeFileAtomic(`${current.targetPath}.dashbear-backup`, current.content);
  }
  if (!current.exists || current.content !== composed) {
    await writeFileAtomic(current.targetPath, composed);
  }
  return readTopicAgents(current.workspaceRoot, options);
}

module.exports = {
  AGENTS_FILENAME,
  MAX_CONTENT_CHARS,
  contentHash,
  readTopicAgents,
  topicAgentsPath,
  writeTopicAgents,
};
