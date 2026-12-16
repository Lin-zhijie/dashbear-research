// Git 内容与原始工作区状态分开记录；所有临时索引独立于用户暂存区。
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { git, gitCommandArgs } from "./git.js";
import { ResearchError } from "../errors/research-error.js";
import { normalizeRelativePath } from "../domain/relative-path.js";
const execute = promisify(execFile);
export const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
export interface TreeFile { oid: string; mode: string; }
export type TreeManifest = Record<string, TreeFile>;
export async function gitBuffer(root: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Buffer> {
 const result = await execute("git", gitCommandArgs(root, args), { cwd: root, encoding: "buffer", windowsHide: true,
  env: { ...process.env, ...env }, maxBuffer: 150 * 1024 * 1024 });
 return result.stdout;
}
export async function treeFiles(root: string, tree: string): Promise<TreeManifest> {
 const output = await gitBuffer(root, ["ls-tree", "-r", "-z", tree]);
 const entries: TreeManifest = {};
 for (const line of output.toString("utf8").split("\0").filter(Boolean)) {
  const tab = line.indexOf("\t");
  const [mode, type, oid] = line.slice(0, tab).split(" ");
  if (mode !== "100644" && mode !== "100755") throw new ResearchError("WORKSPACE_OPERATION_FAILED", "Only regular Git files are supported by managed snapshots", { path: line.slice(tab + 1), mode });
  if (type === "commit") throw new ResearchError("WORKSPACE_OPERATION_FAILED", "Submodules require an explicit separate project");
  entries[line.slice(tab + 1)] = { oid: oid!, mode: mode! };
 }
 return entries;
}
// 受管工作只接受仓库内的普通路径；拒绝符号链接祖先和路径逃逸。
export async function safePath(root: string, relative: string): Promise<string> {
 const normalized = normalizeRelativePath(relative);
 if (normalized.includes(":") || normalized.includes("\0")) throw new ResearchError("PROTECTION_PATH_INVALID", "Alternate streams and invalid paths are not supported");
 if (normalized.split("/").some(part => part.toLowerCase() === ".git")) throw new ResearchError("PROTECTION_PATH_INVALID", "Git metadata cannot be a change path");
 const target = path.resolve(root, normalized);
 const realRoot = await fs.realpath(root);
 let parent = path.dirname(target);
 while (parent !== path.dirname(parent)) {
  const stat = await fs.lstat(parent).catch(() => undefined);
  if (stat?.isSymbolicLink()) throw new ResearchError("PROTECTION_PATH_INVALID", "Symbolic link ancestors are not supported");
  if (parent.toLowerCase() === path.resolve(root).toLowerCase()) break;
  parent = path.dirname(parent);
 }
 const relativeCheck = path.relative(path.resolve(root), target);
 if (relativeCheck.startsWith("..") || path.isAbsolute(relativeCheck)) throw new ResearchError("PROTECTION_PATH_INVALID", "Path escapes repository");
 return target;
}
export async function currentFile(root: string, relative: string): Promise<TreeFile | null> {
 const target = await safePath(root, relative);
 const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return undefined; throw error;
 });
 if (!stat) return null;
 if (!stat.isFile() || stat.isSymbolicLink()) throw new ResearchError("PROTECTION_PATH_INVALID", "Only regular change files are supported", { relative });
 const oid = (await git(root, ["hash-object", "--path=" + relative, "--", target])).stdout.trim();
 const fileMode = (await git(root, ["config", "--get", "core.filemode"]).catch(() => ({ stdout: "false" }))).stdout.trim();
 return { oid, mode: fileMode === "true" && (stat.mode & 0o111) !== 0 ? "100755" : "100644" };
}
export async function matchingFiles(root: string, expected: Record<string, TreeFile | null>): Promise<string[]> {
 const conflicts: string[] = [];
 for (const [relative, value] of Object.entries(expected)) {
  const current = await currentFile(root, relative);
  if (JSON.stringify(current) !== JSON.stringify(value)) conflicts.push(relative);
 }
 return conflicts;
}
export function selectFiles(tree: TreeManifest, paths: string[]): Record<string, TreeFile | null> {
 return Object.fromEntries(paths.map(p => [p, tree[p] ?? null]));
}
export async function treeAfterPatch(root: string, base: string, patchPath: string): Promise<string> {
 return withTemporaryIndex(root, async env => {
  await git(root, ["read-tree", base], { env });
  await git(root, ["apply", "--cached", "--binary", patchPath], { env });
  return (await git(root, ["write-tree"], { env })).stdout.trim();
 });
}
/**
 * 工作区当前内容状态的树哈希：把 HEAD 读入临时索引后按 patch 同样的排除规则加入全部改动。
 * 用于判断一条验证证据是否仍然对应当前内容。
 */
export async function workingTreeHash(root: string, excludePaths: readonly string[] = []): Promise<string> {
 return withTemporaryIndex(root, async env => {
  await git(root, ["read-tree", "HEAD"], { env });
  await git(root, ["add", "-A", "--", "."], { env, maxBuffer: 100 * 1024 * 1024 });
  // 排除路径改为重置回基线：给被 .gitignore 忽略的路径（如 .dashbear）加 :(exclude) 会让 git add 直接报错。
  const excluded = ["runs", ".dashbear", ...excludePaths];
  if (excluded.length > 0) await git(root, ["reset", "-q", "HEAD", "--", ...excluded], { env, maxBuffer: 100 * 1024 * 1024 });
  return (await git(root, ["write-tree"], { env })).stdout.trim();
 });
}

export async function withTemporaryIndex<T>(root: string, action: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
 const directory = (await git(root, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
 const temporary = path.join(directory, "dashbear-index-" + randomUUID());
 try { return await action({ GIT_INDEX_FILE: temporary }); }
 finally { await fs.rm(temporary, { force: true }); await fs.rm(temporary + ".lock", { force: true }); }
}
export async function indexState(root: string) {
 const relative = (await git(root, ["rev-parse", "--git-path", "index"])).stdout.trim();
 const index = path.resolve(root, relative);
 const bytes = await fs.readFile(index);
 const tree = await withTemporaryIndex(root, async env => {
  await fs.copyFile(index, env.GIT_INDEX_FILE!);
  return (await git(root, ["write-tree"], { env })).stdout.trim();
 });
 return { path: index, bytes, sha256: sha256(bytes), tree };
}
// 仓库锁不自动抢占：崩溃后由管理者核对日志及进程，再移除遗留锁。
export async function withRepositoryLock<T>(root: string, action: () => Promise<T>): Promise<T> {
 const common = path.resolve(root, (await git(root, ["rev-parse", "--git-common-dir"])).stdout.trim());
 const lock = path.join(common, "dashbear-operation.lock");
 const handle = await fs.open(lock, "wx").catch(() => { throw new ResearchError("WORKSPACE_OPERATION_FAILED", "Repository operation lock exists; inspect journal and owner before recovery", { lock }); });
 await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
 try { return await action(); } finally { await handle.close(); await fs.rm(lock, { force: true }); }
}
