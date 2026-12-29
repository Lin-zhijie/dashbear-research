import { randomUUID } from "node:crypto";
import { logKernelEvent } from "../audit/kernel-log.js";
import type { ArchiveCategory, RunRecord } from "../domain/run.js";
import type { CallerIdentity, TopicTrace } from "../domain/types.js";
import { KernelDatabase } from "../storage/database.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { ArchiveService } from "./archive-service.js";
import { GOVERNANCE_MIN_HOURS, loadGovernanceThresholds } from "./governance-config.js";
import { classifyRunQueue, isAutoArchivableQueue } from "./run-queue.js";

/**
 * 内核代劳自动归档时使用的身份：审计与内核日志都以 id
 * 明确标注这是内核行为而不是某个调用方的行为。
 */
const KERNEL_CALLER_ID = "kernel:auto-archive";

export interface AutoArchiveSweepOptions {
  /** 限定课题范围；省略时扫描全部课题（内核启动时使用）。 */
  topicIds?: readonly string[];
  now?: Date;
  /** 收到停机信号时提前结束当前批次，不中断单个 Run 的落盘。 */
  shouldStop?: () => boolean;
}

export interface AutoArchivedRunReport {
  runId: string;
  topicId: string;
  category: ArchiveCategory;
  archivePath: string | null;
  linkImpact?: Awaited<ReturnType<ArchiveService["archive"]>>["linkImpact"];
  reportingGuidance?: Awaited<ReturnType<ArchiveService["archive"]>>["reportingGuidance"];
}

export interface AutoArchiveSweepResult {
  archived: AutoArchivedRunReport[];
  skipped: Array<{ runId: string; reason: string }>;
}

/**
 * 活跃池里未开启常驻且静止超过阈值的 Run 由内核自动归档；阈值默认是 AUTO_ARCHIVE_AFTER_HOURS，
 * 可由工作区的 `.dashbear/governance.json` 覆盖。
 *
 * 只有活跃池的 Run 会被回收：存在未应用 patch（未落地）的 Run 不归档，
 * 它们满挂起阈值后停在挂起等待处理。这是闭环责任而不是门禁：AI 不必为“关一下门”单独跑一次；
 * 处置未定时的类别按默认规则确定（daily Run 归 daily，其余归 adopted）。归档是纯迁移，
 * 不做交付、不产生提交。AI 再次活动会刷新最后活动时间，自动归档自然不再适用。
 * 单个 Run 失败不影响其他 Run，也不让调用方失败。
 */
export class AutoArchiveService {
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly inFlight = new Set<string>();

  constructor(
    database: KernelDatabase,
    private readonly archiveService: ArchiveService,
  ) {
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
  }

  async sweep(options: AutoArchiveSweepOptions = {}): Promise<AutoArchiveSweepResult> {
    const now = options.now ?? new Date();
    // 先按允许的最小阈值取候选，再按各课题自己的阈值逐个判定：阈值可能按工作区不同。
    const earliest = new Date(now.getTime() - GOVERNANCE_MIN_HOURS * 3_600_000).toISOString();
    const result: AutoArchiveSweepResult = { archived: [], skipped: [] };
    for (const candidate of this.runs.listAutoArchivable(earliest, options.topicIds)) {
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
        // 计时一律按最后修改时间（lastActivityAt），不按创建时间。
        if (Date.parse(candidate.lastActivityAt) > now.getTime() - thresholds.autoArchiveAfterHours * 3_600_000) {
          continue;
        }
        const report = await this.archiveOne(candidate.id, thresholds.autoArchiveAfterHours);
        if (report === undefined) {
          result.skipped.push({ runId: candidate.id, reason: "状态已变化、已挂起或课题不可用" });
          continue;
        }
        result.archived.push(report);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        result.skipped.push({ runId: candidate.id, reason });
        logKernelEvent("run.auto_archive_failed", { runId: candidate.id, reason });
      } finally {
        this.inFlight.delete(candidate.id);
      }
    }
    return result;
  }

  private async archiveOne(runId: string, autoArchiveAfterHours: number): Promise<AutoArchivedRunReport | undefined> {
    const run: RunRecord | undefined = this.runs.findById(runId);
    if (run === undefined || run.status === "archived" || run.keepOpen) return undefined;
    if (run.suspendedAt !== undefined) return undefined;
    // 仅同步导入且尚未在本机接手的活跃 Run 或磁盘缺失 Run 不得由本机自动归档改脏工作区。
    if (run.syncOrigin === "imported" || run.directoryMissing === true) return undefined;
    // 只归档活跃池的 Run：有未应用 patch 的 Run 不由无人值守流程收走。
    if (!isAutoArchivableQueue(classifyRunQueue(run, this.runs.listPatches(run.id)))) return undefined;
    const topic = this.topics.findById(run.topicId);
    if (topic === undefined || topic.status !== "active") return undefined;
    // 处置不再是阻塞项：未定处置时按默认去向归档，AI 或人之后可改判并重新归档。
    const category: ArchiveCategory = run.disposition === "undecided"
      ? (run.runType === "daily" ? "daily" : "adopted")
      : run.disposition;
    const caller: CallerIdentity = {
      id: KERNEL_CALLER_ID,
      kind: "user-ui",
    };
    const trace: TopicTrace = { traceId: `trc_${randomUUID()}`, step: () => undefined };
    const archived = await this.archiveService.archive(caller, {
      runId: run.id,
      automatic: true,
      category,
      summary: `在活跃池中静止满 ${autoArchiveAfterHours} 小时，由内核自动归档。`,
      dryRun: false,
    }, trace);
    logKernelEvent("run.auto_archived", {
      runId: run.id,
      topicId: topic.id,
      category,
      by: KERNEL_CALLER_ID,
      reportHint: archived.reportingGuidance?.hint,
    });
    return {
      runId: run.id,
      topicId: topic.id,
      category,
      archivePath: archived.archivePath,
      ...(archived.linkImpact ? { linkImpact: archived.linkImpact } : {}),
      ...(archived.reportingGuidance ? { reportingGuidance: archived.reportingGuidance } : {}),
    };
  }
}
