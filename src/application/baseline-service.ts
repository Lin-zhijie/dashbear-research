import path from "node:path";
// H 为分支锚点；B 保留实际输入和暂存来源，不移动分支或用户索引。
import { randomUUID } from "node:crypto";
import { KernelDatabase } from "../storage/database.js";
import { git, gitRoot, headCommit } from "../infrastructure/git.js";
import { indexState, treeFiles, withTemporaryIndex, safePath, currentFile } from "../infrastructure/repository-state.js";
import { ResearchError } from "../errors/research-error.js";
export const excludedInput = /(^|\/)(runs|\.dashbear|node_modules|dist|tmp|\.git)(\/|$)|(^|\/)\.env($|\.)|\.(pem|key)$/i;
export class BaselineService {
 constructor(private readonly db: KernelDatabase) {}
 async capture(root: string, topicId: string, runId: string, untrackedPaths: string[] = []) {
  if (path.resolve(await gitRoot(root)).toLowerCase() !== path.resolve(root).toLowerCase()) throw new ResearchError("WORKSPACE_NOT_GIT", "Topic root must be repository root");
  const head = await headCommit(root);
  const branch = (await git(root, ["symbolic-ref", "--quiet", "HEAD"])).stdout.trim();
  const index = await indexState(root);
  const trackedRaw = (await git(root, ["ls-files", "-z"])).stdout;
  const tracked = trackedRaw.split("\0").filter(Boolean);
  const paths = [...new Set([...tracked, ...untrackedPaths])].filter(p => !excludedInput.test(p));
  for (const p of untrackedPaths) {
   await safePath(root, p);
   if (excludedInput.test(p) || !(await currentFile(root, p))) throw new ResearchError("PROTECTION_PATH_INVALID", "Untracked input must be a selected non-secret regular file", { path: p });
  }
  const identity = { GIT_AUTHOR_NAME: "DashBear baseline", GIT_AUTHOR_EMAIL: "baseline@localhost", GIT_COMMITTER_NAME: "DashBear baseline", GIT_COMMITTER_EMAIL: "baseline@localhost" };
  const snapshot = await withTemporaryIndex(root, async env => {
   await git(root, ["read-tree", "--empty"], { env });
   const before = Object.fromEntries(await Promise.all(paths.map(async p => [p, await currentFile(root, p)] as const)));
   for (const p of paths) if (before[p]) await git(root, ["add", "--", ":(literal)" + p], { env });
   const tree = (await git(root, ["write-tree"], { env })).stdout.trim();
   const commit = (await git(root, ["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", head, "-m", "DashBear immutable working baseline"], { env: identity })).stdout.trim();
   return { commit, tree, manifest: await treeFiles(root, tree) };
  });
  const id = "base_" + randomUUID();
  const rawInput = await withTemporaryIndex(root, async env => {
   await git(root, ["read-tree", "--empty"], { env });
   for (const [p, file] of Object.entries(snapshot.manifest)) {
    const raw = (await git(root, ["hash-object", "-w", "--no-filters", "--", await safePath(root, p)])).stdout.trim();
    await git(root, ["update-index", "--add", "--cacheinfo", file.mode, raw, p], { env });
   }
   const tree = (await git(root, ["write-tree"], { env })).stdout.trim();
   return (await git(root, ["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", head, "-m", "DashBear original input bytes"], { env: identity })).stdout.trim();
  });
  const rawIndex = (await git(root, ["hash-object", "-w", "--no-filters", "--", index.path])).stdout.trim();
  await git(root, ["update-ref", "refs/dashbear/raw-inputs/" + id, rawInput]);
  await git(root, ["update-ref", "refs/dashbear/raw-indexes/" + id, rawIndex]);
  const indexCommit = (await git(root, ["-c", "commit.gpgsign=false", "commit-tree", index.tree, "-p", head, "-m", "DashBear index provenance"], { env: identity })).stdout.trim();
  await git(root, ["update-ref", "refs/dashbear/baselines/" + id, snapshot.commit]);
  await git(root, ["update-ref", "refs/dashbear/indexes/" + id, indexCommit]);
  const createdAt = new Date().toISOString();
  this.db.connection.prepare("INSERT INTO git_baselines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, topicId, runId, head, branch, snapshot.commit, index.tree, JSON.stringify({ files: snapshot.manifest, rawInput, rawIndex, selectedUntracked: untrackedPaths, indexSha256: index.sha256, excludedTracked: tracked.filter(p => excludedInput.test(p)) }), createdAt);
  return { id, head, branch, snapshotCommit: snapshot.commit, tree: snapshot.tree, createdAt };
 }
 latest(runId: string): { id: string; head: string; snapshot_commit: string; branch: string } | undefined {
  return this.db.connection.prepare("SELECT * FROM git_baselines WHERE run_id = ? ORDER BY created_at DESC LIMIT 1").get(runId) as never;
 }
}
