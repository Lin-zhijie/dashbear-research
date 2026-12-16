import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { WorkflowGuidance } from "./workflow-guidance.js";
import type { CallerIdentity, TopicRecord, TopicTrace } from "../domain/types.js";
import {
  visiblePatch,
  visibleRun,
  type PatchRecord,
  type RunDisposition,
  type RunQueue,
  type RunRecord,
  type RunStatus,
  type RunType,
  type WorkspaceMode,
} from "../domain/run.js";
import type { RunProgressRecord, RunProgressReference } from "../domain/run-progress.js";
import { digest } from "../domain/values.js";
import { logKernelEvent } from "../audit/kernel-log.js";
import { ResearchError } from "../errors/research-error.js";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";
import { assertInside, removePathWithoutFollowingLinks, safeSlug } from "../infrastructure/filesystem.js";
import { gitRoot } from "../infrastructure/git.js";
import { KernelDatabase } from "../storage/database.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import type { AutoArchiveService } from "./auto-archive-service.js";
import { buildWorkflowGuidance } from "./workflow-guidance.js";
import { ReadmeService, type ReadmeRequirement, type ReadmeStatus } from "./readme-service.js";
import { requireActiveTopic, requireTopic } from "./research-access.js";
import { requireRun } from "./run-access.js";
import { createRunScaffold, writeProgressMirror, writeRunMirror } from "./run-files.js";
import { stampRunDiskFingerprint } from "./run-sync-service.js";
import { RunGovernanceService, type RunSummary } from "./run-governance-service.js";
import { classifyRunQueue } from "./run-queue.js";
import { repairAssetIndex } from "./run-index-service.js";
import type { SuspendService } from "./suspend-service.js";
import { WorkspaceService, type WorkspaceView } from "./workspace-service.js";


function localDate(timeZone: string, date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function encodeCursor(activityAt: string, id: string): string {
  return Buffer.from(JSON.stringify({ activityAt, id })).toString("base64url");
}

function decodeCursor(cursor: string): { activityAt: string; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "activityAt" in parsed &&
      "id" in parsed &&
      typeof parsed.activityAt === "string" &&
      typeof parsed.id === "string"
    ) {
      return { activityAt: parsed.activityAt, id: parsed.id };
    }
  } catch {
    // Malformed cursors intentionally share one stable validation error.
  }
  throw new ResearchError("VALIDATION_ERROR", "Invalid run list cursor");
}

export interface CreateRunCommand {
  topicId: string;
  runType: RunType;
  title: string;
  goal: string;
  slug?: string;
  categories: string[];
  tags: string[];
  workspaceMode: "auto" | WorkspaceMode;
  idempotencyKey: string;
  deliveryKey?: string;
  parentRunId?: string;
  acceptance: string[];
  nonGoals: string[];
  forceReason?: string;
}

/** 复用候选：create_run 直接给出可照抄的 research_resume_run 调用形状。 */
export interface ReuseCandidate {
  runId: string;
  title: string;
  goal: string;
  runType: RunType;
  status: RunStatus;
  disposition: RunDisposition;
  relativeDirectory: string;
  lastActivityAt: string;
  reason: string;
  resume: {
    tool: "research_resume_run";
    arguments: { runId: string; note: string };
  };
}

/** 课题当前 Run 概况：新建之前先看这里，能复用就不要新建。 */
export interface RunBacklog {
  active: number;
  archived: number;
  total: number;
}

/**
 * 第四层任务报告与结构化标注即时引导（纯建议，不构成门禁）。
 * 明确告知 Agent 双层职责：Run 根 README.md 承担面向人的任务报告（前因后果叙事 + 报告索引 + 一级资产），
 * progress.json 承担面向 AI 与内核治理的结构化标注。
 */
export type ReportingScenario = "new-run" | "existing-run";

/** 报告写作阶段：什么时候写、这一阶段必须覆盖什么。 */
export interface ReportingPhase {
  phase: string;
  when: string;
  mustCover: string[];
}

export interface ReportingGuidance {
  /** 写作场景：new-run 开局+收口两次，existing-run 本轮只写一次。 */
  scenario: ReportingScenario;
  /** 本轮预计写报告次数（new-run=2，existing-run=1）。 */
  writeCount: number;
  reportPhases: ReportingPhase[];
  /** 已有 Run 上继续改时，什么时候直接改写、什么时候追加。 */
  appendPolicy: string[];
  /** 报告必须维护的内容清单（写什么、不写什么）。 */
  reportContentContract: string[];
  readmePath: string;
  readmeStatus: ReadmeStatus;
  progressVersion: number;
  taskReportResponsibilities: string[];
  structuredAnnotationResponsibilities: string[];
  recommendedSections: string[];
  hint: string;
  updateProgressTemplate?: {
    tool: "research_update_run_progress";
    arguments: {
      runId: string;
      expectedVersion: number;
      summary: string;
    };
  };
}

export interface CreateRunResult {
  run: RunRecord;
  reused: boolean;
  workspace?: WorkspaceView;
  readmes: ReadmeRequirement[];
  warnings: string[];
  reuseCandidates: ReuseCandidate[];
  backlog: RunBacklog;
  workflowGuidance?: WorkflowGuidance;
  reportingGuidance?: ReportingGuidance;
}

export interface UpdateRunCommand {
  runId: string;
  expectedVersion: number;
  title?: string;
  goal?: string;
  categories?: string[];
  tags?: string[];
  runType?: RunType;
  status?: Extract<RunStatus, "active">;
  disposition?: RunDisposition;
  nextCheckAt?: string | null;
  assigneeId?: string | null;
}

export interface UpdateRunResult extends RunRecord {
  /** 本次更新中如实记录的缺失事实；不阻塞更新。 */
  warnings?: string[];
  /** 仍然不完整的 Run 自身 README 与一级资产索引；完整时省略。 */
  readmePending?: ReadmeRequirement[];
}

export interface ResumeRunCommand {
  runId: string;
  note?: string;
  claim?: boolean;
}

export interface ResumeRunResult {
  run: RunRecord;
  progress: RunProgressRecord;
  reopened: boolean;
  restoredFromArchive: boolean;
  claimed: boolean;
  /** 本次调用是否解除了内核写入的挂起标记。 */
  resumedFromSuspend: boolean;
  note?: string;
  allowedActions: string[];
  summary: RunSummary;
  warnings?: string[];
  workflowGuidance?: WorkflowGuidance;
  reportingGuidance?: ReportingGuidance;
}

export interface RunDetail {
  run: RunRecord;
  patches: PatchRecord[];
  allowedActions: string[];
  readmes: ReadmeRequirement[];
  summary: RunSummary;
  reportingGuidance?: ReportingGuidance;
}

export interface DeleteRunCommand {
  runId: string;
  expectedVersion: number;
  confirmRunId: string;
  reason: string;
}

export interface SetRunFavoriteCommand {
  runId: string;
  favorite: boolean;
}

export interface SetRunFavoriteResult {
  runId: string;
  favorite: boolean;
  /** 收藏不改变版本：返回的仍是同一个版本号，方便调用方确认没有引入乐观锁冲突。 */
  version: number;
  changedAt: string;
}

export interface ListRunsCommand {
  view?: "full" | "navigation" | "counts";
  topicId?: string;
  runType?: RunType;
  status?: RunStatus;
  queue?: RunQueue;
  search?: string;
  includeArchived?: boolean;
  cursor?: string;
  limit: number;
  /** 只看收藏或只看未收藏；省略时不过滤。收藏不影响任何队列归属。 */
  favorite?: boolean;
}

export type RunListItem = (RunSummary & { allowedActions: string[] }) | {
  run: ReturnType<typeof navigationRun>;
  queue: RunQueue;
};

function navigationRun(run: RunRecord, patchCount: number) {
  const { id, topicId, title, runType, status, directoryPath, relativeDirectory, version,
    archiveCategory, disposition, favorite, lastActivityAt, candidateStatus } = run;
  return { id, topicId, title, runType, status, directoryPath, relativeDirectory, version,
    archiveCategory, disposition, favorite: favorite === true, lastActivityAt, candidateStatus, patchCount };
}

export interface ListRunsResult {
  items: RunListItem[];
  nextCursor?: string;
  total: number;
  queueCounts: Record<RunQueue, number>;
}

export class RunService {
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly progress: RunProgressRepository;
  private readonly governanceRecords: RunGovernanceRepository;
  private readonly readmes = new ReadmeService();

  constructor(
    private readonly database: KernelDatabase,
    private readonly workspaceService: WorkspaceService,
    private readonly governance = new RunGovernanceService(database),
    private readonly suspend?: SuspendService,
    private readonly timeZone = process.env.DASHBEAR_TIMEZONE ?? "Asia/Shanghai",
    private readonly autoArchive?: AutoArchiveService,
  ) {
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
    this.progress = new RunProgressRepository(database.connection);
    this.governanceRecords = new RunGovernanceRepository(database.connection);
  }

  async create(
    caller: CallerIdentity,
    command: CreateRunCommand,
    trace: TopicTrace,
  ): Promise<CreateRunResult> {
    const topic = requireActiveTopic(this.topics, command.topicId);
    const requestHash = digest(command);
    const replay = this.topics.getIdempotency(
      caller.id,
      "research_create_run",
      command.idempotencyKey,
    );
    if (replay !== undefined) {
      if (replay.request_hash !== requestHash) {
        throw new ResearchError(
          "IDEMPOTENCY_CONFLICT",
          "The idempotency key was already used with different input",
        );
      }
      const run = JSON.parse(replay.response_json) as RunRecord;
      const current = this.runs.findById(run.id) ?? run;
      const workflowGuidance = buildWorkflowGuidance(current);
      const replayWarnings: string[] = [];
      const readmes = await this.readmes.inspectRun(topic, current);
      const reportingGuidance = this.buildReportingGuidance(current, readmes, { force: false });
      logKernelEvent("run.reused", { runId: current.id, reason: "idempotency", by: caller.id });
      return {
        run: current,
        reused: true,
        readmes,
        warnings: replayWarnings,
        ...this.reuseHints(topic, current.id),
        workflowGuidance,
        ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
      };
    }

    // 验收标准、交付键和父 Run 都是推荐信息，不阻塞创建。

    const now = new Date();
    const nowIso = now.toISOString();
    const topicTimeZone = typeof topic.preferences.timezone === "string"
      ? topic.preferences.timezone
      : this.timeZone;
    const runDate = localDate(topicTimeZone, now);
    const bucketKey = command.runType === "daily"
      ? `${runDate}:${command.slug ?? "default"}`
      : undefined;

    if (command.deliveryKey !== undefined) {
      // 交付键只用于“同目标复用”：只要存在目标相同的 Run 就复用它，
      // 否则即使交付键已被占用也照常新建，不再视为冲突。
      const candidates = this.runs.listByDeliveryKey(topic.id, command.deliveryKey);
      const existing = candidates.find(candidate => candidate.goal === command.goal.trim());
      if (existing !== undefined) {
        const workflowGuidance = buildWorkflowGuidance(existing);
        const reuseWarnings: string[] = [];
        const readmes = await this.readmes.inspectRun(topic, existing);
        const reportingGuidance = this.buildReportingGuidance(existing, readmes, { force: false });
        trace.step("reuse_delivery_run", { runId: existing.id, deliveryKey: command.deliveryKey });
        logKernelEvent("run.reused", { runId: existing.id, reason: "deliveryKey", by: caller.id });
        return {
          run: existing,
          reused: true,
          readmes,
          warnings: reuseWarnings,
          ...this.reuseHints(topic, existing.id),
          workflowGuidance,
          ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
        };
      }
      const latest = candidates[0];
      if (latest !== undefined) {
        trace.step("delivery_key_reused_for_new_goal", { runId: latest.id, deliveryKey: command.deliveryKey });
      }
    }

    if (bucketKey !== undefined) {
      const existing = this.runs.findOpenDaily(topic.id, bucketKey);
      if (existing !== undefined) {
        const reopened = await this.reopenDaily(caller, topic, existing, command, trace, nowIso);
        const workflowGuidance = buildWorkflowGuidance(reopened);
        const reuseWarnings: string[] = [];
        const readmes = await this.readmes.inspectRun(topic, reopened);
        const reportingGuidance = this.buildReportingGuidance(reopened, readmes, { force: false });
        trace.step("reuse_daily_run", { runId: reopened.id, bucketKey });
        logKernelEvent("run.reused", { runId: reopened.id, reason: "dailyBucket", by: caller.id });
        return {
          run: reopened,
          reused: true,
          readmes,
          warnings: reuseWarnings,
          ...this.reuseHints(topic, reopened.id),
          workflowGuidance,
          ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
        };
      }
    }

    const warnings: string[] = [];
    // 活跃池允许一批 Run 长时间并存：数量本身不再是需要提醒的事实。

    let created: RunRecord | undefined;
    let directoryPath: string | undefined;
    try {
      created = this.database.immediate(() => {
        const sequenceNumber = this.runs.nextSequence(topic.id, runDate);
        const slug = safeSlug(command.slug ?? command.title, command.runType);
        const relativeDirectory = path.posix.join(
          "runs",
          command.runType,
          `${runDate}-${String(sequenceNumber).padStart(2, "0")}-${slug}`,
        );
        directoryPath = assertInside(topic.workspaceRoot, path.join(topic.workspaceRoot, relativeDirectory));
        const run = this.runs.insert({
          id: `run_${randomUUID()}`,
          topicId: topic.id,
          runType: command.runType,
          title: command.title.trim(),
          goal: command.goal.trim(),
          slug,
          categories: command.categories,
          tags: command.tags,
          directoryPath,
          relativeDirectory,
          sequenceNumber,
          runDate,
          ...(bucketKey === undefined ? {} : { bucketKey }),
          ownerId: caller.id,
          ownerKind: caller.kind,
          candidateStatus: "none",
          ...(command.deliveryKey === undefined ? {} : { deliveryKey: command.deliveryKey }),
          ...(command.parentRunId === undefined ? {} : { parentRunId: command.parentRunId }),
          acceptance: command.acceptance,
          nonGoals: command.nonGoals,
          createdAt: nowIso,
        });
        this.progress.insertInitial({
          id: `rprog_${randomUUID()}`,
          runId: run.id,
          topicId: topic.id,
          summary: run.goal,
          createdBy: caller.id,
          createdByKind: caller.kind,
          createdAt: nowIso,
        });
        this.topics.insertAudit({
          eventId: `evt_${randomUUID()}`,
          traceId: trace.traceId,
          callerId: caller.id,
          callerKind: caller.kind,
          action: "RUN_CREATED",
          topicId: topic.id,
          toVersion: run.version,
          inputDigest: requestHash,
          details: {
            runId: run.id,
            runType: run.runType,
            relativeDirectory: run.relativeDirectory,
            deliveryKey: run.deliveryKey,
            acceptance: run.acceptance,
            ...(command.forceReason === undefined ? {} : { forceReason: command.forceReason }),
          },
          createdAt: nowIso,
        });
        return run;
      });
      // 默认直接使用正式工作区；显式请求 isolated/direct 时才准备对应工作区，worktree 的唯一用途是生成 patch。
      const autoMode = command.workspaceMode === "auto";
      const requestedMode = command.workspaceMode === "auto"
        ? await this.defaultWorkspaceMode(topic)
        : command.workspaceMode;
      await createRunScaffold({
        run: created,
        topic,
        workspaceMode: requestedMode,
        acceptance: command.acceptance,
        nonGoals: command.nonGoals,
      });
      const initialProgress = this.progress.findByRunId(created.id);
      if (initialProgress !== undefined) {
        await writeProgressMirror(created, initialProgress);
      }
      await stampRunDiskFingerprint(this.runs, created);
      await this.governance.refreshIndexes(topic);
      trace.step("create_run_scaffold", {
        runId: created.id,
        relativeDirectory: created.relativeDirectory,
      });
      let workspace: WorkspaceView | undefined;
      if (requestedMode === "isolated" || requestedMode === "direct") {
        try {
          workspace = await this.workspaceService.prepare(caller, {
            runId: created.id,
            expectedVersion: created.version,
            mode: requestedMode,
            refresh: false,
          }, trace);
        } catch (error) {
          // 显式请求的工作区失败照实抛出；默认解析出的独享 worktree 失败只降级，不回滚已创建的 Run。
          if (!autoMode) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          warnings.push(
            `独享 worktree 准备失败（${reason}）；Run 仍可在正式工作区直接使用，需要隔离时调用 research_prepare_run_workspace 重试。`,
          );
          logKernelEvent("run.workspace_prepare_degraded", { runId: created.id, reason });
        }
        created = this.runs.findById(created.id)!;
      }
      this.topics.saveIdempotency({
        callerId: caller.id,
        toolName: "research_create_run",
        key: command.idempotencyKey,
        requestHash,
        response: created,
        createdAt: nowIso,
      });
      trace.step("write_idempotency", { runId: created.id });
      logKernelEvent("run.created", {
        runId: created.id,
        topicId: topic.id,
        runType: created.runType,
        relativeDirectory: created.relativeDirectory,
        title: created.title,
        by: caller.id,
      });
      const hints = this.reuseHints(topic, created.id);
      if (hints.reuseCandidates.length > 0) {
        warnings.push(
          `活跃池里已有 ${hints.reuseCandidates.length} 个可以接手的 Run；先找匹配的 Run 继续，再决定是否新建。`,
        );
      }
      const workflowGuidance = buildWorkflowGuidance(created);
      const readmes = await this.readmes.inspectRun(topic, created);
      const reportingGuidance = this.buildReportingGuidance(created, readmes, { force: true });
      return {
        run: created,
        reused: false,
        readmes,
        warnings,
        ...hints,
        ...(workspace === undefined ? {} : { workspace }),
        workflowGuidance,
        ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
      };
    } catch (error) {
      if (created !== undefined) {
        const latest = this.runs.findById(created.id);
        if (latest !== undefined) {
          if (latest.candidateStatus === "prepared") {
            await this.workspaceService.removeCandidate(topic.workspaceRoot, latest)
              .catch(() => undefined);
          }
          this.database.immediate(() => this.runs.deleteById(latest.id));
        }
      }
      if (directoryPath !== undefined) {
        await removePathWithoutFollowingLinks(directoryPath)
          .then(links => {
            if (links.length > 0) logKernelEvent("run.rollback_links_removed", { directoryPath, links });
          })
          .catch(() => undefined);
      }
      await this.governance.refreshIndexes(topic).catch(() => undefined);
      throw error;
    }
  }

  async get(caller: CallerIdentity, runId: string, trace: TopicTrace, checkDrift = false): Promise<RunDetail> {
    await this.syncIfRunMissing(runId);
    const { run, topic } = requireRun(this.runs, this.topics, runId);
    const patches = this.runs.listPatches(run.id);
    const readmes = await this.readmes.inspectRun(topic, run);
    const summary = await this.governance.summarize(run, topic, new Date(), {
      drift: checkDrift, baseDrift: checkDrift, patches, readmes,
    });
    trace.step("read_run", {
      runId: run.id,
      patchCount: patches.length,
      status: run.status,
      queue: summary.queue,
    });
    const reportingGuidance = this.buildReportingGuidance(run, readmes, {
      force: false,
      onlyWhenReadmeIncomplete: true,
    });
    return {
      run,
      patches,
      allowedActions: this.allowedActions(run, summary),
      readmes,
      summary,
      ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
    };
  }

  async list(
    caller: CallerIdentity,
    command: ListRunsCommand,
    trace: TopicTrace,
  ): Promise<ListRunsResult> {
    let topicIds: string[];
    if (command.topicId !== undefined) {
      requireTopic(this.topics, command.topicId);
      topicIds = [command.topicId];
    } else {
      topicIds = this.topics.listIds();
    }
    // 读取前做一次轻量增量同步：git pull 带来的新增、更新或已归档 Run 立即投影到本机数据库，不改写工作区文件。
    await this.syncTopicsBestEffort(topicIds);
    // 读取时顺带补一次过期挂起：只碰超期且未挂起的行，失败绝不影响读取结果。
    if (this.suspend !== undefined) {
      try {
        await this.suspend.sweep({ topicIds });
      } catch (error) {
        logKernelEvent("run.suspend_sweep_failed", {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    // 读取时顺带补一次自动归档兜底：归档活跃池里静止超过阈值的本机 Run，失败绝不影响读取结果。
    if (this.autoArchive !== undefined) {
      try {
        await this.autoArchive.sweep({ topicIds });
      } catch (error) {
        logKernelEvent("run.auto_archive_sweep_failed", {
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const topics = new Map(topicIds.map(id => [id, this.topics.findById(id)!]));
    const search = command.search?.trim().toLowerCase();
    const cursor = command.cursor === undefined ? undefined : decodeCursor(command.cursor);
    // 先做轻量分类和分页。即使请求完整摘要，也只检查本页涉及的目录。
    const base = topicIds.flatMap(id => {
      const states = this.runs.patchStatesByRun(id);
      return this.runs.listByTopic(id).map(run => {
        const patches = states.get(run.id) ?? [];
        return { run, queue: classifyRunQueue(run, patches), lastActivityAt: run.lastActivityAt, patchCount: patches.length };
      });
    }).filter(({ run }) =>
      (command.runType === undefined || run.runType === command.runType) &&
      (command.status === undefined || run.status === command.status) &&
      (command.includeArchived !== false || run.status !== "archived") &&
      (command.favorite === undefined || (run.favorite === true) === command.favorite) &&
      (!search || [run.title, run.goal, run.slug, ...run.tags, ...run.categories]
        .some(value => value.toLowerCase().includes(search))));
    const queueCounts: Record<RunQueue, number> = {
      unlanded: 0, active: 0, archived: 0, unregistered: 0, suspended: 0,
    };
    for (const { queue } of base) queueCounts[queue]++;
    const filtered = base.filter(row => command.queue === undefined || row.queue === command.queue);
    if (command.view === "counts") {
      trace.step("read_counts", { total: filtered.length });
      return { items: [], total: filtered.length, queueCounts };
    }
    const afterCursor = filtered.filter(row => !cursor || row.lastActivityAt < cursor.activityAt
      || (row.lastActivityAt === cursor.activityAt && row.run.id < cursor.id))
      .sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt)
        || right.run.id.localeCompare(left.run.id));
    const hasMore = afterCursor.length > command.limit;
    const page = afterCursor.slice(0, command.limit);
    let items: RunListItem[];
    if (command.view === "navigation") {
      const archived = this.runs.patchCountsByRun(page.filter(row => row.queue === "archived").map(row => row.run.id));
      items = page.map(({ run, queue, patchCount }) => ({
        run: navigationRun(run, archived.get(run.id) ?? patchCount), queue,
      }));
    } else {
      items = (await this.governance.summarizePage(page.map(row => row.run), topics))
        .map(summary => ({ ...summary, allowedActions: this.allowedActions(summary.run, summary) }));
    }
    trace.step("read_runs", {
      itemCount: items.length,
      hasMore,
      queue: command.queue,
      total: filtered.length,
    });
    return {
      items,
      total: filtered.length,
      queueCounts,
      ...(hasMore && page.length > 0
        ? { nextCursor: encodeCursor(page[page.length - 1]!.lastActivityAt, page[page.length - 1]!.run.id) }
        : {}),
    };
  }

  async update(
    caller: CallerIdentity,
    command: UpdateRunCommand,
    trace: TopicTrace,
  ): Promise<UpdateRunResult> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    if (run.version !== command.expectedVersion) {
      throw new ResearchError("RUN_VERSION_CONFLICT", "Run version does not match", {
        expectedVersion: command.expectedVersion,
        currentVersion: run.version,
      });
    }
    // 归档可逆：重新打开已归档 Run 时由内核把目录移回工作区、退役 manifest 并重建索引。
    const unarchiving = run.status === "archived" && command.status === "active";
    // 状态迁移与类型变更不设门禁。
    const targetType = command.runType ?? run.runType;

    let nextDirectory = run.directoryPath;
    let nextRelativeDirectory = run.relativeDirectory;
    let moved = false;
    let restoredManifestHistoryPath: string | undefined;
    let restoredNumbering: { runDate: string; sequenceNumber: number; bucketKey: string | null } | undefined;
    if (unarchiving) {
      const restored = await this.restoreFromArchive(topic, run, targetType);
      nextDirectory = restored.directoryPath;
      nextRelativeDirectory = restored.relativeDirectory;
      restoredManifestHistoryPath = restored.manifestHistoryPath;
      restoredNumbering = {
        runDate: restored.runDate,
        sequenceNumber: restored.sequenceNumber,
        bucketKey: restored.bucketKey,
      };
      moved = true;
    } else if (targetType !== run.runType) {
      nextRelativeDirectory = path.posix.join(
        "runs",
        targetType,
        path.basename(run.directoryPath),
      );
      nextDirectory = assertInside(topic.workspaceRoot, path.join(topic.workspaceRoot, nextRelativeDirectory));
      if (await fs.stat(nextDirectory).then(() => true, () => false)) {
        throw new ResearchError("RUN_DIRECTORY_CONFLICT", "Target run directory already exists", {
          targetDirectory: nextDirectory,
        });
      }
      await ensureDirectoryWithReadme(path.dirname(nextDirectory), {
        title: `${targetType} Runs`,
        purpose: `保存 ${targetType} 类型 Run。`,
      });
      await fs.rename(run.directoryPath, nextDirectory);
      moved = true;
    }

    const now = new Date().toISOString();
    const status = command.status ?? run.status;
    const currentProgress = this.progress.findByRunId(run.id);
    try {
      const updated = this.database.immediate(() => {
        const next = this.runs.update(run.id, {
          expectedVersion: run.version,
          ...(command.title === undefined ? {} : { title: command.title.trim() }),
          ...(command.goal === undefined ? {} : { goal: command.goal.trim() }),
          ...(command.categories === undefined ? {} : { categories: command.categories }),
          ...(command.tags === undefined ? {} : { tags: command.tags }),
          runType: targetType,
          status,
          directoryPath: nextDirectory,
          relativeDirectory: nextRelativeDirectory,
          ...(command.disposition === undefined ? {} : { disposition: command.disposition }),
          ...(command.nextCheckAt === undefined ? {} : { nextCheckAt: command.nextCheckAt }),
          ...(command.assigneeId === undefined ? {} : { assigneeId: command.assigneeId }),
          ...(unarchiving
            ? {
              reopenedAt: now,
              disposition: "undecided" as const,
              archiveCategory: null,
              archivedAt: null,
              ...(restoredNumbering === undefined
                ? {}
                : {
                  runDate: restoredNumbering.runDate,
                  sequenceNumber: restoredNumbering.sequenceNumber,
                  bucketKey: restoredNumbering.bucketKey,
                }),
            }
            : {}),
          lastActivityAt: now,
          updatedAt: now,
        });
        if (unarchiving && currentProgress !== undefined) {
          const progressUpdate = this.progress.update({
            runId: run.id,
            expectedVersion: currentProgress.version,
            summary: currentProgress.summary,
            completed: currentProgress.completed,
            inProgress: currentProgress.inProgress.length > 0
              ? currentProgress.inProgress
              : currentProgress.nextSteps.slice(0, 1),
            nextSteps: currentProgress.nextSteps,
            decisions: currentProgress.decisions,
            evidence: currentProgress.evidence,
            artifacts: currentProgress.artifacts,
            updatedBy: caller.id,
            updatedByKind: caller.kind,
            updatedAt: now,
          });
          if (progressUpdate === undefined) {
            throw new ResearchError("RUN_PROGRESS_VERSION_CONFLICT", "Run progress changed concurrently");
          }
        }
        return next;
      });
      // 任何元数据更新都算真实活动：解除挂起标记并让磁盘镜像反映最新状态。
      this.runs.clearSuspended(updated.id);
      await writeRunMirror(this.runs.findById(updated.id) ?? updated);
      if (unarchiving) {
        await this.rebaseAssetPaths(
          caller,
          topic,
          updated,
          run.directoryPath,
          run.relativeDirectory,
          nextDirectory,
          nextRelativeDirectory,
          now,
        );
        const mirroredProgress = this.progress.findByRunId(updated.id);
        if (mirroredProgress) await writeProgressMirror(updated, mirroredProgress);
      }
      await stampRunDiskFingerprint(this.runs, updated);
      await this.governance.refreshIndexes(topic);
      this.topics.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: targetType === run.runType ? "RUN_UPDATED" : "RUN_PROMOTED",
        topicId: topic.id,
        fromVersion: run.version,
        toVersion: updated.version,
        inputDigest: digest(command),
        details: {
          fromType: run.runType,
          toType: updated.runType,
          fromStatus: run.status,
          toStatus: updated.status,
          disposition: updated.disposition,
          ...(unarchiving ? { unarchived: true, fromArchiveCategory: run.archiveCategory ?? null } : {}),
        },
        createdAt: now,
      });
      if (unarchiving) {
        logKernelEvent("run.resumed", {
          runId: updated.id,
          via: "research_update_run",
          restoredFromArchive: true,
          relativeDirectory: updated.relativeDirectory,
          by: caller.id,
        });
      }
      trace.step("update_run", { runId: updated.id, version: updated.version });
      return updated;
    } catch (error) {
      if (moved) {
        await fs.rename(nextDirectory, run.directoryPath).catch(() => undefined);
        if (unarchiving) {
          await this.reviveArchiveManifest(run.directoryPath, restoredManifestHistoryPath).catch(() => undefined);
        }
      }
      await this.governance.refreshIndexes(topic).catch(() => undefined);
      throw error;
    }
  }

  async delete(
    caller: CallerIdentity,
    command: DeleteRunCommand,
    trace: TopicTrace,
  ): Promise<{
    runId: string;
    title: string;
    directoryPath: string;
    deletedAt: string;
    tombstoneId: string;
  }> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    if (command.confirmRunId !== run.id) {
      throw new ResearchError(
        "VALIDATION_ERROR",
        "confirmRunId must exactly match runId",
      );
    }
    if (run.version !== command.expectedVersion) {
      throw new ResearchError("RUN_VERSION_CONFLICT", "Run version does not match", {
        expectedVersion: command.expectedVersion,
        currentVersion: run.version,
      });
    }
    const deletedAt = new Date().toISOString();
    const tombstoneId = `tomb_${randomUUID()}`;
    this.database.immediate(() => {
      this.governanceRecords.insertTombstone({
        id: tombstoneId,
        runId: run.id,
        topicId: topic.id,
        title: run.title,
        status: run.status,
        directoryPath: run.directoryPath,
        relativeDirectory: run.relativeDirectory,
        reason: command.reason,
        deletedBy: caller.id,
        deletedByKind: caller.kind,
        snapshot: this.governanceRecords.snapshot(run),
        deletedAt,
      });
      this.topics.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: "RUN_DELETED",
        topicId: topic.id,
        fromVersion: run.version,
        inputDigest: digest(command),
        details: {
          runId: run.id,
          title: run.title,
          directoryPath: run.directoryPath,
          reason: command.reason,
          tombstoneId,
          workspaceFilesPreserved: true,
        },
        createdAt: deletedAt,
      });
      this.runs.deleteRunGraph(run.id);
    });
    this.governance.sync.invalidateTopic(topic.id);
    await this.governance.refreshIndexes(topic);
    trace.step("delete_run_graph", {
      runId: run.id,
      tombstoneId,
      workspaceFilesPreserved: true,
    });
    return {
      runId: run.id,
      title: run.title,
      directoryPath: run.directoryPath,
      deletedAt,
      tombstoneId,
    };
  }

  /**
   * 收藏或取消收藏：只翻转一个独立标记。
   * 不改状态、队列、挂起标记、最后活动时间与版本号，也不写入工作区文件；
   * 被收藏的 Run 仍然照常出现在它原本的队列里。
   */
  async setFavorite(
    caller: CallerIdentity,
    command: SetRunFavoriteCommand,
    trace: TopicTrace,
  ): Promise<SetRunFavoriteResult> {
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    const changedAt = new Date().toISOString();
    const updated = this.database.immediate(() => this.runs.setFavorite(run.id, command.favorite));
    if (updated === undefined) {
      throw new ResearchError("RUN_NOT_FOUND", "Run was not found", { runId: run.id });
    }
    this.topics.insertAudit({
      eventId: `evt_${randomUUID()}`,
      traceId: trace.traceId,
      callerId: caller.id,
      callerKind: caller.kind,
      action: "RUN_FAVORITE_CHANGED",
      topicId: topic.id,
      fromVersion: run.version,
      toVersion: updated.version,
      inputDigest: digest(command),
      details: {
        favorite: updated.favorite,
        status: updated.status,
        lastActivityAt: updated.lastActivityAt,
      },
      createdAt: changedAt,
    });
    trace.step("set_run_favorite", { runId: run.id, favorite: updated.favorite });
    return {
      runId: run.id,
      favorite: updated.favorite,
      version: updated.version,
      changedAt,
    };
  }

  getTopicsRepository(): TopicRepository {
    return this.topics;
  }

  getRunsRepository(): RunRepository {
    return this.runs;
  }

  getGovernanceService(): RunGovernanceService {
    return this.governance;
  }

  private async syncTopicsBestEffort(topicIds: readonly string[]): Promise<void> {
    for (const topicId of topicIds) {
      const topic = this.topics.findById(topicId);
      if (topic === undefined || topic.status !== "active") continue;
      await this.governance.sync.syncTopic(topic).catch(error => {
        logKernelEvent("run.workspace_sync_failed", {
          topicId,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  private async syncIfRunMissing(runId: string): Promise<void> {
    if (this.runs.findById(runId) !== undefined) return;
    const topicIds = this.topics.listIds();
    await this.syncTopicsBestEffort(topicIds);
  }

  visibleDetail(detail: RunDetail) {
    return {
      run: visibleRun(detail.run),
      patches: detail.patches.map(visiblePatch),
      allowedActions: detail.allowedActions,
      readmes: detail.readmes,
      summary: detail.summary,
      ...(detail.reportingGuidance === undefined ? {} : { reportingGuidance: detail.reportingGuidance }),
    };
  }

  /**
   * 拉起已有 Run：一次调用、零版本号。已归档的 Run 由内核移回工作目录、退役归档
   * manifest 并重建索引；已关闭的 Run 重新打开；note 追加到进展决策，不覆盖既有进展。
   * 默认认领负责人，但不覆盖已经登记的负责人。
   */
  async resume(
    caller: CallerIdentity,
    command: ResumeRunCommand,
    trace: TopicTrace,
  ): Promise<ResumeRunResult> {
    await this.syncIfRunMissing(command.runId);
    const { run, topic } = requireRun(this.runs, this.topics, command.runId);
    const now = new Date().toISOString();
    const trimmedNote = command.note?.trim();
    const note = trimmedNote !== undefined && trimmedNote.length > 0 ? trimmedNote : undefined;
    const restoring = run.status === "archived";
    const reopening = run.status !== "active";
    let nextDirectory = run.directoryPath;
    let nextRelativeDirectory = run.relativeDirectory;
    let moved = false;
    let restoredManifestHistoryPath: string | undefined;
    let restoredNumbering: { runDate: string; sequenceNumber: number; bucketKey: string | null } | undefined;
    if (restoring) {
      const restored = await this.restoreFromArchive(topic, run, run.runType);
      nextDirectory = restored.directoryPath;
      nextRelativeDirectory = restored.relativeDirectory;
      restoredManifestHistoryPath = restored.manifestHistoryPath;
      restoredNumbering = {
        runDate: restored.runDate,
        sequenceNumber: restored.sequenceNumber,
        bucketKey: restored.bucketKey,
      };
      moved = true;
    }
    try {
      const result = this.database.immediate(() => {
        const current = this.runs.findById(run.id);
        if (current === undefined) {
          throw new ResearchError("RUN_NOT_FOUND", "Run was not found", { runId: run.id });
        }
        const currentProgress = this.progress.findByRunId(current.id);
        if (currentProgress === undefined) {
          throw new ResearchError("RUN_PROGRESS_NOT_FOUND", "Run progress report was not found", { runId: current.id });
        }
        const claimed = command.claim !== false && current.assigneeId === undefined;
        const decisions = note === undefined
          ? currentProgress.decisions
          : [...currentProgress.decisions, `恢复 ${now}：${note}`];
        const inProgress = currentProgress.inProgress.length > 0
          ? currentProgress.inProgress
          : note === undefined
            ? currentProgress.nextSteps.slice(0, 1)
            : [note];
        // 先解除挂起标记再更新：同一事务内失败会整体回滚，不会留下半解除状态。
        const resumedFromSuspend = this.runs.clearSuspended(current.id);
        let updated: RunRecord;
        try {
          updated = this.runs.update(current.id, {
            expectedVersion: current.version,
            status: "active",
            directoryPath: nextDirectory,
            relativeDirectory: nextRelativeDirectory,
            ...(restoring
              ? {
                archiveCategory: null,
                archivedAt: null,
                ...(restoredNumbering === undefined
                  ? {}
                  : {
                    runDate: restoredNumbering.runDate,
                    sequenceNumber: restoredNumbering.sequenceNumber,
                    bucketKey: restoredNumbering.bucketKey,
                  }),
              }
              : {}),
            ...(reopening
              ? {
                reopenedAt: now,
                disposition: "undecided" as const,
              }
              : {}),
            ...(claimed ? { assigneeId: caller.id } : {}),
            lastActivityAt: now,
            updatedAt: now,
          });
        } catch (error) {
          throw new ResearchError(
            "RUN_VERSION_CONFLICT",
            `Run changed concurrently; retry research_resume_run (${error instanceof Error ? error.message : String(error)})`,
            { runId: current.id },
          );
        }
        const progressUpdate = this.progress.update({
          runId: current.id,
          expectedVersion: currentProgress.version,
          summary: currentProgress.summary,
          completed: currentProgress.completed,
          inProgress,
          nextSteps: currentProgress.nextSteps,
          decisions,
          evidence: currentProgress.evidence,
          artifacts: currentProgress.artifacts,
          updatedBy: caller.id,
          updatedByKind: caller.kind,
          updatedAt: now,
        });
        if (progressUpdate === undefined) {
          throw new ResearchError(
            "RUN_PROGRESS_VERSION_CONFLICT",
            "Run progress changed concurrently",
            { runId: current.id },
          );
        }
        return { updated, progress: progressUpdate, claimed, resumedFromSuspend };
      });
      await writeRunMirror(result.updated);
      if (restoring) {
        await this.rebaseAssetPaths(
          caller,
          topic,
          result.updated,
          run.directoryPath,
          run.relativeDirectory,
          nextDirectory,
          nextRelativeDirectory,
          now,
        );
        // Rebasing references can advance the progress version.
        result.progress = this.progress.findByRunId(result.updated.id) ?? result.progress;
      }
      await writeProgressMirror(result.updated, result.progress);
      await stampRunDiskFingerprint(this.runs, result.updated);
      await this.governance.refreshIndexes(topic);
      this.topics.insertAudit({
        eventId: `evt_${randomUUID()}`,
        traceId: trace.traceId,
        callerId: caller.id,
        callerKind: caller.kind,
        action: restoring ? "RUN_UNARCHIVED" : reopening ? "RUN_REOPENED" : "RUN_RESUMED",
        topicId: topic.id,
        fromVersion: run.version,
        toVersion: result.updated.version,
        inputDigest: digest(command),
        details: {
          runId: run.id,
          fromStatus: run.status,
          toStatus: result.updated.status,
          restoredFromArchive: restoring,
          reopened: reopening,
          claimed: result.claimed,
          resumedFromSuspend: result.resumedFromSuspend,
          ...(note === undefined ? {} : { note }),
          ...(run.archiveCategory === undefined ? {} : { fromArchiveCategory: run.archiveCategory }),
        },
        createdAt: now,
      });
      logKernelEvent("run.resumed", {
        runId: result.updated.id,
        restoredFromArchive: restoring,
        reopened: reopening,
        claimed: result.claimed,
        resumedFromSuspend: result.resumedFromSuspend,
        relativeDirectory: result.updated.relativeDirectory,
        by: caller.id,
      });
      const readmes = await this.readmes.inspectRun(topic, result.updated);
      const summary = await this.governance.summarize(result.updated, topic, new Date(), { readmes });
      const workflowGuidance = buildWorkflowGuidance(result.updated);
      const resumeWarnings: string[] = [];
      const reportingGuidance = this.buildReportingGuidance(result.updated, readmes, {
        force: restoring || result.resumedFromSuspend,
      });
      trace.step("resume_run", {
        runId: result.updated.id,
        version: result.updated.version,
        restoredFromArchive: restoring,
        reopened: reopening,
        claimed: result.claimed,
      });
      return {
        run: result.updated,
        progress: result.progress,
        reopened: reopening,
        restoredFromArchive: restoring,
        claimed: result.claimed,
        resumedFromSuspend: result.resumedFromSuspend,
        ...(note === undefined ? {} : { note }),
        allowedActions: this.allowedActions(result.updated, summary),
        summary,
        ...(resumeWarnings.length === 0 ? {} : { warnings: resumeWarnings }),
        workflowGuidance,
        ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
      };
    } catch (error) {
      if (moved) {
        await fs.rename(nextDirectory, run.directoryPath).catch(() => undefined);
        await this.reviveArchiveManifest(run.directoryPath, restoredManifestHistoryPath).catch(() => undefined);
      }
      await this.governance.refreshIndexes(topic).catch(() => undefined);
      throw error;
    }
  }

  /**
   * 为创建、拉起或按收敛条件读取的 Run 生成任务报告与结构化标注即时引导（纯建议，不构成门禁）。
   * 明确区分两层职责：
   * - 任务报告（Run 根 README.md）：面向人的叙事主报告，负责前因后果与阅读引导（含报告索引与一级资产）；
   * - 结构化标注（progress.json）：面向 AI 接续与内核治理的实时状态、阻塞、决策与证据/产物清单。
   */
  private buildReportingGuidance(
    run: RunRecord,
    readmes: readonly ReadmeRequirement[],
    options: { force: boolean; onlyWhenReadmeIncomplete?: boolean },
  ): ReportingGuidance | undefined {
    if (run.status !== "active") return undefined;
    const rootReadme = readmes.find(item => item.scope === "run");
    const readmeStatus: ReadmeStatus = rootReadme?.status ?? "missing";
    const currentProgress = this.progress.findByRunId(run.id);
    const progressVersion = currentProgress?.version ?? 1;
    const readmeIncomplete = readmeStatus !== "complete";
    const progressUntouched = progressVersion <= 1;
    // 开局判定：进展仍是初始版本且报告尚未完成，说明这一轮还停在「动手之前」。
    const kickoff = progressUntouched && readmeIncomplete;
    const scenario: ReportingScenario = kickoff ? "new-run" : "existing-run";
    const reportPhases: ReportingPhase[] = kickoff
      ? [
        {
          phase: "开局（动手前）",
          when: "创建 Run 后、开始检索、改代码或跑实验之前，先写完这一次再动手。",
          mustCover: [
            "背景与前因：为什么发起、触发问题与前置背景（可链接前置 Run 或文档）。",
            "朴素需求：用户原话式诉求要点，不提前翻译成技术方案。",
            "规划：打算怎么做、路线与备选、验收方式与已知边界；此时是计划，不是既成事实。",
          ],
        },
        {
          phase: "收口（全部做完后）",
          when: "本轮工作全部做完并验证之后，再写第二次。",
          mustCover: [
            "结果·落地：实际改了哪些文件/接口/数据，生成并应用了哪些 patch，执行了哪些关键命令。",
            "结果·汇报：做到了什么、与朴素需求如何对应、哪些未验证、风险与下一步。",
            "补齐「## 报告索引」与「## 一级资产」，并移除 <!-- dashbear-readme:pending --> 标记。",
          ],
        },
      ]
      : [
        {
          phase: "本轮收口（只写一次）",
          when: "本轮修改做完并验证后写一次；不重复写开局的规划。",
          mustCover: [
            "本轮改了什么、为什么改、验证证据与未验证边界。",
            "按 appendPolicy 决定改写既有段落还是追加本轮小节。",
            "同步「## 报告索引」与「## 一级资产」，若仍带 pending 标记则移除。",
          ],
        },
      ];
    const appendPolicy = [
      "破坏性修改（推翻既有结论、结论反转、需要与全文口径保持一致、路径/接口/命名变更需全篇统一）→ 直接改写原段落，改完自查全文没有残留旧结论。",
      "追加性质修改（新增一轮实验、补充证据、新增规划条目、追加验收或后续轮次记录）→ 在对应章节末尾追加带日期或轮次的小节，保留历史叙述，不删除旧内容。",
      "同一轮只写一次报告：先做完并验证，再一次性落笔；不边做边反复改写或多轮追加。",
      "判断不清时按追加处理，并在小节标题写明「第 N 轮（日期）」，避免覆盖前人结论。",
    ];
    const reportContentContract = [
      "必须写：为什么做（背景与触发）、用户朴素需求、规划与取舍（含放弃的路线）、落地事实、验证证据与未验证边界、结论与下一步。",
      "必须写：`## 报告索引` 列出 docs/ 下规划、需求、设计、调研、验收等子报告及用途；`## 一级资产` 登记本目录直接文件与子目录。",
      "不要写：逐条命令流水、每轮高频微观改动、可从 git 与 progress.json 还原的过程日志——这些放 evidence/ 与结构化标注。",
      "覆盖自检：内核必填章节（`## 内容` 或 `## 结果`、`## 一级资产`）必须在，pending 标记在收口时移除。",
    ];
    if (options.onlyWhenReadmeIncomplete === true) {
      if (!readmeIncomplete) return undefined;
    } else if (!options.force && !readmeIncomplete && !progressUntouched) {
      return undefined;
    }
    const readmePath = path.posix.join(run.relativeDirectory.replaceAll("\\", "/"), "README.md");
    const recommendedSections = [
      "背景与前因",
      "朴素需求",
      "目标",
      "范围",
      "规划",
      "方案与推进",
      "结果",
      "报告索引",
      "一级资产",
    ];
    const taskReportResponsibilities = [
      "作为管理台默认展示的面向人的任务主报告，用清晰连贯的 Markdown 讲清前因后果与叙事链（触发背景、朴素需求、目标与范围、规划与取舍、落地事实与验证边界、结论与汇报）。按第四层给定的节奏写作：新建 Run 开局先写一次、收口再写一次，共两次；已有 Run 每轮只写一次。",
      "承担对人阅读引导职责：维护「## 报告索引」列出 docs/ 等目录下的规划、需求、设计、调研、验收等子报告相对链接与用途说明，便于读者在管理台直接点击钻取阅读。",
      "维护「## 一级资产」登记 Run 根目录直接包含的文件与子目录，并在内容就绪后移除 <!-- dashbear-readme:pending --> 标记；不在此堆砌每轮高频微观流水。",
    ];
    const structuredAnnotationResponsibilities = [
      "作为面向 AI 接续与内核治理的结构化标注，通过 research_update_run_progress 维护一句话摘要、已完成、下一步、卡点（写进摘要或下一步，不维护状态标记）、关键决策、证据/产物路径及验证记录。",
      "支撑管理台顶部横置「结构化标注」标签页、治理队列计算、体检清单与多 Agent claims 协作，不与任务报告互相替代。",
    ];
    const hint = kickoff
      ? `第 1 步先写报告再动手：在 ${readmePath} 写清「背景与前因 / 朴素需求 / 规划」，写完再开始检索、改代码或跑实验；全部做完并验证后写第 2 次「结果」（落地事实 + 验证证据 + 汇报）。本轮共写两次，不要边做边反复改写。`
      : readmeIncomplete
        ? `本轮只写一次报告：做完并验证后再一次性写入 ${readmePath}（当前状态：${readmeStatus}）。破坏性/需全文一致的改动直接改写原段落并自查旧结论残留；追加性质的改动在对应章节末尾追加带轮次的小节；补齐「## 报告索引」「## 一级资产」并移除 pending 标记。`
        : `本轮只写一次报告：做完并验证后在 ${readmePath} 按「破坏性→直接改写原段落，追加性质→章节末尾追加本轮小节」落笔，保持「## 报告索引」与「## 一级资产」同步；过程流水写进结构化标注。`;
    return {
      readmePath,
      readmeStatus,
      scenario,
      writeCount: reportPhases.length,
      reportPhases,
      appendPolicy,
      reportContentContract,
      progressVersion,
      taskReportResponsibilities,
      structuredAnnotationResponsibilities,
      recommendedSections,
      hint,
      ...(progressUntouched
        ? {
          updateProgressTemplate: {
            tool: "research_update_run_progress" as const,
            arguments: {
              runId: run.id,
              expectedVersion: progressVersion,
              summary: `开始推进：${run.title}`,
            },
          },
        }
        : {}),
    };
  }

  /** 复用候选与概况：让 Agent 在新建之前先看见能接手的旧 Run。 */
  private reuseHints(
    topic: TopicRecord,
    excludeRunId?: string,
  ): { reuseCandidates: ReuseCandidate[]; backlog: RunBacklog } {
    const rows = this.runs.listByTopic(topic.id);
    const backlog: RunBacklog = {
      active: rows.filter(run => run.status === "active").length,
      archived: rows.filter(run => run.status === "archived").length,
      total: rows.length,
    };
    // 复用默认来自活跃池：已归档的 Run 只有在用户显式指定时才拉起，因此不再作为候选。
    const reuseCandidates = rows
      .filter(run => run.id !== excludeRunId && run.status !== "archived")
      .sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt)
        || right.id.localeCompare(left.id))
      .slice(0, 5)
      .map((run): ReuseCandidate => ({
        runId: run.id,
        title: run.title,
        goal: run.goal,
        runType: run.runType,
        status: run.status,
        disposition: run.disposition,
        relativeDirectory: run.relativeDirectory,
        lastActivityAt: run.lastActivityAt,
        reason: "在活跃池中，可以直接接着做",
        resume: {
          tool: "research_resume_run",
          arguments: { runId: run.id, note: `复用已有 Run：${run.title}` },
        },
      }));
    return { reuseCandidates, backlog };
  }

  /**
   * 归档回退：把归档目录移回工作区，并换成本日期的新编号，避免后续改动继续落在
   * 很久以前的那条记录里。同名目录冲突时顺延编号，不把回退变成新的阻塞。
   */
  private async restoreFromArchive(
    topic: TopicRecord,
    run: RunRecord,
    targetType: RunType,
  ): Promise<{
    directoryPath: string;
    relativeDirectory: string;
    manifestHistoryPath: string | undefined;
    runDate: string;
    sequenceNumber: number;
    bucketKey: string | null;
  }> {
    if (!(await fs.stat(run.directoryPath).then(() => true, () => false))) {
      throw new ResearchError(
        "RUN_STATUS_CONFLICT",
        "Archived Run directory is missing; restore the directory before resuming",
        { runId: run.id, directoryPath: run.directoryPath },
      );
    }
    const topicTimeZone = typeof topic.preferences.timezone === "string"
      ? topic.preferences.timezone
      : this.timeZone;
    const runDate = localDate(topicTimeZone, new Date());
    const directoryName = (sequenceNumber: number) =>
      `${runDate}-${String(sequenceNumber).padStart(2, "0")}-${run.slug}`;
    let sequenceNumber = this.runs.nextSequence(topic.id, runDate);
    let relativeDirectory = path.posix.join("runs", targetType, directoryName(sequenceNumber));
    let directoryPath = assertInside(topic.workspaceRoot, path.join(topic.workspaceRoot, relativeDirectory));
    while (await fs.stat(directoryPath).then(() => true, () => false)) {
      sequenceNumber += 1;
      relativeDirectory = path.posix.join("runs", targetType, directoryName(sequenceNumber));
      directoryPath = assertInside(topic.workspaceRoot, path.join(topic.workspaceRoot, relativeDirectory));
    }
    await ensureDirectoryWithReadme(path.dirname(directoryPath), {
      title: `${targetType} Runs`,
      purpose: `保存 ${targetType} 类型 Run。`,
    });
    await fs.rename(run.directoryPath, directoryPath);
    const manifestHistoryPath = await this.retireArchiveManifest(directoryPath);
    const bucketSuffix = run.bucketKey === undefined
      ? undefined
      : run.bucketKey.slice(run.bucketKey.indexOf(":") + 1);
    return {
      directoryPath,
      relativeDirectory,
      manifestHistoryPath,
      runDate,
      sequenceNumber,
      bucketKey: bucketSuffix === undefined ? null : `${runDate}:${bucketSuffix}`,
    };
  }

  /**
   * 目录改名后把已登记的绝对路径重新指向新目录。只改写确实搬过去的文件，不伪造
   * 不存在的目标；其余记录保持原样，由对账如实暴露。
   */
  private async rebaseAssetPaths(
    caller: CallerIdentity,
    topic: TopicRecord,
    run: RunRecord,
    previousDirectory: string,
    previousRelativeDirectory: string,
    nextDirectory: string,
    nextRelativeDirectory: string,
    now: string,
  ): Promise<void> {
    const exists = (target: string) => fs.stat(target).then(() => true, () => false);
    for (const patch of this.runs.listPatches(run.id)) {
      const patchPath = path.join(nextDirectory, "patches", path.basename(patch.patchPath));
      const manifestPath = path.join(nextDirectory, "patches", path.basename(patch.manifestPath));
      if (!(await exists(patchPath)) || !(await exists(manifestPath))) continue;
      this.runs.updatePatch({ patchId: patch.id, patchPath, manifestPath, updatedAt: now });
    }
    for (const release of this.governanceRecords.listWorkspaceReleases(run.id)) {
      const patchPath = release.patchPath === undefined
        ? undefined
        : path.join(nextDirectory, "releases", path.basename(release.patchPath));
      const manifestPath = release.manifestPath === undefined
        ? undefined
        : path.join(nextDirectory, "releases", path.basename(release.manifestPath));
      if (patchPath === undefined && manifestPath === undefined) continue;
      if (patchPath !== undefined && !(await exists(patchPath))) continue;
      if (manifestPath !== undefined && !(await exists(manifestPath))) continue;
      this.governanceRecords.updateWorkspaceReleasePaths({
        id: release.id,
        ...(patchPath === undefined ? {} : { patchPath }),
        ...(manifestPath === undefined ? {} : { manifestPath }),
      });
    }
    const progress = this.progress.findByRunId(run.id);
    if (progress === undefined) return;
    const operations = this.governanceRecords.listArchiveOperations(run.id);
    const pairs: Array<[string, string]> = [
      [previousDirectory.replaceAll("\\", "/"), nextDirectory],
      [previousRelativeDirectory, nextRelativeDirectory],
      ...operations.flatMap(operation => [
        [operation.sourceDirectory.replaceAll("\\", "/"), nextDirectory] as [string, string],
        [operation.targetDirectory.replaceAll("\\", "/"), nextDirectory] as [string, string],
        [
          path.relative(topic.workspaceRoot, operation.sourceDirectory).replaceAll("\\", "/"),
          nextRelativeDirectory,
        ] as [string, string],
      ]),
    ];
    const rewrite = async (reference: RunProgressReference): Promise<RunProgressReference> => {
      const normalized = reference.path.replaceAll("\\", "/");
      for (const [prefix, replacement] of pairs) {
        if (prefix.length === 0 || !normalized.startsWith(prefix)) continue;
        const candidate = `${replacement}${normalized.slice(prefix.length)}`;
        const resolved = path.isAbsolute(candidate) ? candidate : path.join(topic.workspaceRoot, candidate);
        if (candidate !== reference.path && await exists(resolved)) return { ...reference, path: candidate };
      }
      return reference;
    };
    const evidence = await Promise.all(progress.evidence.map(rewrite));
    const artifacts = await Promise.all(progress.artifacts.map(rewrite));
    const changed = evidence.some((value, index) => value.path !== progress.evidence[index]!.path)
      || artifacts.some((value, index) => value.path !== progress.artifacts[index]!.path);
    if (!changed) return;
    this.progress.update({
      runId: run.id,
      expectedVersion: progress.version,
      summary: progress.summary,
      completed: progress.completed,
      inProgress: progress.inProgress,
      nextSteps: progress.nextSteps,
      decisions: progress.decisions,
      evidence,
      artifacts,
      updatedBy: caller.id,
      updatedByKind: caller.kind,
      updatedAt: now,
    });
  }

  /** 归档 manifest 退役到 manifest-history：保留痕迹，但不再冒充当前归档状态。 */
  private async retireArchiveManifest(directoryPath: string): Promise<string | undefined> {
    const manifestPath = path.join(directoryPath, "manifest.json");
    if (!(await fs.stat(manifestPath).then(() => true, () => false))) return undefined;
    const historyDirectory = path.join(directoryPath, "manifest-history");
    await fs.mkdir(historyDirectory, { recursive: true });
    const historyPath = path.join(
      historyDirectory,
      `${new Date().toISOString().replaceAll(":", "-")}-restored-manifest.json`,
    );
    await fs.rename(manifestPath, historyPath);
    // manifest 退役后目录资产发生变化，Run 自身索引必须跟着如实刷新。
    await repairAssetIndex(path.join(directoryPath, "README.md")).catch(() => false);
    return historyPath;
  }

  private async reviveArchiveManifest(directoryPath: string, historyPath: string | undefined): Promise<void> {
    if (historyPath === undefined) return;
    await fs.rename(historyPath, path.join(directoryPath, "manifest.json"));
  }

  private async reopenDaily(
    caller: CallerIdentity,
    topic: TopicRecord,
    run: RunRecord,
    command: CreateRunCommand,
    trace: TopicTrace,
    now: string,
  ): Promise<RunRecord> {
    if (run.status === "active") return run;
    const currentProgress = this.progress.findByRunId(run.id);
    if (currentProgress === undefined) {
      throw new ResearchError("RUN_PROGRESS_NOT_FOUND", "Daily Run progress report was not found", { runId: run.id });
    }
    const updated = this.database.immediate(() => {
      const next = this.runs.update(run.id, {
        expectedVersion: run.version,
        status: "active",
        reopenedAt: now,
        disposition: "undecided",
        lastActivityAt: now,
        updatedAt: now,
      });
      const progressUpdate = this.progress.update({
        runId: run.id,
        expectedVersion: currentProgress.version,
        summary: `复用 daily bucket：${command.goal.trim()}`,
        completed: currentProgress.completed,
        inProgress: [command.goal.trim()],
        nextSteps: command.acceptance,
        decisions: [...currentProgress.decisions, "同一日期和 bucket 的 daily Run 重新打开继续使用"],
        evidence: currentProgress.evidence,
        artifacts: currentProgress.artifacts,
        updatedBy: caller.id,
        updatedByKind: caller.kind,
        updatedAt: now,
      });
      if (progressUpdate === undefined) {
        throw new ResearchError("RUN_PROGRESS_VERSION_CONFLICT", "Daily Run progress changed concurrently");
      }
      return next;
    });
    await writeRunMirror(updated);
    await this.governance.refreshIndexes(topic);
    this.topics.insertAudit({
      eventId: `evt_${randomUUID()}`,
      traceId: trace.traceId,
      callerId: caller.id,
      callerKind: caller.kind,
      action: "RUN_REOPENED",
      topicId: topic.id,
      fromVersion: run.version,
      toVersion: updated.version,
      inputDigest: digest(command),
      details: { runId: run.id, reason: "daily bucket reuse" },
      createdAt: now,
    });
    return updated;
  }

  /**
   * 默认工作区模式：直接使用正式工作区。独享 worktree 的唯一目的是生成 patch，
   * 需要时由 Agent 显式调用 research_prepare_run_workspace 准备，生成 patch 后即销毁。
   */
  private async defaultWorkspaceMode(_topic: TopicRecord): Promise<WorkspaceMode> {
    return "direct";
  }

  private allowedActions(
    run: Pick<RunRecord, "id" | "status" | "candidateStatus">,
    summary: RunSummary,
  ): string[] {
    if (run.status === "archived") {
      return ["research_get_run", "research_resume_run", "research_reconcile_runs"];
    }
    const actions = ["research_get_run", "research_resume_run", "research_update_run", "research_reconcile_runs"];
    // 归档不设前置门禁：任何未归档 Run 都可以发起归档交付，是否成立由归档流程按内容判断。
    actions.push("research_archive_run");
    if (run.candidateStatus === "prepared") actions.push("research_release_run_workspace");
    if (run.status === "active") {
      actions.push("research_prepare_run_workspace", "research_create_patch");
    }
    if (summary.patches.total > 0) {
      actions.push("research_validate_patch", "research_apply_patch", "research_reverse_patch");
    }
    if (run.candidateStatus !== "prepared") actions.push("research_delete_run");
    return actions;
  }
}
