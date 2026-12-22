import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { CallerIdentity, TopicRecord, TopicTrace } from "../domain/types.js";
import {
  visibleRun,
  type AcceptanceHistory,
  type PatchRecord,
  type RunHealth,
  type RunQueue,
  type RunRecord,
  type RunSyncOrigin,
} from "../domain/run.js";
import type { RunProgressRecord } from "../domain/run-progress.js";
import { ResearchError } from "../errors/research-error.js";
import { assertInside, listLinksWithin, writeJsonAtomic, writeTextAtomic } from "../infrastructure/filesystem.js";
import { git, headCommit, removeWorktree } from "../infrastructure/git.js";
import { matchingFiles, withTemporaryIndex } from "../infrastructure/repository-state.js";
import { KernelDatabase } from "../storage/database.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { inspectParentIndex, blocksClose, isAdvisoryReadme, ReadmeService, type ReadmeRequirement } from "./readme-service.js";
import { inspectRegistrations, type UncheckedPath } from "./run-reconciliation.js";
import { requireRun } from "./run-access.js";
import { requireTopic } from "./research-access.js";
import { repairAssetIndex, RunIndexService, writeIndex, type IndexAsset } from "./run-index-service.js";
import { loadGovernanceThresholds, type GovernanceThresholds } from "./governance-config.js";
import {
  AUTO_ARCHIVE_AFTER_HOURS,
  SUSPEND_AFTER_HOURS,
} from "./governance-thresholds.js";
import { inspectDirectoryLinks, type ArchiveLinkImpact } from "./archive-link-impact.js";
import { writeRunMirror } from "./run-files.js";
import { classifyRunQueue, hasUnlandedPatch, isSuspendableQueue } from "./run-queue.js";
import {
  STANDARD_RUN_ROOTS,
  RunSyncService,
  stampRunDiskFingerprint,
  type SyncTopicResult,
} from "./run-sync-service.js";

/** 阈值常量集中在 governance-thresholds.ts；这里继续导出旧名字，保持既有引用与文档一致。 */
export { AUTO_ARCHIVE_AFTER_HOURS, SUSPEND_AFTER_HOURS };
/** 并发信号的统计窗口：这个时长内在课题有活动的不同调用方数量。 */
const ACTIVE_CALLER_WINDOW_HOURS = 24;
/** 主干自基线以来前进到这个提交数时，归档紧迫度升为高。 */
const DRIFT_HIGH_COMMITS = 10;

export type ChecklistStatus = "pass" | "warning" | "fail";

export interface RunChecklistItem {
  id: string;
  label: string;
  status: ChecklistStatus;
  detail: string;
}

interface PageFacts {
  acceptance: Map<string, AcceptanceHistory>;
  paths: Map<string, Set<string>>;
  activeCallers: number;
  thresholds: Promise<GovernanceThresholds>;
  readmes: Map<string, Promise<ReadmeRequirement>>;
}

export interface RunSummary {
  acceptanceHistory: AcceptanceHistory;
  run: ReturnType<typeof visibleRun>;
  queue: RunQueue;
  health: RunHealth;
  attentionReasons: string[];
  /** 是否已被内核挂起（长期未活动）；挂起只是标记，不阻止任何写操作。 */
  suspended: boolean;
  suspendedAt?: string;
  /** 距离最近一次真实活动的小时数。 */
  idleHours: number;
  lastActivityAt: string;
  progress: {
    summary: string;
    updatedAt: string;
    completed: number;
    inProgress: number;
    nextSteps: number;
    nextStepPreview?: string;
  };
  patches: {
    total: number;
    created: number;
    validated: number;
    applied: number;
    reversed: number;
    /** 未落地数量：已创建、已校验或已回退的 patch。 */
    unlanded: number;
    /** 后像漂移数量：已落地但后像已被后续修改覆盖，只作为体检事实。 */
    driftChecked: boolean;
    drifted: number;
    driftedPatchIds: string[];
  };
  workspace: {
    state: "none" | "direct" | "prepared" | "missing" | "orphaned";
    registered: boolean;
    dirtyPaths: string[];
    uncoveredPaths: string[];
    releaseReady: boolean;
  };
  readmes: {
    reportScope: "body" | "full";
    total: number;
    incomplete: number;
    missingAssets: string[];
    danglingAssets: string[];
  };
  checklist: RunChecklistItem[];
  /** 并发与漂移信号：内核计算并暴露，Agent 不自己猜归档时机。 */
  signals: {
    baseDrift: { checked: boolean; baseCommit?: string; head?: string; commits: number; drifted: boolean };
    overlappingPaths: string[];
    activeCallers: number;
    archiveUrgency: "low" | "medium" | "high";
    reasons: string[];
  };
  /** 面向管理台的一行行动建议，不替代 checklist 和 attentionReasons。 */
  nextAction: string;
  /** 本机创建/接手（local）或由工作区只读同步导入（imported）。 */
  syncOrigin: RunSyncOrigin;
  /** 磁盘标准目录中当前是否找不到该 Run 目录。 */
  directoryMissing: boolean;
}

export interface ReconcileRunsCommand {
  topicId: string;
  dryRun: boolean;
  repairIndexes: boolean;
  quarantineUnregistered: boolean;
  /** 是否在本次对账中强制从工作区磁盘重新同步已签发 Run。 */
  syncFromDisk?: boolean;
  /** 与 syncFromDisk 配合：是否重新导入本机曾删除登记（存在 tombstone）的 Run。 */
  includeTombstoned?: boolean;
  reason: string;
}

export interface ReleaseWorkspaceCommand {
  runId: string;
  expectedVersion: number;
  reason: string;
}

interface DirtyEntry {
  status: string;
  path: string;
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hoursSince(value: string, now = new Date()): number {
  return Math.max(0, (now.getTime() - new Date(value).getTime()) / 3_600_000);
}

function parseStatusEntries(output: string): DirtyEntry[] {
  const entries = output.split("\0").filter(Boolean);
  const result: DirtyEntry[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const status = entry.slice(0, 2);
    let file = entry.slice(3);
    if (status[0] === "R" || status[0] === "C") {
      index += 1;
      file = entries[index] ?? file;
    }
    result.push({ status, path: file.replaceAll("\\", "/") });
  }
  return result;
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(() => true, () => false);
}

function checklist(
  id: string,
  label: string,
  status: ChecklistStatus,
  detail: string,
): RunChecklistItem {
  return { id, label, status, detail };
}

function nextActionFor(
  run: RunRecord,
  queue: RunQueue,
  checklist: readonly RunChecklistItem[],
  progress: RunProgressRecord | undefined,
  workspace: RunSummary["workspace"],
  thresholds: GovernanceThresholds,
): string {
  if (run.directoryMissing === true) {
    return "磁盘标准目录中找不到该 Run 目录（可能切换了分支或远端已移除）；切回对应分支或运行对账处理。";
  }
  if (queue === "archived") return "无需操作；可在详情中核对归档完整性。";
  if (queue === "suspended") {
    return `超过 ${thresholds.suspendAfterHours} 小时没有真实活动，已被内核挂起；用 research_resume_run 拉起继续，或确认无遗留后归档。`;
  }
  if (workspace.state === "missing" || workspace.state === "orphaned") {
    return "独享 worktree 缺失或登记异常；用 research_prepare_run_workspace 重建。";
  }
  // 队列先于关闭清单给出指引：清单的失败项是体检事实，不应盖住「下一步该由谁做什么」。
  if (queue === "unlanded") {
    return "有 patch 尚未落地：应用它、继续叠加生成增量 patch，或确认不再需要后回退。";
  }
  const guidance = progress?.nextSteps[0] ?? progress?.inProgress[0];
  if (guidance !== undefined && guidance.trim().length > 0) return guidance;
  const failed = checklist.find(item => item.status === "fail");
  if (failed !== undefined) return `${failed.label}：${failed.detail}`;
  return "继续执行并更新进展。";
}
export class RunGovernanceService {
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly progress: RunProgressRepository;
  private readonly governance: RunGovernanceRepository;
  private readonly readmes: ReadmeService;
  private readonly indexes = new RunIndexService();
  readonly sync: RunSyncService;

  constructor(private readonly database: KernelDatabase) {
    this.readmes = new ReadmeService(database);
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
    this.progress = new RunProgressRepository(database.connection);
    this.governance = new RunGovernanceRepository(database.connection);
    this.sync = new RunSyncService(database);
  }

  async refreshIndexes(topic: TopicRecord, pendingRuns?: readonly RunRecord[]): Promise<string[]> {
    return this.indexes.refresh(topic, pendingRuns ?? this.runs.listByTopic(topic.id));
  }

  /**
   * 队列与体检摘要。drift=true 时额外核对已落地 patch 的后像是否仍然成立；
   * 列表路径不做这项核对（逐文件哈希代价高），详情与拉起路径才做。
   */
  /** 同页共享公共索引和并发信号，作用域只到本次请求结束。 */
  async summarizePage(rows: RunRecord[], topics: Map<string, TopicRecord>): Promise<RunSummary[]> {
    const now = new Date();
    const facts = new Map<string, PageFacts>();
    return Promise.all(rows.map(run => {
      const topic = topics.get(run.topicId)!;
      let page = facts.get(topic.id);
      if (!page) {
        page = {
          acceptance: this.topics.acceptanceHistories(topic.id, rows),
          paths: this.runs.activePatchPaths(topic.id),
          activeCallers: this.topics.countActiveCallers(topic.id,
            new Date(now.getTime() - ACTIVE_CALLER_WINDOW_HOURS * 3_600_000).toISOString()),
          thresholds: loadGovernanceThresholds(topic.workspaceRoot),
          readmes: new Map(),
        };
        facts.set(topic.id, page);
      }
      return this.summarize(run, topic, now, { page });
    }));
  }

  async summarize(
    run: RunRecord,
    topic: TopicRecord,
    now = new Date(),
    options: { drift?: boolean; baseDrift?: boolean; page?: PageFacts; patches?: PatchRecord[]; readmes?: ReadmeRequirement[] } = {},
  ): Promise<RunSummary> {
    const progress = this.progress.findByRunId(run.id);
    const patches = options.patches ?? this.runs.listPatches(run.id);
    const [readmes, workspace, thresholds] = await Promise.all([
      options.readmes ?? this.readmes.inspectRun(topic, run, options.page?.readmes),
      this.inspectWorkspace(run, topic, patches),
      options.page?.thresholds ?? loadGovernanceThresholds(topic.workspaceRoot),
    ]);
    const acceptanceHistory = (options.page?.acceptance ?? this.topics.acceptanceHistories(topic.id, [run])).get(run.id)!;
    const checklist = this.buildChecklist(run, patches, readmes, workspace, acceptanceHistory);
    // 队列只由 patch 状态与归档状态得出；AI 不声明任何队列状态。
    const queue = classifyRunQueue(run, patches);
    const { driftedPatchIds, checked } = options.drift === true
      ? await this.inspectPatchDrift(topic, patches)
      : { driftedPatchIds: [], checked: false };
    const attentionReasons = this.attentionReasons(
      run, topic, progress, patches, readmes, workspace, queue, now, thresholds, driftedPatchIds,
    );
    const health = this.health(run, checklist, attentionReasons, now);
    const signals = await this.signals(run, topic, patches, workspace, now, options.baseDrift === true, options.page);
    return {
      run: visibleRun(run),
      acceptanceHistory,
      queue,
      health,
      attentionReasons,
      suspended: run.suspendedAt !== undefined,
      ...(run.suspendedAt === undefined ? {} : { suspendedAt: run.suspendedAt }),
      idleHours: Math.round(hoursSince(run.lastActivityAt, now) * 10) / 10,
      lastActivityAt: run.lastActivityAt,
      progress: {
        summary: progress?.summary ?? "进展报告缺失",
        updatedAt: progress?.updatedAt ?? run.updatedAt,
        completed: progress?.completed.length ?? 0,
        inProgress: progress?.inProgress.length ?? 0,
        nextSteps: progress?.nextSteps.length ?? 0,
        ...(progress?.nextSteps[0] === undefined ? {} : { nextStepPreview: progress.nextSteps[0] }),
      },
      patches: {
        total: patches.length,
        created: patches.filter(patch => patch.status === "created").length,
        validated: patches.filter(patch => patch.status === "validated").length,
        applied: patches.filter(patch => patch.status === "applied").length,
        reversed: patches.filter(patch => patch.status === "reversed").length,
        unlanded: patches.filter(patch => patch.status !== "applied").length,
        driftChecked: checked,
        drifted: driftedPatchIds.length,
        driftedPatchIds,
      },
      workspace,
      readmes: {
        reportScope: options.page && !options.readmes ? "body" : "full",
        total: readmes.length,
        incomplete: readmes.filter(requirement => requirement.status !== "complete").length,
        missingAssets: readmes.flatMap(requirement => requirement.missingAssets.map(asset => `${requirement.scope}:${asset}`)),
        danglingAssets: readmes.flatMap(requirement => requirement.danglingAssets.map(asset => `${requirement.scope}:${asset}`)),
      },
      checklist,
      signals,
      nextAction: nextActionFor(run, queue, checklist, progress, workspace, thresholds),
      syncOrigin: run.syncOrigin ?? "local",
      directoryMissing: run.directoryMissing === true,
    };
  }

  async reconcile(caller: CallerIdentity, command: ReconcileRunsCommand, trace: TopicTrace) {
    const topic = requireTopic(this.topics, command.topicId);
    const applied: string[] = [];
    let linkImpact: ArchiveLinkImpact | undefined;
    let syncSummary: SyncTopicResult | undefined;
    if (!command.dryRun && command.syncFromDisk === true) {
      syncSummary = await this.sync.syncTopic(topic, {
        force: true,
        includeTombstoned: command.includeTombstoned === true,
      });
      if (syncSummary.imported > 0) applied.push(`sync:imported=${syncSummary.imported}`);
      if (syncSummary.migrated > 0) applied.push(`sync:migrated=${syncSummary.migrated}`);
      if (syncSummary.updated > 0) applied.push(`sync:updated=${syncSummary.updated}`);
    }
    // 显式对账仍需看见占位，避免把未完成的本机目录当作未登记资产。
    const runs = this.runs.listByTopic(topic.id, "registered");
    const pendingCreations = this.runs.pendingCreations(topic.id).map(({ runId, relativeDirectory }) =>
      ({ runId, relativeDirectory, reason: "尚无完成确认，可能仍在写入或已经中断，不自动重放或补建" }));
    const { otherDirectories, inspected, findings } = await inspectRegistrations(topic, runs);
    const { missingDirectories, duplicateRunIds, inaccessible, identityConflicts, metadataIssues, nameIssues } = findings;
    // 无 Git 或 Git 不可读时仍可核对登记。预演不把未检查的目录列为可隔离。
    const paths = await this.worktreePaths(topic.workspaceRoot).catch(error => {
      if (!command.dryRun) throw error;
      inaccessible.push({ path: ".git", reason: String(error) });
      return undefined;
    });
    const { unregistered, importable } = this.scanUnregistered(topic, otherDirectories, paths);
    const worktrees = await this.scanWorktrees(topic, runs, paths ?? [], command.dryRun ? inaccessible : undefined);
    const { indexIssues, readmeIssues } = await this.scanReadmeIssues(topic, runs, inaccessible, inspected);
    const tombstones = this.governance.listTombstones(topic.id);
    if (!command.dryRun) {
      if (command.quarantineUnregistered) {
        // 严禁隔离带合法 run.json 的目录（importable）：只隔离真正无合法 run.json 且无 worktree 的目录。
        const siblings = runs.filter(run => run.status === "active" && !run.directoryMissing)
          .map(run => run.directoryPath);
        for (const item of unregistered.filter(entry => entry.worktreeFree)) {
          const { target, impact } = await this.quarantineDirectory(topic, item.path, siblings);
          const action = `quarantine:${item.relativeDirectory}->${target}`;
          if (!impact) {
            applied.push(action);
            continue;
          }
          // 保留 applied 的字符串契约，按目录给出计数。完整清单同时进入响应和审计。
          const { incoming, outgoing, unchecked = [] } = impact;
          applied.push(`${action} linkImpact:incoming=${incoming.length},outgoing=${outgoing.length},unchecked=${unchecked.length}`);
          linkImpact ??= { incoming: [], outgoing: [] };
          for (const change of incoming) linkImpact.incoming.push(change);
          for (const change of outgoing) linkImpact.outgoing.push(change);
          if (unchecked.length) linkImpact.unchecked = [...new Set([...(linkImpact.unchecked ?? []), ...unchecked])];
        }
      }
      if (command.repairIndexes) {
        const written = await this.indexes.refresh(topic, this.runs.listByTopic(topic.id));
        applied.push(...written.map(file => `index:${path.relative(topic.workspaceRoot, file).replaceAll("\\", "/")}`));
        for (const run of runs) {
          if (run.directoryMissing === true) continue;
          for (const requirement of await this.readmes.inspectRun(topic, run)) {
            if (requirement.scope !== "run" && await repairAssetIndex(requirement.path)) {
              applied.push(`readme-index:${path.relative(topic.workspaceRoot, requirement.path).replaceAll("\\", "/")}`);
            }
          }
        }
      }
      this.topics.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: "RUN_RECONCILE_APPLIED",
        topicId: topic.id,
        inputDigest: sha256(JSON.stringify(command)),
        details: { applied, ...(linkImpact ? { linkImpact } : {}) },
        createdAt: new Date().toISOString(),
      });
    }
    trace.step("reconcile_runs", {
      topicId: topic.id,
      dryRun: command.dryRun,
      unregistered: unregistered.length,
      importable: importable.length,
      missingDirectories: missingDirectories.length,
      worktrees: worktrees.length,
      indexIssues: indexIssues.length,
      readmeIssues: readmeIssues.length,
    });
    return {
      topicId: topic.id,
      dryRun: command.dryRun,
      counts: {
        registeredRuns: runs.length,
        pendingCreations: pendingCreations.length,
        unregisteredDirectories: unregistered.length,
        importableDirectories: importable.length,
        missingDirectories: missingDirectories.length,
        duplicateRunIds: duplicateRunIds.length,
        inaccessible: inaccessible.length,
        identityConflicts: identityConflicts.length,
        metadataIssues: metadataIssues.length,
        nameIssues: nameIssues.length,
        worktrees: worktrees.length,
        indexIssues: indexIssues.length,
        readmeIssues: readmeIssues.length,
        tombstones: tombstones.length,
      },
      unregistered,
      importable,
      ...findings,
      pendingCreations,
      ...(command.dryRun ? { preview: {
        missingDirectories: "核实挂载和备份，不补建、不改登记。",
        inaccessible: "恢复访问后再次核对，不能据此判定丢失。",
        identityConflicts: "逐条比对 ID、交付键与路径，保留所有记录，不关联或合并。",
        indexIssues: "核实目录后可另行显式重建索引，重建不恢复目录或内容。",
        requested: { syncFromDisk: command.syncFromDisk, repairIndexes: command.repairIndexes,
          quarantine: command.quarantineUnregistered ? unregistered.filter(item => item.worktreeFree).map(item => item.relativeDirectory) : [] },
      } } : {}),
      ...(syncSummary === undefined ? {} : { syncSummary }),
      worktrees,
      indexIssues,
      readmeIssues,
      tombstones,
      applied,
      ...(linkImpact ? { linkImpact } : {}),
    };
  }

  async releaseWorkspace(caller: CallerIdentity, command: ReleaseWorkspaceCommand, trace: TopicTrace) {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    if (run.version !== command.expectedVersion) {
      throw new ResearchError("RUN_VERSION_CONFLICT", "Run version does not match", {
        expectedVersion: command.expectedVersion,
        currentVersion: run.version,
      });
    }
    if (run.status === "archived") {
      throw new ResearchError("RUN_STATUS_CONFLICT", "Archived Run workspace is already released");
    }
    if (run.candidateStatus !== "prepared" || run.candidatePath === undefined) {
      throw new ResearchError("RUN_RELEASE_CONFLICT", "Run has no prepared candidate workspace to release");
    }
    const candidatePath = run.candidatePath;
    const now = new Date().toISOString();
    let release: ReturnType<RunGovernanceRepository["insertWorkspaceRelease"]> | undefined;
    if (await exists(candidatePath)) {
      const baseCommit = run.baseCommit ?? await headCommit(candidatePath);
      const snapshot = await withTemporaryIndex(candidatePath, async env => {
        await git(candidatePath, ["read-tree", baseCommit], { env });
        await git(candidatePath, ["add", "-A", "--", "."], { env, maxBuffer: 100 * 1024 * 1024 });
        // 排除路径改为重置回基线，并同样排除依赖联接：被忽略路径的 :(exclude) 会让 git add 报错，
        // 联接内容也不属于该 Run 的改动，不能进入保全快照。
        const linkedPaths = (await listLinksWithin(candidatePath))
          .map(link => path.relative(candidatePath, link.path).replaceAll("\\", "/"))
          .filter(relative => relative.length > 0 && !relative.startsWith(".."));
        await git(candidatePath, ["reset", "-q", baseCommit, "--", "runs", ".dashbear", ...linkedPaths], {
          env,
          maxBuffer: 100 * 1024 * 1024,
        });
        const tree = (await git(candidatePath, ["write-tree"], { env })).stdout.trim();
        const diff = await git(candidatePath, [
          "diff", "--cached", "--binary", "--full-index", "--no-ext-diff", baseCommit,
        ], { env, maxBuffer: 200 * 1024 * 1024 });
        const names = await git(candidatePath, [
          "diff", "--cached", "--name-only", "-z", baseCommit,
        ], { env, maxBuffer: 30 * 1024 * 1024 });
        return {
          tree,
          diff: diff.stdout,
          affectedPaths: names.stdout.split("\0").filter(Boolean).map(value => value.replaceAll("\\", "/")),
        };
      });
      const sequence = this.governance.listWorkspaceReleases(run.id).length + 1;
      const releaseId = `rel_${randomUUID()}`;
      const releaseDirectory = path.join(run.directoryPath, "releases");
      await fs.mkdir(releaseDirectory, { recursive: true });
      const stem = `${String(sequence).padStart(4, "0")}-workspace-snapshot`;
      const patchPath = snapshot.diff.trim().length === 0 ? undefined : path.join(releaseDirectory, `${stem}.patch`);
      const manifestPath = path.join(releaseDirectory, `${stem}.json`);
      if (patchPath !== undefined) await writeTextAtomic(patchPath, snapshot.diff);
      const digest = patchPath === undefined ? undefined : sha256(snapshot.diff);
      await writeJsonAtomic(manifestPath, {
        id: releaseId,
        runId: run.id,
        topicId: topic.id,
        baseCommit,
        snapshotTree: snapshot.tree,
        patchPath: patchPath === undefined ? null : path.relative(run.directoryPath, patchPath).replaceAll("\\", "/"),
        sha256: digest ?? null,
        affectedPaths: snapshot.affectedPaths,
        reason: command.reason,
        createdAt: now,
        note: "候选工作区释放前的完整保全快照；不等于已应用正式 patch。",
      });
      await this.writeReleaseReadme(releaseDirectory);
      await this.indexReleaseAsset(run.directoryPath);
      release = this.governance.insertWorkspaceRelease({
        id: releaseId,
        runId: run.id,
        topicId: topic.id,
        baseCommit,
        snapshotTree: snapshot.tree,
        ...(patchPath === undefined ? {} : { patchPath }),
        manifestPath,
        ...(digest === undefined ? {} : { sha256: digest }),
        affectedPaths: snapshot.affectedPaths,
        reason: command.reason,
        releasedBy: caller.id,
        releasedByKind: caller.kind,
        createdAt: now,
      });
    } else {
      release = this.governance.insertWorkspaceRelease({
        id: `rel_${randomUUID()}`,
        runId: run.id,
        topicId: topic.id,
        baseCommit: run.baseCommit ?? "missing",
        snapshotTree: "missing",
        affectedPaths: [],
        reason: `${command.reason}；候选目录已缺失，仅释放登记状态`,
        releasedBy: caller.id,
        releasedByKind: caller.kind,
        createdAt: now,
      });
    }
    if (await exists(candidatePath)) await removeWorktree(topic.workspaceRoot, candidatePath);
    else await git(topic.workspaceRoot, ["worktree", "prune"]);
    await this.refreshTemporaryIndex(run.directoryPath);
    const registered = await this.worktreePaths(topic.workspaceRoot);
    if (registered.some(worktree => path.resolve(worktree).toLowerCase() === path.resolve(candidatePath).toLowerCase())) {
      throw new ResearchError("RUN_RELEASE_CONFLICT", "Candidate worktree is still registered after release", { candidatePath });
    }
    const updated = this.runs.update(run.id, {
      expectedVersion: run.version,
      candidatePath: null,
      candidateStatus: "none",
      lastActivityAt: now,
      updatedAt: now,
    });
    await writeRunMirror(updated);
    await stampRunDiskFingerprint(this.runs, updated);
    this.topics.insertAudit({
      eventId: `evt_${randomUUID()}`,
      traceId: trace.traceId,
      callerId: caller.id,
      callerKind: caller.kind,
      action: "RUN_WORKSPACE_RELEASED",
      topicId: topic.id,
      fromVersion: run.version,
      toVersion: updated.version,
      inputDigest: sha256(JSON.stringify(command)),
      details: {
        runId: run.id,
        releaseId: release.id,
        affectedPaths: release.affectedPaths,
        reason: command.reason,
      },
      createdAt: now,
    });
    trace.step("release_run_workspace", { runId: run.id, releaseId: release.id });
    return { run: visibleRun(updated), release };
  }

  /**
   * 内核代劳释放候选 worktree：读取当前版本后释放，用于 patch 生成后的即用即删。
   * 没有候选 worktree 时什么都不做，不制造新的失败。
   */
  async releaseWorkspaceNow(
    caller: CallerIdentity,
    runId: string,
    reason: string,
    trace: TopicTrace,
  ) {
    const { run } = requireRun(this.runs, this.topics, runId);
    if (run.candidateStatus !== "prepared" || run.candidatePath === undefined) return undefined;
    return this.releaseWorkspace(caller, { runId: run.id, expectedVersion: run.version, reason }, trace);
  }

  private buildChecklist(
    run: RunRecord,
    patches: readonly PatchRecord[],
    readmes: readonly ReadmeRequirement[],
    workspace: RunSummary["workspace"],
    acceptance: AcceptanceHistory,
  ): RunChecklistItem[] {
    const items: RunChecklistItem[] = [];
    items.push(checklist("acceptance", "验收登记", acceptance.state === "missing" ? "warning" : "pass", acceptance.detail));

    // Run 自身不完整仍记为 fail（体检事实，不再拒绝收口与归档）；父级索引不完整只作说明，
    // 不把无关 Run 染黄，也不阻塞收口与归档。
    const blocking = readmes.filter(blocksClose);
    const advisory = readmes.filter(isAdvisoryReadme);
    items.push(checklist(
      "readmes",
      "README 与索引",
      blocking.length > 0 ? "fail" : advisory.length > 0 ? "warning" : "pass",
      blocking.length > 0
        ? `${blocking.length} 个 Run 自身 README/索引不完整`
        : advisory.length > 0
          ? `${advisory.length} 个父级 README/索引不完整（不阻塞收口与归档）`
          : "已检查的报告与索引未发现缺口",
    ));
    // 未落地是队列事实而不是收口条件：如实记录数量，归档时写入 manifest。
    const unlanded = patches.filter(patch => patch.status !== "applied");
    items.push(checklist(
      "patches",
      "Patch 落地",
      unlanded.length === 0 ? "pass" : "warning",
      unlanded.length === 0
        ? "没有未落地的 patch"
        : `${unlanded.length} 个 patch 尚未落地（已创建、已校验或已回退）；不阻塞归档，状态记入 manifest`,
    ));
    // 独享 worktree 是正常使用中的临时工作区，仅缺失或孤儿登记异常才记为 fail。
    items.push(checklist(
      "workspace",
      "独享工作区",
      workspace.state === "missing" || workspace.state === "orphaned"
        ? "fail"
        : "pass",
      workspace.state === "prepared"
        ? `独享 worktree 已就绪，${workspace.dirtyPaths.length} 个脏路径`
        : `工作区状态为 ${workspace.state}`,
    ));
    // 活跃 Run 默认处于未决定，处置在归档时由所选类别确定，属于正常态而非告警。
    items.push(checklist(
      "disposition",
      "处置结论",
      "pass",
      run.disposition === "undecided" ? "尚未确定；归档时按所选类别确定" : `处置为 ${run.disposition}`,
    ));
    return items;
  }

  private attentionReasons(
    run: RunRecord,
    topic: TopicRecord,
    progress: RunProgressRecord | undefined,
    patches: readonly PatchRecord[],
    readmes: readonly ReadmeRequirement[],
    workspace: RunSummary["workspace"],
    queue: RunQueue,
    now: Date,
    thresholds: GovernanceThresholds,
    driftedPatchIds: readonly string[],
  ): string[] {
    const reasons: string[] = [];
    if (run.directoryMissing === true) reasons.push("RUN_DIRECTORY_MISSING");
    if (this.sync.isLocalAhead(topic.id, run.id)) reasons.push("SYNC_LOCAL_AHEAD");
    const age = hoursSince(run.lastActivityAt, now);
    if (run.status !== "archived") {
      if (run.suspendedAt !== undefined) reasons.push("AUTO_SUSPENDED");
      // 未落地满挂起阈值只挂起、不归档；活跃池满自动归档阈值由内核归档。
      else if (!run.keepOpen) {
        if (age >= thresholds.suspendAfterHours && isSuspendableQueue(queue)) reasons.push("SUSPEND_DUE");
        else if (age >= thresholds.autoArchiveAfterHours && queue === "active") reasons.push("AUTO_ARCHIVE_DUE");
      }
      if (hasUnlandedPatch(patches)) reasons.push("UNLANDED_PATCHES");
      if (driftedPatchIds.length > 0) reasons.push("PATCH_POSTIMAGE_DRIFT");
    }
    if (readmes.some(blocksClose)) reasons.push("README_OR_INDEX_DRIFT");
    if (workspace.state === "missing" || workspace.state === "orphaned") reasons.push("CANDIDATE_WORKSPACE_BROKEN");
    return reasons;
  }

  /**
   * 后像漂移体检：已落地的 patch 如果后像被后续修改覆盖，只记为体检事实，不改变落地状态。
   * 任一后像缺少核对依据或核对失败时，不把部分结果标记为已完整检查。
   */
  private async inspectPatchDrift(
    topic: TopicRecord,
    patches: readonly PatchRecord[],
  ): Promise<{ driftedPatchIds: string[]; checked: boolean }> {
    const driftedPatchIds: string[] = [];
    let checked = true;
    for (const patch of patches) {
      if (patch.status !== "applied") continue;
      const contract = patch.validation.contentContract as
        | { after?: Record<string, { oid: string; mode: string } | null> }
        | undefined;
      const after = contract?.after;
      if (after === undefined || Object.keys(after).length === 0) {
        checked = false;
        continue;
      }
      try {
        const conflicts = await matchingFiles(topic.workspaceRoot, after);
        if (conflicts.length > 0) driftedPatchIds.push(patch.id);
      } catch {
        checked = false;
      }
    }
    return { driftedPatchIds, checked };
  }

  private health(
    _run: RunRecord,
    checklist: readonly RunChecklistItem[],
    reasons: readonly string[],
    _now: Date,
  ): RunHealth {
    // critical 只表示真实硬故障，不表示尚未收口。
    if (
      reasons.some(reason =>
        reason.endsWith("CRITICAL")
        || reason === "RUN_DIRECTORY_MISSING"
        || reason === "CANDIDATE_WORKSPACE_BROKEN",
      )
    ) return "critical";
    // 仅真实需处理的事实触发 warning；后像漂移、同步提示与自动归档计时不产生假警报。
    const warningReasons = new Set([
      "AUTO_SUSPENDED",
      "SUSPEND_DUE",
      "UNLANDED_PATCHES",
      "README_OR_INDEX_DRIFT",
    ]);
    if (
      checklist.some(item => item.status === "fail")
      || reasons.some(reason => warningReasons.has(reason))
    ) return "warning";
    return "healthy";
  }
  /**
   * 并发与漂移信号：归档时机由内核调节，Agent 不自己猜。
   * 「只有自己改就可以慢慢做」仍然受漂移约束：主干走得越远，冲突概率越高。
   */
  private async signals(
    run: RunRecord,
    topic: TopicRecord,
    patches: readonly PatchRecord[],
    workspace: RunSummary["workspace"],
    now: Date,
    checkBase: boolean,
    shared?: PageFacts,
  ): Promise<RunSummary["signals"]> {
    let head: string | undefined;
    let commits = 0;
    if (checkBase && run.status !== "archived" && run.baseCommit !== undefined) {
      try {
        head = await headCommit(topic.workspaceRoot);
        if (head !== run.baseCommit) {
          const counted = await git(topic.workspaceRoot, ["rev-list", "--count", `${run.baseCommit}..${head}`]);
          commits = Number.parseInt(counted.stdout.trim(), 10) || 0;
        }
      } catch {
        head = undefined;
        commits = 0;
      }
    }
    const drifted = commits > 0;
    const own = new Set<string>([
      ...patches.flatMap(patch => patch.affectedPaths),
      ...workspace.dirtyPaths,
    ]);
    // 其它未归档 Run 的改动以已登记 patch 为准：逐个读取候选 worktree 代价过高，不在列表路径上做。
    const paths = shared?.paths ?? this.runs.activePatchPaths(topic.id);
    const overlappingPaths = [...own].filter(entry => {
      const owners = paths.get(entry);
      return owners && (owners.size > 1 || !owners.has(run.id));
    }).sort();
    const activeCallers = shared?.activeCallers ?? this.topics.countActiveCallers(
      topic.id,
      new Date(now.getTime() - ACTIVE_CALLER_WINDOW_HOURS * 3_600_000).toISOString(),
    );
    const reasons: string[] = [];
    if (drifted) reasons.push(`主干自该 Run 基线以来已前进 ${commits} 个提交`);
    if (overlappingPaths.length > 0) reasons.push(`与其它未归档 Run 共有 ${overlappingPaths.length} 个改动路径`);
    if (activeCallers > 1) reasons.push(`最近 ${ACTIVE_CALLER_WINDOW_HOURS} 小时有 ${activeCallers} 个调用方在该课题活动`);
    let archiveUrgency: RunSummary["signals"]["archiveUrgency"] = "low";
    if (drifted || overlappingPaths.length > 0 || activeCallers > 1) archiveUrgency = "medium";
    // 与其它未归档 Run 改动同一路径意味着真实冲突风险：第二个落地时前像必然不再匹配。
    if (overlappingPaths.length > 0 || commits >= DRIFT_HIGH_COMMITS) archiveUrgency = "high";
    return {
      baseDrift: {
        checked: head !== undefined,
        ...(run.baseCommit === undefined ? {} : { baseCommit: run.baseCommit }),
        ...(head === undefined ? {} : { head }),
        commits,
        drifted,
      },
      overlappingPaths,
      activeCallers,
      archiveUrgency,
      reasons,
    };
  }

  private async inspectWorkspace(
    run: RunRecord,
    topic: TopicRecord,
    patches: readonly PatchRecord[],
  ): Promise<RunSummary["workspace"]> {
    if (run.candidateStatus === "direct") {
      return { state: "direct", registered: false, dirtyPaths: [], uncoveredPaths: [], releaseReady: false };
    }
    if (run.candidateStatus !== "prepared" || run.candidatePath === undefined) {
      return { state: "none", registered: false, dirtyPaths: [], uncoveredPaths: [], releaseReady: false };
    }
    const registered = (await this.worktreePaths(topic.workspaceRoot))
      .some(worktree => path.resolve(worktree).toLowerCase() === path.resolve(run.candidatePath!).toLowerCase());
    if (!(await exists(run.candidatePath))) {
      return {
        state: registered ? "orphaned" : "missing",
        registered,
        dirtyPaths: [],
        uncoveredPaths: [],
        releaseReady: true,
      };
    }
    const status = await git(run.candidatePath, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const dirty = parseStatusEntries(status.stdout);
    const patchPaths = new Set(patches.flatMap(patch => patch.affectedPaths));
    const dirtyPaths = [...new Set(dirty.map(entry => entry.path))];
    return {
      state: "prepared",
      registered,
      dirtyPaths,
      uncoveredPaths: dirtyPaths.filter(file => !patchPaths.has(file)),
      releaseReady: true,
    };
  }

  private async worktreePaths(repositoryRoot: string): Promise<string[]> {
    const output = await git(repositoryRoot, ["worktree", "list", "--porcelain"]);
    return output.stdout.split("\n")
      .filter(line => line.startsWith("worktree "))
      .map(line => line.slice("worktree ".length).trim());
  }

  private scanUnregistered(topic: TopicRecord,
    others: Awaited<ReturnType<typeof inspectRegistrations>>["otherDirectories"], paths: string[] | undefined) {
    const tombstoned = new Set(this.governance.listTombstones(topic.id).map(item => item.runId));
    const unregistered: Array<{ relativeDirectory: string; path: string; worktreeFree: boolean; reason: string }> = [];
    const importable: Array<{
      runId: string;
      title: string;
      status: string;
      relativeDirectory: string;
      path: string;
      tombstoned: boolean;
      reason: string;
    }> = [];
    const worktrees = new Set((paths ?? []).map(worktree => path.resolve(worktree).toLowerCase()));
    for (const { directory, relativeDirectory, inspection } of others) {
      if (inspection.kind === "valid") {
        const isTombstoned = tombstoned.has(inspection.run.id);
        importable.push({
          runId: inspection.run.id,
          title: inspection.run.title,
          status: inspection.run.status,
          relativeDirectory,
          path: directory,
          tombstoned: isTombstoned,
          reason: isTombstoned
            ? "包含合法 run.json，但本机存在删除登记记录（tombstone）；可通过带 includeTombstoned 的对账重新导入"
            : "包含内核签发的合法 run.json，可直接同步导入本机数据库（不会被隔离）",
        });
        continue;
      }
      const nestedWorktree = [...worktrees].some(worktree => worktree.startsWith(path.resolve(directory).toLowerCase() + path.sep));
      const reason = !paths ? "Git worktree 未能核对" : nestedWorktree
        ? "目录包含仍登记的 Git worktree，不能直接隔离"
        : inspection.kind === "invalid-run-json"
          ? inspection.reason
          : "目录缺少 run.json，未登记为正式 Run";
      unregistered.push({
        relativeDirectory,
        path: directory,
        worktreeFree: !!paths && !nestedWorktree,
        reason,
      });
    }
    return { unregistered, importable };
  }

  private async scanWorktrees(topic: TopicRecord, runs: readonly RunRecord[], paths: string[], inaccessible?: UncheckedPath[]) {
    const byPath = new Map(runs.filter(run => run.candidatePath !== undefined)
      .map(run => [path.resolve(run.candidatePath!).toLowerCase(), run]));
    const result = [];
    for (const worktree of paths) {
      const resolved = path.resolve(worktree);
      if (resolved.toLowerCase() === path.resolve(topic.workspaceRoot).toLowerCase()) continue;
      const run = byPath.get(resolved.toLowerCase());
      let dirtyPaths: string[] = [];
      if (await exists(resolved)) {
        const status = await git(resolved, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"])
          .catch(error => {
            if (!inaccessible) throw error;
            inaccessible.push({ path: path.relative(topic.workspaceRoot, resolved), reason: String(error) });
            return undefined;
          });
        if (!status) continue;
        dirtyPaths = [...new Set(parseStatusEntries(status.stdout).map(entry => entry.path))];
      }
      result.push({
        path: path.relative(topic.workspaceRoot, resolved).replaceAll("\\", "/"),
        runId: run?.id,
        title: run?.title,
        status: run?.status,
        dirtyPaths,
        registeredRun: run !== undefined,
      });
    }
    return result;
  }

  private async scanReadmeIssues(topic: TopicRecord, runs: readonly RunRecord[], inaccessible: UncheckedPath[], inspected: Set<string>) {
    const indexIssues = [];
    const readmeIssues = [];
    for (const run of runs) {
      if (!inspected.has(run.id)) continue;
      const report = await this.readmes.inspectReport(topic, run);
      if (report.readFailure) {
        inaccessible.push({ path: path.relative(topic.workspaceRoot, report.readFailure.path).replaceAll("\\", "/"),
          runId: run.id, reason: report.readFailure.reason });
        continue;
      }
      if (report.status !== "complete") readmeIssues.push({ runId: run.id, title: run.title,
        scope: report.scope, path: run.relativeDirectory + "/README.md", status: report.status });
    }
    // 父索引是共享资产，按路径各查一次，空分类与归档父级也不能漏查。
    for (const parent of ["runs", "runs/archive", ...STANDARD_RUN_ROOTS.map(root => root.segments.join("/")), ".dashbear"]) {
      const directory = path.join(topic.workspaceRoot, parent);
      const run = runs.find(item => item.relativeDirectory.startsWith(parent + "/"));
      const scope = parent === ".dashbear" ? "project-config" : parent === "runs" ? "workspace" : "run-type";
      const relativePath = parent + "/README.md";
      try {
        if (!run && !(await fs.stat(directory).catch(error => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        }))) continue;
        const requirement = await inspectParentIndex(directory, scope);
        if (requirement.status === "complete") continue;
        const { status, missingAssets, danglingAssets } = requirement;
        const facts = { runId: run?.id, title: run?.title, scope, path: relativePath, status };
        const markdown = status === "missing" ? "" : await fs.readFile(requirement.path, "utf8");
        if (missingAssets.length || danglingAssets.length || !/^## 一级资产\s*$/m.test(markdown)
            || (!requirement.assets.length && !markdown.includes("当前无一级资产"))) {
          indexIssues.push({ ...facts, missingAssets, danglingAssets });
        } else readmeIssues.push(facts);
      } catch (error) {
        inaccessible.push({ path: relativePath, reason: String(error) });
      }
    }
    return { indexIssues, readmeIssues };
  }

  private async quarantineDirectory(topic: TopicRecord, source: string, siblings: readonly string[]) {
    const root = path.join(topic.workspaceRoot, "runs", "unregistered");
    await fs.mkdir(root, { recursive: true });
    let name = path.basename(source);
    let target = path.join(root, name);
    if (await exists(target)) {
      name = `${name}-${Date.now()}`;
      target = path.join(root, name);
    }
    assertInside(topic.workspaceRoot, target);
    // 先确定同名避让后的真实目标。扫描失败只登记未核查范围，隔离本身的失败仍向上传递。
    const impact = await inspectDirectoryLinks(topic.workspaceRoot, source, target, undefined, siblings)
      .catch((): ArchiveLinkImpact => ({
        incoming: [], outgoing: [],
        unchecked: [path.relative(topic.workspaceRoot, source).replaceAll("\\", "/")],
      }));
    await fs.rename(source, target);
    return { target: path.relative(topic.workspaceRoot, target).replaceAll("\\", "/"), impact };
  }

  private async writeReleaseReadme(directory: string): Promise<void> {
    const assets = (await fs.readdir(directory, { withFileTypes: true }))
      .filter(entry => entry.name !== "README.md")
      .map(entry => entry.name)
      .sort((left, right) => left.localeCompare(right));
    const rows = assets.length === 0
      ? ["| 资产 | 用途 |", "|---|---|", "| 当前无一级资产。 | — |"]
      : [
          "| 资产 | 用途 |",
          "|---|---|",
          ...assets.map(name => `| [${name}](${name}) | 候选工作区释放前的保全快照或清单。 |`),
        ];
    await writeTextAtomic(path.join(directory, "README.md"), [
      "# Run 工作区释放",
      "",
      "## 内容",
      "",
      "保存候选 worktree 释放前的完整保全快照。快照用于防止未登记修改丢失，不等于已经应用的正式 patch。",
      "",
      "## 一级资产",
      "",
      ...rows,
      "",
    ].join("\n"));
  }

  /**
   * 释放快照是内核新增的一级资产，必须同步登记到 Run README。保留 Agent
   * 维护的其它正文和表格，只在 `## 一级资产` 中幂等追加 releases 入口。
   */
  private async indexReleaseAsset(runDirectory: string): Promise<void> {
    const readmePath = path.join(runDirectory, "README.md");
    let markdown: string;
    try {
      markdown = (await fs.readFile(readmePath, "utf8")).replaceAll("\r", "");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const lines = markdown.split("\n");
    const start = lines.findIndex(line => line.trim() === "## 一级资产");
    if (start === -1) return;
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (lines[index]!.startsWith("## ")) {
        end = index;
        break;
      }
    }
    const section = lines.slice(start + 1, end);
    if (section.some(line => /\[[^\]]*\]\((?:\.\/)?releases(?:\/|\)|$)/i.test(line))) return;
    const row = "| [releases/](releases/README.md) | 候选工作区释放前的完整保全快照与清单。 |";
    let insertAt = end;
    for (let index = end - 1; index > start; index -= 1) {
      if (lines[index]!.trim() !== "") {
        insertAt = index + 1;
        break;
      }
    }
    const before = lines.slice(0, insertAt);
    const after = lines.slice(insertAt);
    const separator = before.at(-1)?.trim().startsWith("|") ? [] : [""];
    await writeTextAtomic(readmePath, [...before, ...separator, row, ...after].join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n");
  }

  /** 候选 worktree 移除后刷新 tmp 索引，避免归档前留下悬空链接。 */
  private async refreshTemporaryIndex(runDirectory: string): Promise<void> {
    const temporaryDirectory = path.join(runDirectory, "tmp");
    if (!(await exists(temporaryDirectory))) return;
    const assets = (await fs.readdir(temporaryDirectory, { withFileTypes: true }))
      .filter(entry => entry.name !== "README.md" && !entry.isSymbolicLink())
      .filter(entry => entry.isFile() || entry.isDirectory())
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((entry): IndexAsset => ({
        name: entry.isDirectory() ? `${entry.name}/` : entry.name,
        link: entry.isDirectory() ? `${entry.name}/` : entry.name,
        purpose: entry.isDirectory() ? "Run 临时目录。" : "Run 临时文件。",
      }));
    await writeIndex(
      temporaryDirectory,
      "Run 临时目录",
      "保存可删除的 worktree、缓存和一次性文件；归档时清理。",
      assets,
    );
  }
}
