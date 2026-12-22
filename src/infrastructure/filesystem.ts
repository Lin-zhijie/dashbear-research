import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ResearchError } from "../errors/research-error.js";
import { ensureDirectoryWithReadme } from "./directory-readme.js";

export function assertInside(root: string, candidate: string): string {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  ) {
    return resolvedCandidate;
  }
  throw new ResearchError("PERMISSION_DENIED", "Path escapes the target directory", {
    root: resolvedRoot,
    candidate: resolvedCandidate,
  });
}

export function safeSlug(value: string, fallback = "run"): string {
  const slug = value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug.length === 0 ? fallback : slug;
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await ensureDirectoryWithReadme(path.dirname(filePath), {
    title: "数据目录",
    purpose: "保存科研内核或 Run 生成的 JSON 数据。",
  });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await fs.rename(temporaryPath, filePath);
}

export async function writeTextAtomic(filePath: string, value: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  // 独占创建，替换失败时只清理本次写入的文件，不扫描或删除同名历史临时文件。
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  const handle = await fs.open(temporaryPath, "wx");
  const owned = await handle.stat({ bigint: true }).catch(() => undefined);
  try {
    await handle.writeFile(value, "utf8");
    await handle.close();
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    await handle.close().catch(() => undefined);
    const current = await fs.lstat(temporaryPath, { bigint: true }).catch(() => undefined);
    if (owned && current && owned.dev === current.dev && owned.ino === current.ino) {
      await fs.unlink(temporaryPath).catch(() => undefined);
    }
    throw error;
  }
}

export interface RemovedLink {
  /** 被摘除的链接自身的路径。 */
  path: string;
  /** 链接指向的目标；读取失败时省略。 */
  target?: string;
}

async function lstatOrUndefined(target: string): Promise<Awaited<ReturnType<typeof fs.lstat>> | undefined> {
  try {
    return await fs.lstat(target);
  } catch {
    return undefined;
  }
}

/** 读取链接目标，仅用于如实记录删除范围；读取失败不影响删除本身。 */
export async function readLinkTarget(linkPath: string): Promise<string | undefined> {
  try {
    return await fs.readlink(linkPath);
  } catch {
    return undefined;
  }
}

/** 只摘除链接本身：junction 与符号链接都不得进入其指向的目标。 */
async function unlinkLinkOnly(linkPath: string): Promise<void> {
  try {
    await fs.unlink(linkPath);
  } catch {
    // 目录型链接在部分平台上 unlink 失败；非递归 rmdir 同样只删链接本身。
    await fs.rmdir(linkPath);
  }
}

async function removeFileEntry(filePath: string): Promise<void> {
  try {
    await fs.rm(filePath, { force: true });
  } catch {
    // 只读文件在 Windows 上需要先放开写权限再删除。
    await fs.chmod(filePath, 0o666).catch(() => undefined);
    await fs.rm(filePath, { force: true });
  }
}

/**
 * 递归删除一个路径，且绝不进入联接或符号链接指向的目标。
 * 返回本次删除过程中摘除的全部链接，供调用方如实记录删除范围。
 */
export async function removePathWithoutFollowingLinks(target: string): Promise<RemovedLink[]> {
  const removed: RemovedLink[] = [];
  const stat = await lstatOrUndefined(target);
  if (stat === undefined) return removed;
  if (stat.isSymbolicLink()) {
    const linkTarget = await readLinkTarget(target);
    await unlinkLinkOnly(target);
    removed.push({ path: target, ...(linkTarget === undefined ? {} : { target: linkTarget }) });
    return removed;
  }
  if (stat.isDirectory()) {
    for (const name of await fs.readdir(target)) {
      removed.push(...await removePathWithoutFollowingLinks(path.join(target, name)));
    }
    try {
      await fs.rmdir(target);
    } catch {
      // 子项已全部按 lstat 处理；并发新增的条目交给不跟随联接的 fs.rm 兜底。
      await fs.rm(target, { recursive: true, force: true });
    }
    return removed;
  }
  await removeFileEntry(target);
  return removed;
}

/**
 * 只摘除 root 内的联接与符号链接，其余内容原样保留。
 * 用于把目录交给会跟随联接的第三方删除器（如 git worktree remove）之前。
 */
export async function removeLinksWithin(root: string): Promise<RemovedLink[]> {
  const removed: RemovedLink[] = [];
  const stat = await lstatOrUndefined(root);
  if (stat === undefined) return removed;
  if (stat.isSymbolicLink()) {
    const linkTarget = await readLinkTarget(root);
    await unlinkLinkOnly(root);
    removed.push({ path: root, ...(linkTarget === undefined ? {} : { target: linkTarget }) });
    return removed;
  }
  if (!stat.isDirectory()) return removed;
  for (const name of await fs.readdir(root)) {
    const child = path.join(root, name);
    const childStat = await lstatOrUndefined(child);
    if (childStat === undefined) continue;
    if (childStat.isSymbolicLink()) {
      const linkTarget = await readLinkTarget(child);
      await unlinkLinkOnly(child);
      removed.push({ path: child, ...(linkTarget === undefined ? {} : { target: linkTarget }) });
      continue;
    }
    if (childStat.isDirectory()) removed.push(...await removeLinksWithin(child));
  }
  return removed;
}

export interface LinkedPath {
  /** 链接自身的路径。 */
  path: string;
  /** 链接指向的目标；读取失败时省略。 */
  target?: string;
}

/**
 * 只读列出 root 内的联接与符号链接：不删除任何内容，也不进入链接指向的目标。
 * maxDepth 限制扫描深度，避免在大仓库上遍历整棵树。
 */
export async function listLinksWithin(root: string, maxDepth = 3): Promise<LinkedPath[]> {
  const found: LinkedPath[] = [];
  const stat = await lstatOrUndefined(root);
  if (stat === undefined) return found;
  if (stat.isSymbolicLink()) {
    const target = await readLinkTarget(root);
    found.push({ path: root, ...(target === undefined ? {} : { target }) });
    return found;
  }
  if (!stat.isDirectory() || maxDepth <= 0) return found;
  const names = await fs.readdir(root).catch(() => [] as string[]);
  for (const name of names) {
    if (name === ".git") continue;
    const child = path.join(root, name);
    const childStat = await lstatOrUndefined(child);
    if (childStat === undefined) continue;
    if (childStat.isSymbolicLink()) {
      const target = await readLinkTarget(child);
      found.push({ path: child, ...(target === undefined ? {} : { target }) });
      continue;
    }
    if (childStat.isDirectory()) found.push(...await listLinksWithin(child, maxDepth - 1));
  }
  return found;
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}
