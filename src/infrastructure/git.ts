import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { ResearchError } from "../errors/research-error.js";
import { logKernelEvent } from "../audit/kernel-log.js";
import { removeLinksWithin } from "./filesystem.js";

const execFileAsync = promisify(execFile);

export interface GitResult {
  stdout: string;
  stderr: string;
}

/** 文本与二进制 Git 调用共用同一命令级身份边界，不修改用户全局配置。 */
export function gitCommandArgs(cwd: string, args: string[]): string[] {
  return ["-c", `safe.directory=${path.resolve(cwd).replaceAll("\\", "/")}`, ...args];
}

export async function git(
  cwd: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    maxBuffer?: number;
  } = {},
): Promise<GitResult> {
  try {
    // 服务身份与仓库所有者可以不同。只在本次已授权 cwd 上建立信任，
    // 不写全局 safe.directory，也不使用通配符放开其他项目。
    const result = await execFileAsync("git", gitCommandArgs(cwd, args), {
      cwd,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: options.maxBuffer ?? 50 * 1024 * 1024,
      ...(options.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (error) {
    const failed = error as Error & { stdout?: string; stderr?: string; code?: number };
    throw new ResearchError(
      "WORKSPACE_OPERATION_FAILED",
      `Git command failed: git ${args.join(" ")}`,
      {
        stdout: failed.stdout ?? "",
        stderr: failed.stderr ?? "",
        exitCode: failed.code,
      },
    );
  }
}

export async function gitRoot(cwd: string): Promise<string> {
  const result = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return result.stdout.trim();
}

export async function headCommit(cwd: string): Promise<string> {
  const result = await git(cwd, ["rev-parse", "HEAD"]);
  return result.stdout.trim();
}

export async function createWorktree(
  repositoryRoot: string,
  worktreePath: string,
  baseCommit: string,
): Promise<void> {
  await git(repositoryRoot, ["worktree", "add", "--detach", worktreePath, baseCommit]);
}

export async function removeWorktree(repositoryRoot: string, worktreePath: string): Promise<void> {
  // git worktree remove --force 会跟随联接删除目标内容：先由内核摘除联接，摘除失败就不交给 git。
  const removedLinks = await removeLinksWithin(worktreePath);
  if (removedLinks.length > 0) {
    logKernelEvent("workspace.links_removed_before_worktree_removal", {
      worktreePath,
      links: removedLinks.map(link => ({ path: link.path, ...(link.target === undefined ? {} : { target: link.target }) })),
    });
  }
  await git(repositoryRoot, ["worktree", "remove", "--force", worktreePath]);
  await git(repositoryRoot, ["worktree", "prune"]);
}

export async function applyPatchCheck(
  cwd: string,
  patchPath: string,
  reverse = false,
  excludePaths: readonly string[] = [],
): Promise<void> {
  const args = ["apply", "--check"];
  if (reverse) args.push("--reverse");
  // 已由三方合并写好的路径不再交给 git apply，避免按旧前像二次覆盖。
  for (const entry of excludePaths) args.push(`--exclude=${entry}`);
  args.push(patchPath);
  await git(cwd, args);
}

export async function applyPatch(
  cwd: string,
  patchPath: string,
  reverse = false,
  excludePaths: readonly string[] = [],
): Promise<void> {
  const args = ["apply", "--whitespace=nowarn"];
  if (reverse) args.push("--reverse");
  for (const entry of excludePaths) args.push(`--exclude=${entry}`);
  args.push(patchPath);
  await git(cwd, args);
}
