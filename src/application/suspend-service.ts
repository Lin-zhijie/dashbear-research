import { createHash, randomUUID } from "node:crypto";
import { logKernelEvent } from "../audit/kernel-log.js";
import type { RunRecord } from "../domain/run.js";
import type { CallerIdentity, TopicTrace } from "../domain/types.js";
import { ResearchError } from "../errors/research-error.js";
import { KernelDatabase } from "../storage/database.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { PatchService } from "./patch-service.js";
import { classifyRunQueue, isSuspendableQueue } from "./run-queue.js";
import { writeRunMirror } from "./run-files.js";
import { stampRunDiskFingerprint } from "./run-sync-service.js";
import { GOVERNANCE_MIN_HOURS, loadGovernanceThresholds } from "./governance-config.js";
import { RunGovernanceService } from "./run-governance-service.js";

/**
 * 内核代劳挂起时使用的身份：审计与内核日志都以 id 明确标注
 * 这是内核行为而不是某个调用方的行为。
 */
const KERNEL_CALLER_ID = "kernel:auto-suspend";

export interface SuspendSweepOptions {
  /** 限定课题范围；省略时扫描全部课题（内核启动时使用）。 */
  topicIds?: readonly string[];
  now?: Date;
  /** 收到停机信号时提前结束当前批次，不中断单个 Run 的落盘。 */
  shouldStop?: () => boolean;
}

export interface SuspendedRunReport {
  runId: string;
  topicId: string;
  idleHours: number;
  patchId?: string;
  releasedWorkspace: boolean;
  /** 保留候选 worktree 的 Run 数量；worktree 即用即删后恒为 false。 */
  retainedWorkspace: boolean;
}

export interface SuspendSweepResult {
  suspended: SuspendedRunReport[];
  skipped: Array<{ runId: string; reason: string }>;
}

export class SuspendService {
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly patches: PatchService;
  private readonly governance: RunGovernanceService;
  private readonly inFlight = new Set<string>();

  constructor(
    database: KernelDatabase,
    governance = new RunGovernanceService(database),
  ) {
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
    this.patches = new PatchService(database);
    this.governance = governance;
  }

  /**
   * 把超过 SUSPEND_AFTER_HOURS 没有任何真实活动的未落地 Run 标记为挂起。
   * 挂起前若存在候选 worktree，先自动生成 patch 再释放 worktree，保证净变化不丢。
   * 单个 Run 失败不影响其他 Run，也不会让调用方失败：挂起是维护动作，不是门禁。
   */
  async sweep(options: SuspendSweepOptions = {}): Promise<SuspendSweepResult> {
    const now = options.now ?? new Date();
    const nowIso = now.toISOString();
    // 先按允许的最小阈值取候选，再按各课题自己的阈值逐个判定：阈值可能按工作区不同。
    const earliest = new Date(now.getTime() - GOVERNANCE_MIN_HOURS * 3_600_000).toISOString();
    const result: SuspendSweepResult = { suspended: [], skipped: [] };
    for (const candidate of this.runs.listSuspendable(earliest, nowIso, options.topicIds)) {
      if (options.shouldStop?.()) break;
      if (this.inFlight.has(candidate.id)) continue;
      this.inFlight.add(candidate.id);
      try {
        const topic = this.topics.findById(candidate.topicId);
        if (topic === undefined || topic.status !== "active") {
          result.skipped.push({ runId: candidate.id, reason: "课题不可用" });
          continue;
        }
        const thresholds = await loadGovernanceThresholds(topic.workspaceRoot);
        if (Date.parse(candidate.lastActivityAt) > now.getTime() - thresholds.suspendAfterHours * 3_600_000) {
          continue;
        }
        const report = await this.suspendOne(candidate.id, now, thresholds.suspendAfterHours);
        if (report === undefined) {
          result.skipped.push({ runId: candidate.id, reason: "状态已变化、已挂起或课题不可用" });
          continue;
        }
        result.suspended.push(report);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        result.skipped.push({ runId: candidate.id, reason });
        logKernelEvent("run.suspend_failed", { runId: candidate.id, reason });
      } finally {
        this.inFlight.delete(candidate.id);
      }
    }
    return result;
  }

  private async suspendOne(runId: string, now: Date, suspendAfterHours: number): Promise<SuspendedRunReport | undefined> {
    const run = this.runs.findById(runId);
    if (run === undefined || run.status === "archived" || run.keepOpen || run.suspendedAt !== undefined) return undefined;
    // 仅同步导入且尚未在本机接手的活跃 Run 或磁盘缺失 Run 不得由本机挂起写盘。
    if (run.syncOrigin === "imported" || run.directoryMissing === true) return undefined;
    // 只有未落地会被挂起：它们满阈值后停在挂起等待处理，不归档。
    // 活跃池的 Run 没有未应用 patch，由自动归档回收，不挂起。
    if (!isSuspendableQueue(classifyRunQueue(run, this.runs.listPatches(run.id)))) return undefined;
    const topic = this.topics.findById(run.topicId);
    if (topic === undefined || topic.status !== "active") return undefined;
    const idleHours = Math.round(((now.getTime() - Date.parse(run.lastActivityAt)) / 3_600_000) * 10) / 10;
    const caller: CallerIdentity = {
      id: KERNEL_CALLER_ID,
      kind: "user-ui",
    };
    const trace: TopicTrace = { traceId: `trc_${randomUUID()}`, step: () => undefined };

    let patchId: string | undefined;
    let releasedWorkspace = false;
    // worktree 即用即删：挂起前若仍留着候选 worktree，先保全净变化再释放，不留下无人清理的工作区。
    // 需要工作区时由 Agent 重新准备，干净工作区也因此没有基线漂移。
    const retainWorkspace = false;
    if (run.candidateStatus === "prepared" && run.candidatePath !== undefined) {
      patchId = await this.createPreservationPatch(caller, run.id, trace);
      const refreshed = this.runs.findById(run.id);
      if (refreshed !== undefined && !refreshed.keepOpen && refreshed.candidateStatus === "prepared") {
        await this.governance.releaseWorkspace(caller, {
          runId: refreshed.id,
          expectedVersion: refreshed.version,
          reason: `Run 超过 ${suspendAfterHours} 小时未活动，挂起前由内核保全并释放候选工作区。`,
        }, trace);
        releasedWorkspace = true;
      }
    }

    const nowIso = now.toISOString();
    // 标记必须最后写：生成 patch 与释放工作区都会刷新活动时间并解除挂起标记。
    if (!this.runs.markSuspended(run.id, nowIso)) return undefined;
    const updated = this.runs.findById(run.id);
    if (updated !== undefined) {
      await writeRunMirror(updated).catch(() => undefined);
      await stampRunDiskFingerprint(this.runs, updated);
    }
    this.topics.insertAudit({
      eventId: `evt_${randomUUID()}`,
      traceId: trace.traceId,
      callerId: caller.id,
      callerKind: caller.kind,
      action: "RUN_SUSPENDED",
      topicId: topic.id,
      fromVersion: run.version,
      ...(updated === undefined ? {} : { toVersion: updated.version }),
      inputDigest: createHash("sha256").update(`${run.id}:${nowIso}`).digest("hex"),
      details: {
        idleHours,
        ...(patchId === undefined ? {} : { patchId }),
        releasedWorkspace,
        retainedWorkspace: retainWorkspace,
      },
      createdAt: nowIso,
    });
    logKernelEvent("run.suspended", {
      runId: run.id,
      topicId: topic.id,
      idleHours,
      patchId,
      releasedWorkspace,
      retainedWorkspace: retainWorkspace,
      by: KERNEL_CALLER_ID,
    });
    return {
      runId: run.id,
      topicId: topic.id,
      idleHours,
      ...(patchId === undefined ? {} : { patchId }),
      releasedWorkspace,
      retainedWorkspace: retainWorkspace,
    };
  }

  /** 候选 worktree 有净变化时生成正式 patch；没有变化或生成失败都不阻塞后续释放。 */
  private async createPreservationPatch(
    caller: CallerIdentity,
    runId: string,
    trace: TopicTrace,
  ): Promise<string | undefined> {
    const current = this.runs.findById(runId);
    if (current === undefined || current.candidateStatus !== "prepared") return undefined;
    try {
      const created = await this.patches.create(caller, {
        runId: current.id,
        expectedVersion: current.version,
        title: "挂起前自动保全",
        source: "candidate",
        includePaths: [],
        excludePaths: [],
        validateAfterCreate: false,
      }, trace);
      return created.patch.id;
    } catch (error) {
      // 没有净变化时 patch 服务会拒绝创建，这属于正常情况；其余失败由释放流程的保全快照兜底。
      const code = error instanceof ResearchError ? error.code : "UNKNOWN";
      logKernelEvent("run.suspend_patch_skipped", { runId, code });
      return undefined;
    }
  }
}
