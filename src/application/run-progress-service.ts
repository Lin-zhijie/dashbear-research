import { isDeepStrictEqual } from "node:util";
import { inspectReferences } from "./progress-references.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { ReadmeService } from "./readme-service.js";
import { reportBreadcrumb } from "./workflow-guidance.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { CallerIdentity, TopicRecord, TopicTrace } from "../domain/types.js";
import type { RunRecord } from "../domain/run.js";
import { logKernelEvent } from "../audit/kernel-log.js";
import { listLinksWithin } from "../infrastructure/filesystem.js";
import { workingTreeHash } from "../infrastructure/repository-state.js";
import { RunVerificationRepository } from "../storage/run-verification-repository.js";
import {
  type RunProgressRecord,
  type RunProgressReference,
  type TemporaryReferences,
} from "../domain/run-progress.js";
import { RunClaimRepository } from "../storage/run-claim-repository.js";
import { digest } from "../domain/values.js";
import { ResearchError } from "../errors/research-error.js";
import { KernelDatabase } from "../storage/database.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { requireRun } from "./run-access.js";
import { writeProgressMirror } from "./run-files.js";
import { stampRunDiskFingerprint, type RunSyncService } from "./run-sync-service.js";

function mergeStrings(existing: readonly string[], incoming: readonly string[]): string[] {
  return [...existing, ...incoming.filter(entry => !existing.includes(entry))];
}

function mergeReferences(
  existing: readonly RunProgressReference[],
  incoming: readonly RunProgressReference[],
): RunProgressReference[] {
  const seen = new Set(existing.map(entry => `${entry.path}\u0000${entry.note ?? ""}`));
  return [...existing, ...incoming.filter(entry => !seen.has(`${entry.path}\u0000${entry.note ?? ""}`))];
}

/** 追加式写入：列表项去重追加，summary 以本次为准，多 Agent 协作时不会互相覆盖。 */
function mergeProgress(current: RunProgressRecord, command: UpdateRunProgressCommand) {
  return {
    summary: command.summary,
    completed: mergeStrings(current.completed, command.completed),
    inProgress: mergeStrings(current.inProgress, command.inProgress),
    nextSteps: mergeStrings(current.nextSteps, command.nextSteps),
    decisions: mergeStrings(current.decisions, command.decisions),
    evidence: mergeReferences(current.evidence, command.evidence),
    artifacts: mergeReferences(current.artifacts, command.artifacts),
  };
}

export interface UpdateRunProgressCommand {
  runId: string;
  /** replace 模式必须给；append 模式可省略，内核按最新版本追加。 */
  expectedVersion?: number;
  /** replace 覆盖整份报告；append 只追加列表项。 */
  mode?: "replace" | "append";
  /** 本次声明的工作范围；传空数组表示释放自己在该 Run 上的全部 claims。 */
  claims?: string[];
  /** 声明「当前工作区内容已经用这条命令验证过」；内核记录树哈希、命令与时间戳。 */
  verification?: { command: string; note?: string | undefined };
  summary: string;
  completed: string[];
  inProgress: string[];
  nextSteps: string[];
  decisions: string[];
  evidence: RunProgressReference[];
  artifacts: RunProgressReference[];
}

/** 数据库事务与其后的附属操作有各自的成功边界。失败原因保持稳定，不向调用者泄露内部异常。 */
type VerificationResult =
  | { status: "recorded"; id: string; treeHash: string; recordedAt: string }
  | { status: "skipped" | "failed"; reason: string };
type ProgressResult = RunProgressRecord & {
  mirror: { status: "recorded" } | { status: "failed"; reason: string };
  verification: VerificationResult;
  temporaryReferences?: TemporaryReferences;
  reportingGuidance?: NonNullable<ReturnType<typeof reportBreadcrumb>>;
};

export class RunProgressService {
  private readonly readmes: ReadmeService;
  private readonly progress: RunProgressRepository;
  private readonly runs: RunRepository;
  private readonly topics: TopicRepository;
  private readonly verifications: RunVerificationRepository;
  private readonly claims: RunClaimRepository;

  constructor(
    private readonly database: KernelDatabase,
    private readonly syncService?: RunSyncService,
  ) {
    this.readmes = new ReadmeService(database);
    this.progress = new RunProgressRepository(database.connection);
    this.runs = new RunRepository(database.connection);
    this.topics = new TopicRepository(database.connection);
    this.verifications = new RunVerificationRepository(database.connection);
    this.claims = new RunClaimRepository(database.connection);
  }

  async syncIfMissing(runId: string): Promise<void> {
    if (this.syncService === undefined || this.runs.findById(runId) !== undefined) return;
    for (const topicId of this.topics.listIds()) {
      const topic = this.topics.findById(topicId);
      if (topic === undefined || topic.status !== "active") continue;
      await this.syncService.syncTopic(topic).catch(error => {
        logKernelEvent("run.workspace_sync_failed", {
          topicId,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  get(caller: CallerIdentity, runId: string, trace: TopicTrace): RunProgressRecord {
    const { run } = requireRun(this.runs, this.topics, runId);
    const progress = this.progress.findByRunId(run.id);
    if (progress === undefined) {
      throw new ResearchError("RUN_PROGRESS_NOT_FOUND", "Run progress report was not found", {
        runId: run.id,
      });
    }
    trace.step("read_run_progress", {
      runId: run.id,
      version: progress.version,
    });
    return { ...progress, claims: this.claims.listByRun(run.id) };
  }

  /** 解析结果与原报告分开返回，不写入镜像、不推进版本。 */
  async references(progress: RunProgressRecord, temporaryOnly = false) {
    const { run, topic } = requireRun(this.runs, this.topics, progress.runId);
    const operations = new RunGovernanceRepository(this.database.connection).listArchiveOperations(run.id);
    return inspectReferences(topic, run, progress, operations, temporaryOnly, this.database.connection);
  }

  async update(
    caller: CallerIdentity,
    command: UpdateRunProgressCommand,
    trace: TopicTrace,
  ): Promise<ProgressResult> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    const append = command.mode === "append";
    if (!append && command.expectedVersion === undefined) {
      throw new ResearchError("VALIDATION_ERROR", "replace mode requires expectedVersion", { runId: run.id });
    }
    const now = new Date().toISOString();
    const updated = this.database.immediate(() => {
      // 在同一事务里读取最新版本：追加式写入据此合并，不会因为别的 Agent 先写而失败。
      const current = this.progress.findByRunId(run.id);
      if (current === undefined) {
        throw new ResearchError("RUN_PROGRESS_NOT_FOUND", "Run progress report was not found", {
          runId: run.id,
        });
      }
      if (!append && current.version !== command.expectedVersion) {
        throw new ResearchError(
          "RUN_PROGRESS_VERSION_CONFLICT",
          "Run progress version does not match",
          { expectedVersion: command.expectedVersion, currentVersion: current.version },
        );
      }
      const values = append ? mergeProgress(current, command) : command;
      const fields = ["completed", "inProgress", "nextSteps", "decisions", "evidence", "artifacts"] as const;
      const changed = current.summary !== values.summary.trim()
        || fields.some(field => !isDeepStrictEqual(current[field], values[field]));
      const next = this.progress.update({
        runId: run.id,
        expectedVersion: current.version,
        summary: values.summary.trim(),
        completed: values.completed,
        inProgress: values.inProgress,
        nextSteps: values.nextSteps,
        decisions: values.decisions,
        evidence: values.evidence,
        artifacts: values.artifacts,
        updatedBy: caller.id,
        updatedByKind: caller.kind,
        updatedAt: changed ? now : current.updatedAt,
      });
      if (next === undefined) {
        throw new ResearchError(
          "RUN_PROGRESS_VERSION_CONFLICT",
          "Run progress changed concurrently",
        );
      }
      if (command.claims !== undefined) {
        if (command.claims.length === 0) {
          this.claims.releaseCaller(run.id, caller.id);
        } else {
          this.claims.replaceForCaller(command.claims.map(scope => ({
            id: `rcl_${randomUUID()}`,
            runId: run.id,
            topicId: topic.id,
            callerId: caller.id,
            callerKind: caller.kind,
            scope,
            claimedAt: now,
          })));
        }
      }
      this.topics.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: "RUN_PROGRESS_UPDATED",
        topicId: topic.id,
        fromVersion: current.version,
        toVersion: next.version,
        inputDigest: digest(command),
        details: {
          runId: run.id,
          version: next.version,
        },
        createdAt: now,
      });
      if (changed) this.runs.touch(run.id, now);
      return next;
    });
    const mirror: ProgressResult["mirror"] = await writeProgressMirror(run, updated)
      .then(() => ({ status: "recorded" as const }))
      .catch(error => {
        logKernelEvent("run.progress_mirror_failed", { runId: run.id, reason: String(error) });
        return { status: "failed" as const, reason: "mirror-write-failed" };
      });
    await stampRunDiskFingerprint(this.runs, run);
    const verification: VerificationResult = command.verification === undefined
      ? { status: "skipped", reason: "not-requested" }
      : await this.recordVerification(caller, run, topic, command.verification, now);
    // 报告检查只读本 Run，不能让附加诊断抹掉已经提交的进展。
    const report = await this.readmes.inspectReport(topic, run, true).catch(() => undefined);
    const reportingGuidance = report
      ? reportBreadcrumb(report)
      : { hint: "本次未能核查报告，请核对文件是否可读", nextRead: [] };
    trace.step("update_run_progress", {
      runId: run.id,
      version: updated.version,
      mode: append ? "append" : "replace",
    });
    const temporaryReferences = await this.references(updated, true)
      .then(result => result.temporaryReferences).catch(() => undefined);
    return { ...updated, claims: this.claims.listByRun(run.id), mirror, verification,
      ...(temporaryReferences ? { temporaryReferences } : {}),
      ...(reportingGuidance ? { reportingGuidance } : {}) };
  }

  /**
   * 记录验证证据：内核自己算出当前工作区的内容树哈希，Agent 只声明跑了哪条命令。
   * 记录失败不影响已提交的进展，另行返回跳过或失败原因。
   */
  private async recordVerification(
    caller: CallerIdentity,
    run: RunRecord,
    topic: TopicRecord,
    verification: { command: string; note?: string | undefined },
    at: string,
  ): Promise<VerificationResult> {
    const workspacePath = run.candidateStatus === "prepared" && run.candidatePath !== undefined
      ? run.candidatePath
      : run.candidateStatus === "direct" ? topic.workspaceRoot : undefined;
    if (workspacePath === undefined) {
      logKernelEvent("run.verification_skipped", { runId: run.id, reason: "no-workspace" });
      return { status: "skipped", reason: "no-workspace" };
    }
    try {
      const linkedPaths = (await listLinksWithin(workspacePath))
        .map(link => path.relative(workspacePath, link.path).replaceAll("\\", "/"))
        .filter(relative => relative.length > 0 && !relative.startsWith(".."));
      const treeHash = await workingTreeHash(workspacePath, linkedPaths);
      const record = this.verifications.insert({
        id: `rver_${randomUUID()}`,
        runId: run.id,
        topicId: topic.id,
        workspacePath,
        treeHash,
        command: verification.command,
        ...(verification.note === undefined ? {} : { note: verification.note }),
        createdBy: caller.id,
        createdByKind: caller.kind,
        createdAt: at,
      });
      logKernelEvent("run.verification_recorded", { runId: run.id, workspacePath, treeHash });
      return { status: "recorded", id: record.id, treeHash, recordedAt: at };
    } catch (error) {
      logKernelEvent("run.verification_failed", {
        runId: run.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return { status: "failed", reason: "verification-record-failed" };
    }
  }
}
