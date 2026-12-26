// Git 历史是只读语义：内核只读取课题仓库的提交时间线，不执行提交、不记录发布收据。
// 提交由用户或 Agent 用原生 git 完成；内核不提供提交、推送或历史改写能力。
import path from "node:path";
import { KernelDatabase } from "../storage/database.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { requireTopic } from "./research-access.js";
import type { CallerIdentity, TopicTrace, TopicRecord } from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";
import { git } from "../infrastructure/git.js";

export interface CommitTopicView {
 topicId: string;
 title: string;
 status: string;
 workspaceRoot: string;
 branch?: string;
 head?: string;
 uncommittedCount?: number;
 commitCount: number;
 error?: string;
}

export interface CommitSummary {
 commit: string;
 shortCommit: string;
 topicId: string;
 topicTitle: string;
 subject: string;
 body: string;
 authorName: string;
 authorEmail: string;
 authorDate: string;
 committerName: string;
 committedAt: string;
 parents: string[];
 filesChanged: number;
 insertions: number;
 deletions: number;
}

export interface CommitListResult {
 topics: CommitTopicView[];
 items: CommitSummary[];
 hasMore: boolean;
}

export interface CommitFileView {
 path: string;
 status: string;
 insertions: number;
 deletions: number;
 binary: boolean;
}

export interface CommitDetail extends Pick<CommitSummary, "filesChanged" | "insertions" | "deletions"> {
 topic: { id: string; title: string; workspaceRoot: string };
 commit: string;
 shortCommit: string;
 subject: string;
 body: string;
 authorName: string;
 authorEmail: string;
 authorDate: string;
 committerName: string;
 committedAt: string;
 parents: string[];
 files: CommitFileView[];
 patch: string;
 patchTruncated: boolean;
}

interface CommitRecord {
 commit: string;
 shortCommit: string;
 authorName: string;
 authorEmail: string;
 authorDate: string;
 committerName: string;
 committedAt: string;
 committedAtMs: number;
 parents: string[];
 subject: string;
 body: string;
 filesChanged: number;
 insertions: number;
 deletions: number;
}

export class GitService {
 private readonly topics: TopicRepository;

 constructor(database: KernelDatabase) {
  this.topics = new TopicRepository(database.connection);
 }

 // 只读历史：按课题读取 Git 历史，不做任何 Git 写入，也不合并内核收据。
 async listCommits(_caller: CallerIdentity, input: { topicId?: string | undefined; limit: number; search?: string | undefined }, trace: TopicTrace): Promise<CommitListResult> {
  const topics = input.topicId === undefined
   ? this.topics.list({ limit: 200 })
   : [requireTopic(this.topics, input.topicId)];
  const views: CommitTopicView[] = [];
  const entries: Array<{ at: number; order: number; item: CommitSummary }> = [];
  for (const topic of topics) {
   try {
    const result = await this.readTopicCommits(topic, input.limit, input.search);
    views.push(result.view);
    entries.push(...result.commits);
   } catch (error) {
    // 单个课题不可读不能掩盖其他课题的历史；错误在课题条目中如实呈现。
    views.push({ topicId: topic.id, title: topic.title, status: topic.status, workspaceRoot: topic.workspaceRoot, commitCount: 0, error: error instanceof Error ? error.message : String(error) });
   }
  }
  // 同秒提交保留 Git 自身的新旧顺序，跨课题同秒再按哈希稳定排序。
  entries.sort((left, right) => right.at - left.at || left.order - right.order || String(left.item.commit).localeCompare(String(right.item.commit)));
  const items = entries.slice(0, input.limit).map(entry => ({ ...entry.item, body: entry.item.body.slice(0, 600) }));
  trace.step("read_commit_history", { topics: topics.length, commits: items.length });
  return { topics: views, items, hasMore: entries.length > items.length };
 }

 async getCommit(_caller: CallerIdentity, input: { topicId: string; commit: string }, trace: TopicTrace): Promise<CommitDetail> {
  const topic = requireTopic(this.topics, input.topicId);
  const root = topic.workspaceRoot;
  await this.requireRepositoryRoot(root);
  const resolved = await git(root, ["rev-parse", "--verify", "--quiet", `${input.commit}^{commit}`]).then(result => result.stdout.trim(), () => "");
  if (!/^[0-9a-f]{40}$/i.test(resolved)) throw new ResearchError("VALIDATION_ERROR", "Commit was not found in the topic repository", { topicId: topic.id, commit: input.commit });
  const meta = await git(root, ["-c", "core.quotePath=false", "show", "--no-patch", "--no-decorate", "--date=iso-strict", `--pretty=format:${GitService.commitFormat}`, resolved]);
  const record = this.parseCommitLog(meta.stdout)[0];
  if (record === undefined) throw new ResearchError("WORKSPACE_OPERATION_FAILED", "Commit metadata could not be read", { commit: resolved });
  const [numstat, nameStatus, patch] = await Promise.all([
   git(root, ["-c", "core.quotePath=false", "diff-tree", "-r", "--root", "--no-renames", "--numstat", resolved]),
   git(root, ["-c", "core.quotePath=false", "diff-tree", "-r", "--root", "--no-renames", "--name-status", resolved]),
   git(root, ["-c", "core.quotePath=false", "show", "--format=%H", "--no-color", "--no-renames", "--unified=3", "--patch", resolved], { maxBuffer: 20 * 1024 * 1024 }),
  ]);
  const statusByPath = new Map<string, string>();
  for (const line of nameStatus.stdout.split("\n")) {
   if (line.trim().length === 0) continue;
   const [status, filePath] = line.split("\t");
   if (status === undefined || filePath === undefined) continue;
   statusByPath.set(filePath.trim(), status.trim());
  }
  const files = numstat.stdout.split("\n").filter(line => line.trim().length > 0).map(line => {
   const [added, removed, filePath] = line.split("\t");
   const file = (filePath ?? "").trim();
   const insertions = Number.parseInt(added ?? "", 10);
   const deletions = Number.parseInt(removed ?? "", 10);
   return {
    path: file,
    status: statusByPath.get(file) ?? "M",
    insertions: Number.isFinite(insertions) ? insertions : 0,
    deletions: Number.isFinite(deletions) ? deletions : 0,
    binary: added === "-" || removed === "-",
   };
  }).filter(file => file.path.length > 0);
  const patchText = patch.stdout;
  const patchTruncated = patchText.length > 200_000;
  trace.step("read_commit_detail", { commit: resolved, files: files.length });
  const { committedAtMs: _committedAtMs, ...commit } = record;
  return {
   topic: { id: topic.id, title: topic.title, workspaceRoot: root },
   ...commit,
   // Metadata comes from --no-patch. Only diff-tree has the line counts.
   filesChanged: files.length,
   insertions: files.reduce((sum, file) => sum + file.insertions, 0),
   deletions: files.reduce((sum, file) => sum + file.deletions, 0),
   files,
   patch: patchTruncated ? patchText.slice(0, 200_000) : patchText,
   patchTruncated,
  };
 }

 private static readonly commitFormat = "%x1e%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%cn%x1f%cI%x1f%P%x1f%s%x1f%b%x1f";

 private async requireRepositoryRoot(root: string): Promise<void> {
  const top = await git(root, ["rev-parse", "--show-toplevel"]).then(result => result.stdout.trim(), () => "");
  if (top.length === 0 || path.resolve(top).toLowerCase() !== path.resolve(root).toLowerCase()) throw new ResearchError("WORKSPACE_NOT_GIT", "Topic workspace must be a Git repository root", { workspaceRoot: root });
 }

 private commitLogQueries(limit: number, search: string | undefined): string[][] {
  const query = (maxCount: number, extra: string[]) => ["-c", "core.quotePath=false", "log", `--max-count=${maxCount}`, "--no-decorate", "--no-renames", "--numstat", "--date=iso-strict", `--pretty=format:${GitService.commitFormat}`, ...extra];
  const trimmed = search?.trim();
  if (trimmed === undefined || trimmed.length === 0) return [query(limit, [])];
  // 哈希前缀按修订解析；文本同时匹配提交说明与作者，两次查询按提交去重。
  if (/^[0-9a-f]{4,40}$/i.test(trimmed)) return [query(limit, []), query(1, [`${trimmed}^{commit}`])];
  return [query(limit, ["--regexp-ignore-case", `--grep=${trimmed}`]), query(limit, ["--regexp-ignore-case", `--author=${trimmed}`])];
 }

 private parseCommitLog(output: string): CommitRecord[] {
  const records: CommitRecord[] = [];
  for (const raw of output.split("\u001e")) {
   if (raw.trim().length === 0) continue;
   const fields = raw.split("\u001f");
   if (fields.length < 11) continue;
   const commit = fields[0] ?? "";
   const committerDate = fields[6] ?? "";
   const committedAtMs = Date.parse(committerDate);
   let filesChanged = 0;
   let insertions = 0;
   let deletions = 0;
   for (const line of (fields[10] ?? "").split("\n")) {
    if (line.trim().length === 0) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    filesChanged += 1;
    const added = Number.parseInt(parts[0] ?? "", 10);
    const removed = Number.parseInt(parts[1] ?? "", 10);
    if (Number.isFinite(added)) insertions += added;
    if (Number.isFinite(removed)) deletions += removed;
   }
   records.push({
    commit,
    shortCommit: fields[1] ?? "",
    authorName: fields[2] ?? "",
    authorEmail: fields[3] ?? "",
    authorDate: fields[4] ?? "",
    committerName: fields[5] ?? "",
    committedAt: committerDate,
    committedAtMs: Number.isNaN(committedAtMs) ? 0 : committedAtMs,
    parents: (fields[7] ?? "").split(" ").filter(Boolean),
    subject: fields[8] ?? "",
    body: fields[9] ?? "",
    filesChanged,
    insertions,
    deletions,
   });
  }
  return records;
 }

 private async readTopicCommits(topic: TopicRecord, limit: number, search: string | undefined): Promise<{ view: CommitTopicView; commits: Array<{ at: number; order: number; item: CommitSummary }> }> {
  const root = topic.workspaceRoot;
  await this.requireRepositoryRoot(root);
  const queries = this.commitLogQueries(limit + 1, search);
  // 全部只读 git 查询一次并行发出，且 status 采用 --untracked-files=normal 避免深度遍历未跟踪大目录。
  const [branch, head, uncommittedCount, commitCount, queryOutputs] = await Promise.all([
   git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]).then(result => result.stdout.trim(), () => "detached"),
   git(root, ["rev-parse", "HEAD"]).then(result => result.stdout.trim(), () => undefined),
   // 内核元数据与运行产物不计入“未提交改动”，避免把 runs/ 与 .dashbear/ 噪声当成待提交内容。
   git(root, ["status", "--porcelain=v1", "--untracked-files=normal"]).then(result => result.stdout.split("\n").filter(line => line.trim().length > 0 && !/^(?:")?(?:runs|\.dashbear|node_modules|dist|tmp)\//.test(line.slice(3).trim())).length, () => 0),
   this.countTopicCommits(root, search),
   Promise.all(
    queries.map(async (args, index) => {
     try {
      return (await git(root, args, { maxBuffer: 100 * 1024 * 1024 })).stdout;
     } catch (error) {
      if (index === 0) throw error;
      return "";
     }
    }),
   ),
  ]);
  const collected = new Map<string, { at: number; order: number; item: CommitSummary }>();
  let order = 0;
  for (const output of queryOutputs) {
   if (!output) continue;
   for (const record of this.parseCommitLog(output)) {
    if (collected.has(record.commit)) continue;
    const { committedAtMs, ...summary } = record;
    collected.set(record.commit, {
     at: committedAtMs,
     order: order++,
     item: { ...summary, topicId: topic.id, topicTitle: topic.title },
    });
   }
  }
  return {
   view: {
    topicId: topic.id,
    title: topic.title,
    status: topic.status,
    workspaceRoot: root,
    branch,
    ...(head === undefined ? {} : { head }),
    uncommittedCount,
    commitCount,
   },
   commits: [...collected.values()],
  };
 }

 private commitCountQueries(search: string | undefined): string[][] {
  const query = (extra: string[]) => ["-c", "core.quotePath=false", "log", "--format=%H", ...extra];
  const trimmed = search?.trim();
  if (trimmed === undefined || trimmed.length === 0) return [query([])];
  // 与 commitLogQueries 保持同一组查询条件，只是不带 --max-count，避免计数与列表描述不同集合。
  if (/^[0-9a-f]{4,40}$/i.test(trimmed)) return [query([]), query([`${trimmed}^{commit}`])];
  return [query(["--regexp-ignore-case", `--grep=${trimmed}`]), query(["--regexp-ignore-case", `--author=${trimmed}`])];
 }

 private async countTopicCommits(root: string, search: string | undefined): Promise<number> {
  const commits = new Set<string>();
  for (const [index, args] of this.commitCountQueries(search).entries()) {
   let output: string;
   try { output = (await git(root, args, { maxBuffer: 100 * 1024 * 1024 })).stdout; }
   catch (error) {
    // 与读取条目一致：首个查询失败代表仓库不可读；附加查询无匹配时只忽略该条件。
    if (index === 0) throw error;
    continue;
   }
   for (const line of output.split("\n")) {
    const commit = line.trim();
    if (commit.length > 0) commits.add(commit);
   }
  }
  return commits.size;
 }
}
