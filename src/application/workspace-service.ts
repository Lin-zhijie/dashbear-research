import { promises as fs } from "node:fs";
import { GitService } from "./git-service.js";
import { BaselineService } from "./baseline-service.js";
import { withRepositoryLock } from "../infrastructure/repository-state.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CallerIdentity, TopicTrace } from "../domain/types.js";
import type { RunRecord, WorkspaceMode } from "../domain/run.js";
import { digest } from "../domain/values.js";
import { ResearchError } from "../errors/research-error.js";
import { logKernelEvent } from "../audit/kernel-log.js";
import { assertInside, pathExists, removePathWithoutFollowingLinks } from "../infrastructure/filesystem.js";
import {
  createWorktree,
  gitRoot,
  headCommit,
  removeWorktree,
} from "../infrastructure/git.js";
import { KernelDatabase } from "../storage/database.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { requireActiveRun, requireRun, type RunWithTopic } from "./run-access.js";
import { ensureRunDirectory, removeRunTemporaryDirectoryIfEmpty, writeRunMirror } from "./run-files.js";
import { stampRunDiskFingerprint } from "./run-sync-service.js";

export interface PrepareWorkspaceCommand {
  runId: string;
  expectedVersion: number;
  mode: Exclude<WorkspaceMode, "none">;
  baseCommit?: string;
  baselineMode?: "head" | "working";
  untrackedPaths?: string[];
  refresh: boolean;
}

/** 候选 worktree 需要能访问依赖才能验证：只联接官方工作区已有、worktree 内缺失的目录。 */
const DEPENDENCY_LINK_NAMES = ["node_modules"] as const;

export interface LinkedDependency {
  name: string;
  source: string;
  target: string;
}

/**
 * 把官方工作区的依赖目录以联接方式接入候选 worktree。
 * 联接只删自身不删目标：内核在把目录交给 git 之前会先摘除联接（见 removeWorktree）。
 */
async function linkDependencies(
  workspaceRoot: string,
  worktreePath: string,
): Promise<LinkedDependency[]> {
  const linked: LinkedDependency[] = [];
  for (const name of DEPENDENCY_LINK_NAMES) {
    const source = path.join(workspaceRoot, name);
    const target = path.join(worktreePath, name);
    const sourceStat = await fs.lstat(source).catch(() => undefined);
    if (sourceStat === undefined || !sourceStat.isDirectory()) continue;
    const targetStat = await fs.lstat(target).catch(() => undefined);
    if (targetStat !== undefined) continue;
    try {
      // junction 在 Windows 上不需要特权；其它平台退化为目录符号链接。
      await fs.symlink(source, target, "junction");
      linked.push({ name, source, target });
    } catch (error) {
      logKernelEvent("workspace.dependency_link_failed", {
        name,
        source,
        target,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return linked;
}

export interface WorkspaceView {
  runId: string;
  runVersion: number;
  mode: Exclude<WorkspaceMode, "none">;
  workspacePath: string;
  baseCommit?: string;
  baselineId?: string;
  head?: string;
  candidateStatus: RunRecord["candidateStatus"];
  reused: boolean;
  /** 本次接入的依赖联接（相对 worktree 的名称）。 */
  linkedPaths?: string[];
}

export class WorkspaceService {
  readonly gitService: GitService;
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;

  constructor(private readonly database: KernelDatabase) {
    this.gitService = new GitService(database);
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
  }

  async prepare(
    caller: CallerIdentity,
    command: PrepareWorkspaceCommand,
    trace: TopicTrace,
    // 仅创建者可传入自己刚预留的记录，外部命令始终查已发布集合。
    reservation?: RunWithTopic,
  ): Promise<WorkspaceView> {
    const { run, topic } = reservation ?? requireActiveRun(
      this.runs,
      this.topics,
      command.runId,
    );
    if (run.version !== command.expectedVersion) {
      throw new ResearchError("RUN_VERSION_CONFLICT", "Run version does not match", {
        expectedVersion: command.expectedVersion,
        currentVersion: run.version,
      });
    }
    if (command.baselineMode === "working" && command.baseCommit) throw new ResearchError("VALIDATION_ERROR", "working baseline cannot be combined with baseCommit");
    trace.step("authorize_prepare_workspace", { mode: command.mode });

    if (command.mode === "direct") {
      const baseline = command.baselineMode === "working"
        ? await withRepositoryLock(topic.workspaceRoot, () => new BaselineService(this.database).capture(topic.workspaceRoot, topic.id, run.id, command.untrackedPaths)) : undefined;
      if (run.candidateStatus === "prepared" && run.candidatePath !== undefined) {
        await this.removeCandidate(topic.workspaceRoot, run);
      }
      const updated = this.runs.update(run.id, {
        expectedVersion: run.version,
        ...(baseline ? { baseCommit: baseline.snapshotCommit } : {}),
        candidateStatus: "direct",
        candidatePath: null,
        updatedAt: new Date().toISOString(),
      });
      await writeRunMirror(updated);
      await stampRunDiskFingerprint(this.runs, updated);
      return {
        runId: updated.id,
        runVersion: updated.version,
        mode: "direct",
        workspacePath: topic.workspaceRoot,
        ...(updated.baseCommit === undefined ? {} : { baseCommit: updated.baseCommit }),
        candidateStatus: updated.candidateStatus,
        reused: false,
        ...(baseline ? { baselineId: baseline.id, head: baseline.head } : {}),
      };
    }

    const root = await gitRoot(topic.workspaceRoot);
    if (path.resolve(root).toLowerCase() !== path.resolve(topic.workspaceRoot).toLowerCase()) {
      throw new ResearchError(
        "WORKSPACE_NOT_GIT",
        "The topic workspace root must itself be the Git repository root",
        { workspaceRoot: topic.workspaceRoot, gitRoot: root },
      );
    }
    let baseCommit = command.baseCommit ?? await headCommit(topic.workspaceRoot);
    if (!/^[0-9a-f]{40}$/i.test(baseCommit)) {
      throw new ResearchError("VALIDATION_ERROR", "baseCommit must be a full Git commit hash");
    }
    const candidatePath = assertInside(
      run.directoryPath,
      path.join(run.directoryPath, "tmp", "candidate-worktree"),
    );
    if (run.candidateStatus === "prepared" && run.candidatePath === candidatePath && !command.refresh && await pathExists(candidatePath)) {
      return {
        runId: run.id,
        runVersion: run.version,
        mode: "isolated",
        workspacePath: candidatePath,
        baseCommit: run.baseCommit ?? baseCommit,
        candidateStatus: run.candidateStatus,
        reused: true,
        ...(new BaselineService(this.database).latest(run.id) ? { baselineId: new BaselineService(this.database).latest(run.id)!.id, head: new BaselineService(this.database).latest(run.id)!.head } : {}),
      };
    }
    if (run.candidateStatus === "prepared" && run.candidatePath !== undefined) {
      await this.removeCandidate(topic.workspaceRoot, run);
    }
    if (run.candidateStatus === "prepared" && !command.refresh && run.baseCommit) baseCommit = run.baseCommit;
    let baseline: Awaited<ReturnType<BaselineService["capture"]>> | undefined;
    if (command.baselineMode === "working" && !(run.candidateStatus === "prepared" && !command.refresh && run.baseCommit)) {
      if (command.baseCommit) throw new ResearchError("VALIDATION_ERROR", "working baseline cannot be combined with baseCommit");
      baseline = await withRepositoryLock(topic.workspaceRoot, () => new BaselineService(this.database).capture(topic.workspaceRoot, topic.id, run.id, command.untrackedPaths));
      baseCommit = baseline.snapshotCommit;
    }
    const removedLinks = await removePathWithoutFollowingLinks(candidatePath);
    if (removedLinks.length > 0) {
      logKernelEvent("workspace.candidate_links_removed", { candidatePath, links: removedLinks });
    }
    await ensureRunDirectory(run, "tmp");
    await createWorktree(topic.workspaceRoot, candidatePath, baseCommit);
    const linkedDependencies = await linkDependencies(topic.workspaceRoot, candidatePath);
    if (linkedDependencies.length > 0) {
      logKernelEvent("workspace.dependencies_linked", {
        candidatePath,
        links: linkedDependencies.map(link => ({ name: link.name, source: link.source, target: link.target })),
      });
    }
    trace.step("create_candidate_worktree", {
      candidatePath,
      baseCommit,
      linked: linkedDependencies.map(link => link.name),
    });

    const updated = this.runs.update(run.id, {
      expectedVersion: run.version,
      baseCommit,
      candidatePath,
      candidateStatus: "prepared",
      updatedAt: new Date().toISOString(),
    });
    await writeRunMirror(updated);
    await stampRunDiskFingerprint(this.runs, updated);
    this.topics.insertAudit({
      eventId: `evt_${randomUUID()}`,
      traceId: trace.traceId,
      callerId: caller.id,
      callerKind: caller.kind,
      action: "RUN_WORKSPACE_PREPARED",
      topicId: topic.id,
      fromVersion: run.version,
      toVersion: updated.version,
      inputDigest: digest(command),
      details: {
        candidatePath,
        baseCommit,
        mode: "isolated",
        linkedPaths: linkedDependencies.map(link => link.name),
      },
      createdAt: updated.updatedAt,
    });
    return {
      runId: updated.id,
      runVersion: updated.version,
      mode: "isolated",
      workspacePath: candidatePath,
      baseCommit,
      candidateStatus: updated.candidateStatus,
      reused: false,
      linkedPaths: linkedDependencies.map(link => link.name),
      ...(baseline ? { baselineId: baseline.id, head: baseline.head } : {}),
    };
  }

  async removeCandidate(repositoryRoot: string, run: RunRecord): Promise<void> {
    if (run.candidatePath === undefined) return;
    if (await pathExists(run.candidatePath)) {
      try {
        await removeWorktree(repositoryRoot, run.candidatePath);
      } catch {
        // git 摘除失败时由内核自己删除；按 lstat 逐项处理，不进入联接指向的目标。
        const removedLinks = await removePathWithoutFollowingLinks(run.candidatePath);
        if (removedLinks.length > 0) {
          logKernelEvent("workspace.candidate_links_removed", { candidatePath: run.candidatePath, links: removedLinks });
        }
      }
    } else {
      await removeWorktree(repositoryRoot, run.candidatePath).catch(() => undefined);
    }
    await removeRunTemporaryDirectoryIfEmpty(run);
  }

  getRunRepository(): RunRepository {
    return this.runs;
  }

  getTopicRepository(): TopicRepository {
    return this.topics;
  }

  assertRunVisible(caller: CallerIdentity, runId: string): void {
    requireRun(this.runs, this.topics, runId);
  }
}
