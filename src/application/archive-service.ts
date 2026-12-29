import type { AcceptanceHistory } from "../domain/run.js";
import { inspectReferences } from "./progress-references.js";
import type { TemporaryReferences } from "../domain/run-progress.js";
import { inspectArchiveLinks, type ArchiveLinkImpact } from "./archive-link-impact.js";
import { reportBreadcrumb } from "./workflow-guidance.js";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { CallerIdentity, TopicRecord, TopicTrace } from "../domain/types.js";
import type { ArchiveCategory, RunRecord } from "../domain/run.js";
import { digest } from "../domain/values.js";
import { logKernelEvent } from "../audit/kernel-log.js";
import { ResearchError } from "../errors/research-error.js";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";
import { assertInside, removePathWithoutFollowingLinks, writeJsonAtomic } from "../infrastructure/filesystem.js";
import { KernelDatabase } from "../storage/database.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { ReadmeService } from "./readme-service.js";
import { requireRun } from "./run-access.js";
import { isRunTemporary, RUN_TEMPORARY_DIRECTORY, writeProgressMirror, writeRunMirror } from "./run-files.js";
import { stampRunDiskFingerprint } from "./run-sync-service.js";
import { RunGovernanceService } from "./run-governance-service.js";
import { repairAssetIndex } from "./run-index-service.js";
import { WorkspaceService } from "./workspace-service.js";

export interface ArchiveRunCommand {
  runId: string;
  /** 仅由后台清扫设置，手动归档不受常驻影响。 */
  automatic?: boolean;
  /** 可选：省略时内核使用当前版本，归档不再要求 Agent 先读版本号。 */
  expectedVersion?: number;
  category: ArchiveCategory;
  summary: string;
  dryRun: boolean;
}

interface InventoryEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface DeletedEphemeralEntry {
  path: string;
  type: "file" | "directory" | "symlink";
  size?: number;
  /** 删除过程中摘除的链接指向的目标；只删链接本身，目标内容保持不动。 */
  target?: string;
}

/**
 * 归档前清掉 Run 目录里的 tmp/：它是随时可丢的临时内容。
 * 只删 tmp/ 本身，链接只摘链接不碰目标，其它目录原样保留。
 */
export async function removeRunTemporaryEntries(runDirectory: string): Promise<DeletedEphemeralEntry[]> {
  const tmpDirectory = path.join(runDirectory, RUN_TEMPORARY_DIRECTORY);
  let children;
  try {
    // tmp 自身也可能是联接。枚举前先摘除，不能进入其目标删除文件。
    if ((await fs.lstat(tmpDirectory)).isSymbolicLink()) {
      const [link] = await removePathWithoutFollowingLinks(tmpDirectory);
      return [{ path: RUN_TEMPORARY_DIRECTORY, type: "symlink", ...(link?.target === undefined ? {} : { target: link.target }) }];
    }
    children = await fs.readdir(tmpDirectory, { withFileTypes: true });
  } catch {
    return [];
  }
  const deleted: DeletedEphemeralEntry[] = [];
  for (const child of children) {
    const absolute = path.join(tmpDirectory, child.name);
    const relativeToRun = `${RUN_TEMPORARY_DIRECTORY}/${child.name}`;
    if (child.isSymbolicLink()) {
      const [link] = await removePathWithoutFollowingLinks(absolute);
      deleted.push({
        path: relativeToRun,
        type: "symlink",
        ...(link?.target === undefined ? {} : { target: link.target }),
      });
    } else if (child.isDirectory()) {
      await removePathWithoutFollowingLinks(absolute);
      deleted.push({ path: relativeToRun, type: "directory" });
    } else if (child.isFile()) {
      const stat = await fs.stat(absolute);
      await fs.rm(absolute, { force: true });
      deleted.push({ path: relativeToRun, type: "file", size: stat.size });
    }
  }
  try {
    await fs.rmdir(tmpDirectory);
    deleted.push({ path: RUN_TEMPORARY_DIRECTORY, type: "directory" });
  } catch {
    // 仍有用户文件时保留目录本身。
  }
  return deleted.sort((left, right) => left.path.localeCompare(right.path));
}

async function inventoryDirectory(root: string): Promise<InventoryEntry[]> {
  const entries: InventoryEntry[] = [];
  async function walk(directory: string): Promise<void> {
    const children = await fs.readdir(directory, { withFileTypes: true });
    for (const child of children) {
      const absolute = path.join(directory, child.name);
      const relative = path.relative(root, absolute).replaceAll("\\", "/");
      if (isRunTemporary(relative)
        || relative === "manifest.json" || relative === "manifest-history" || relative.startsWith("manifest-history/")) continue;
      if (child.isDirectory()) {
        await walk(absolute);
      } else if (child.isFile()) {
        const contents = await fs.readFile(absolute);
        entries.push({
          path: relative,
          size: contents.byteLength,
          sha256: createHash("sha256").update(contents).digest("hex"),
        });
      }
    }
  }
  await walk(root);
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

export class ArchiveService {
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly progress: RunProgressRepository;
  private readonly governanceRecords: RunGovernanceRepository;
  private readonly readmes: ReadmeService;
  /** 同一 Run 的真实归档按 runId 串行化，避免后台自动归档与手动归档/并发清扫撞车。 */
  private static readonly activeArchives = new Map<string, Promise<void>>();

  constructor(
    private readonly database: KernelDatabase,
    private readonly workspaceService: WorkspaceService,
    private readonly governance = new RunGovernanceService(database),
  ) {
    this.readmes = new ReadmeService(database);
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
    this.progress = new RunProgressRepository(database.connection);
    this.governanceRecords = new RunGovernanceRepository(database.connection);
  }

  async archive(
    caller: CallerIdentity,
    command: ArchiveRunCommand,
    trace: TopicTrace,
  ) {
    if (command.dryRun) {
      return this.archiveOnce(caller, command, trace);
    }
    const key = command.runId;
    const queues = ArchiveService.activeArchives;
    const previous = queues.get(key) ?? Promise.resolve();
    const result = previous.then(() => this.archiveOnce(caller, command, trace));
    const tail = result.then(() => undefined, () => undefined);
    queues.set(key, tail);
    try {
      return await result;
    } finally {
      if (queues.get(key) === tail) queues.delete(key);
    }
  }

  private async archiveOnce(
    caller: CallerIdentity,
    command: ArchiveRunCommand,
    trace: TopicTrace,
  ): Promise<{
    runId: string;
    category: ArchiveCategory;
    archivePath: string | null;
    dryRun: boolean;
    inventory: InventoryEntry[];
    tmpCleaned: boolean;
    deletedEphemeral: DeletedEphemeralEntry[];
    operationId?: string;
    checklist?: unknown;
    acceptanceHistory: AcceptanceHistory;
    /** 归档过程中如实记录的缺失、顺延与忽略事实；归档本身不因它们失败。 */
    warnings: string[];
    readmePending?: unknown[];
    temporaryReferences?: TemporaryReferences;
    linkImpact?: ArchiveLinkImpact;
    reportingGuidance?: NonNullable<ReturnType<typeof reportBreadcrumb>>;
    alreadyArchived?: boolean;
    ignoredExpectedVersion?: { expectedVersion: number; currentVersion: number };
    renamedFrom?: string;
    /** 归档时仍未落地的 patch；如实记录，不阻塞归档。 */
    unlandedPatches?: Array<{ id: string; title: string; status: string }>;
    /** 已落地但后像已被后续修改覆盖的 patch；只作为体检事实。 */
    driftedPatches?: string[];
  }> {
    const visible = requireRun(this.runs, this.topics, command.runId);
    const topic = visible.topic;
    let run = visible.run;
    const warnings: string[] = [];
    // 归档不设版本门禁：传入的 expectedVersion 只作为记录，实际按当前版本执行。
    const ignoredExpectedVersion = command.expectedVersion !== undefined && run.version !== command.expectedVersion
      ? { expectedVersion: command.expectedVersion, currentVersion: run.version }
      : undefined;
    if (ignoredExpectedVersion !== undefined) {
      warnings.push(`忽略传入的 expectedVersion=${ignoredExpectedVersion.expectedVersion}，按当前版本 ${ignoredExpectedVersion.currentVersion} 归档。`);
    }
    // 归档前先刷新内核管理的父级索引；dry-run 只预览，不写工作区，也不关闭 Run。
    if (!command.dryRun) await this.governance.refreshIndexes(topic);
    if (run.status === "archived") {
      // 已归档再归档是幂等事实：不重复移动目录，直接返回现有归档结果。
      const existing = await this.governance.summarize(run, topic);
      return {
        runId: run.id,
        category: run.archiveCategory ?? command.category,
        archivePath: run.directoryPath,
        dryRun: command.dryRun,
        inventory: await inventoryDirectory(run.directoryPath).catch(() => []),
        tmpCleaned: true,
        deletedEphemeral: [],
        checklist: existing.checklist,
        acceptanceHistory: existing.acceptanceHistory,
        warnings: [...warnings, "Run 已经归档，本次调用未重复移动目录。"],
        alreadyArchived: true,
        ...(ignoredExpectedVersion === undefined ? {} : { ignoredExpectedVersion }),
      };
    }
    // Run 自身 README 与一级资产不完整不再阻塞归档：缺失事实如实记录到 warnings、返回体和 manifest。
    const readmes = await this.readmes.inspectRun(topic, run);
    const root = readmes.find(item => item.scope === "run");
    const pendingReadmes = root && root.status !== "complete" ? [root] : [];
    const reportingGuidance = reportBreadcrumb(root, command.category === "lessons");
    const readmePending: unknown[] | undefined = pendingReadmes.length === 0 ? undefined : pendingReadmes;
    if (pendingReadmes.length > 0) {
      warnings.push(`Run 主报告有待核实项：${pendingReadmes.map(requirement => requirement.path).join("、")}`);
    }
    // 体检清单只作为信息返回，不阻塞归档；未满足项如实记录在返回结果与 manifest 中。
    // drift=true 让归档如实记录已落地 patch 的后像漂移。
    const governanceSummary = await this.governance.summarize(run, topic, new Date(), { drift: true, readmes });
    const driftedPatchIds = governanceSummary.patches.driftedPatchIds;

    const previewInventory = await inventoryDirectory(run.directoryPath);
    const archiveRoot = path.join(topic.workspaceRoot, "runs", "archive", command.category);
    const baseName = path.basename(run.directoryPath);
    let targetDirectory = assertInside(archiveRoot, path.join(archiveRoot, baseName));
    let renamedFrom: string | undefined;
    // 同名归档目标不阻塞归档：顺延编号直到目标可用。
    for (let suffix = 2; suffix <= 200; suffix += 1) {
      const occupied = await fs.stat(targetDirectory).then(() => true, () => false);
      if (!occupied) break;
      renamedFrom = renamedFrom ?? targetDirectory;
      targetDirectory = assertInside(archiveRoot, path.join(archiveRoot, `${baseName}-${suffix}`));
    }
    const targetExists = await fs.stat(targetDirectory).then(() => true, () => false);
    if (renamedFrom !== undefined) {
      warnings.push(`归档目标已存在，已顺延为 ${path.basename(targetDirectory)}。`);
    }
    // 目标顺延后才可推演链接。预演、实迁和 manifest 共用搬迁前快照，检查失败不影响归档。
    let linkImpact: ArchiveLinkImpact | undefined;
    try {
      linkImpact = await inspectArchiveLinks(topic.workspaceRoot, run, targetDirectory, previewInventory,
        this.runs.listByTopic(topic.id));
    } catch {
      warnings.push("未能核查归档链接影响，请复核原路径引用。");
    }
    // 预演、实迁和清单共用同一批归档前观察，未核实的缓存不宣称已删除。
    let temporaryReferences: TemporaryReferences | undefined;
    try {
      const snapshot = this.progress.findByRunId(run.id);
      if (snapshot) {
        ({ temporaryReferences } = await inspectReferences(topic, run, snapshot,
          this.governanceRecords.listArchiveOperations(run.id), true));
      }
    } catch {
      warnings.push("未能核查进展中的临时引用，请复核 Run 根 tmp/。");
    }
    const reportFields = {
      acceptanceHistory: governanceSummary.acceptanceHistory,
      ...(temporaryReferences ? { temporaryReferences } : {}),
      ...(reportingGuidance ? { reportingGuidance } : {}),
      ...(linkImpact ? { linkImpact } : {}),
    };
    if (command.dryRun) {
      return {
        runId: run.id,
        category: command.category,
        archivePath: targetDirectory,
        dryRun: true,
        inventory: previewInventory,
        tmpCleaned: false,
        deletedEphemeral: [],
        checklist: governanceSummary.checklist,
        ...(targetExists ? { operationId: "target-exists" } : {}),
        warnings: [...warnings],
        ...reportFields,
        ...(readmePending === undefined ? {} : { readmePending }),
        ...(ignoredExpectedVersion === undefined ? {} : { ignoredExpectedVersion }),
        ...(renamedFrom === undefined ? {} : { renamedFrom }),
      };
    }
    if (targetExists) {
      throw new ResearchError("ARCHIVE_CONFLICT", "Archive target already exists", {
        targetDirectory,
      });
    }

    // 清点文件和检查引用期间，用户可能刚刚开启了常驻。
    const checkKeepOpen = () => {
      if (command.automatic && this.runs.findById(run.id)?.keepOpen) {
        throw new ResearchError("RUN_STATUS_CONFLICT", "任务已开启常驻，跳过自动归档。");
      }
    };
    checkKeepOpen();
    // 归档是纯迁移：不做交付、不产生提交、不因内容不成立而拒绝。
    // 若仍留着候选 worktree，先由内核保存完整保全快照再释放，不留下无人清理的工作区。
    if (run.candidateStatus === "prepared" && run.candidatePath !== undefined) {
      const refreshed = this.runs.findById(run.id) ?? run;
      try {
        await this.governance.releaseWorkspace(caller, {
          runId: refreshed.id,
          expectedVersion: refreshed.version,
          reason: "归档迁移前释放独享 worktree。",
        }, trace);
        run = this.runs.findById(run.id) ?? refreshed;
      } catch (error) {
        warnings.push(`独享 worktree 释放失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const now = new Date().toISOString();
    const operation = this.governanceRecords.insertArchiveOperation({
      id: `aop_${randomUUID()}`,
      runId: run.id,
      topicId: topic.id,
      state: "intent",
      category: command.category,
      summary: command.summary,
      sourceDirectory: run.directoryPath,
      targetDirectory,
      createdAt: now,
      updatedAt: now,
    });
    let moved = false;
    let committed = false;
    try {
      await ensureDirectoryWithReadme(path.join(topic.workspaceRoot, "runs"), {
        title: "Run 任务记录",
        purpose: "按 explore、change 和 daily 类型保存项目任务；已归档 Run 位于 archive。",
      });
      await ensureDirectoryWithReadme(path.join(topic.workspaceRoot, "runs", "archive"), {
        title: "Run 归档",
        purpose: "保存已结束 Run，并按 adopted、lessons 和 daily 分类。",
      });
      await ensureDirectoryWithReadme(path.dirname(targetDirectory), {
        title: `${command.category} Run 归档`,
        purpose: `保存归档类别为 ${command.category} 的 Run。`,
      });
      checkKeepOpen();
      await fs.rename(run.directoryPath, targetDirectory);
      moved = true;
      this.governanceRecords.updateArchiveOperation({
        id: operation.id,
        state: "moving",
        updatedAt: new Date().toISOString(),
      });

      const { candidatePath: _releasedCandidatePath, ...runWithoutCandidate } = run;
      const archivedRecord: RunRecord = {
        ...runWithoutCandidate,
        status: "archived",
        keepOpen: false,
        archiveCategory: command.category,
        disposition: command.category,
        directoryPath: targetDirectory,
        relativeDirectory: path.posix.join(
          "runs",
          "archive",
          command.category,
          path.basename(targetDirectory),
        ),
        candidateStatus: "none",
        archivedAt: now,
        lastActivityAt: now,
        updatedAt: now,
        version: run.version + 1,
      };
      await writeRunMirror(archivedRecord);
      const archiveProgress = this.progress.findByRunId(run.id);
      if (archiveProgress !== undefined) {
        await writeProgressMirror(archivedRecord, archiveProgress, true);
      }
      const deletedEphemeral = await removeRunTemporaryEntries(targetDirectory);
      let inventory = await inventoryDirectory(targetDirectory);
      // 忠实记录每个 patch 的落地状态与漂移事实：未落地不阻塞归档，但归档后不能丢失痕迹。
      const patchRecords = this.runs.listPatches(run.id).map(patch => ({
        id: patch.id,
        title: patch.title,
        slug: patch.slug,
        status: patch.status,
        landed: patch.status === "applied",
        drifted: driftedPatchIds.includes(patch.id),
        affectedPaths: patch.affectedPaths,
        ...(patch.appliedAt === undefined ? {} : { appliedAt: patch.appliedAt }),
        ...(patch.reversedAt === undefined ? {} : { reversedAt: patch.reversedAt }),
      }));
      const unlandedPatches = patchRecords
        .filter(patch => !patch.landed)
        .map(patch => ({ id: patch.id, title: patch.title, status: patch.status }));
      const manifest = {
        runId: run.id,
        topicId: run.topicId,
        category: command.category,
        summary: command.summary,
        operationId: operation.id,
        dispositionBefore: run.disposition,
        patches: patchRecords,
        unlandedPatches,
        driftedPatches: driftedPatchIds,
        warnings: [...warnings],
        ...reportFields,
        ...(readmePending === undefined ? {} : { readmePending }),
        ...(renamedFrom === undefined ? {} : { renamedFrom }),
        generatedAt: new Date().toISOString(),
        inventory,
        deletedEphemeral,
      };
      const manifestPath = path.join(targetDirectory, "manifest.json");
      await writeJsonAtomic(manifestPath, manifest);
      await repairAssetIndex(path.join(targetDirectory, "README.md"), "report").catch(() => false);
      // README 修复属于归档内容，必须纳入最终 manifest，避免归档即漂移。
      inventory = await inventoryDirectory(targetDirectory);
      manifest.inventory = inventory;
      await writeJsonAtomic(manifestPath, manifest);
      const manifestSha256 = sha256(await fs.readFile(manifestPath));
      const pendingRuns = this.runs.listByTopic(topic.id).map(candidate =>
        candidate.id === run.id ? archivedRecord : candidate);
      await this.governance.refreshIndexes(topic, pendingRuns);
      this.governanceRecords.updateArchiveOperation({
        id: operation.id,
        state: "manifested",
        manifestSha256,
        updatedAt: new Date().toISOString(),
      });

      const updated = this.database.immediate(() => {
        // 归档即结束：解除挂起标记，避免已归档 Run 仍出现在挂起队列。
        this.runs.clearSuspended(run.id);
        const changed = this.runs.update(run.id, {
          expectedVersion: run.version,
          status: "archived",
          keepOpen: false,
          archiveCategory: command.category,
          disposition: command.category,
          directoryPath: targetDirectory,
          relativeDirectory: archivedRecord.relativeDirectory,
          candidatePath: null,
          candidateStatus: "none",
          archivedAt: now,
          lastActivityAt: now,
          updatedAt: now,
        });
        this.governanceRecords.updateArchiveOperation({
          id: operation.id,
          state: "completed",
          manifestSha256,
          updatedAt: new Date().toISOString(),
        });
        this.topics.insertAudit({
          eventId: `evt_${randomUUID()}`,
          traceId: trace.traceId,
          callerId: caller.id,
          callerKind: caller.kind,
          action: "RUN_ARCHIVED",
          topicId: topic.id,
          fromVersion: run.version,
          toVersion: changed.version,
          inputDigest: digest(command),
          details: {
            category: command.category,
            summary: command.summary,
            dispositionBefore: run.disposition,
            patchStatuses: patchRecords.map(patch => ({ id: patch.id, status: patch.status })),
            targetDirectory,
            inventoryCount: inventory.length,
            operationId: operation.id,
            warnings,
          },
          createdAt: now,
        });
        return changed;
      });
      committed = true;
      await stampRunDiskFingerprint(this.runs, updated);
      trace.step("archive_complete", {
        runId: updated.id,
        archivePath: targetDirectory,
        operationId: operation.id,
        ...(deletedEphemeral.length === 0 ? {} : { deletedEphemeral }),
      });
      logKernelEvent("run.archived", {
        runId: updated.id,
        category: command.category,
        archivePath: targetDirectory,
        by: caller.id,
      });
      return {
        runId: updated.id,
        category: command.category,
        archivePath: targetDirectory,
        dryRun: false,
        inventory,
        tmpCleaned: true,
        deletedEphemeral,
        operationId: operation.id,
        checklist: governanceSummary.checklist,
        unlandedPatches,
        driftedPatches: driftedPatchIds,
        warnings,
        ...reportFields,
        ...(readmePending === undefined ? {} : { readmePending }),
        ...(ignoredExpectedVersion === undefined ? {} : { ignoredExpectedVersion }),
        ...(renamedFrom === undefined ? {} : { renamedFrom }),
      };
    } catch (error) {
      if (!committed) {
        this.governanceRecords.updateArchiveOperation({
          id: operation.id,
          state: "failed",
          error: { message: error instanceof Error ? error.message : String(error) },
          updatedAt: new Date().toISOString(),
        });
      }
      if (moved && !committed) {
        await fs.rename(targetDirectory, run.directoryPath).catch(() => undefined);
        await writeRunMirror(this.runs.findById(run.id) ?? run).catch(() => undefined);
        await this.governance.refreshIndexes(topic).catch(() => undefined);
      }
      throw error;
    }
  }
}
