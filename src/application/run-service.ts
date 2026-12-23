import type { AcceptanceAddition } from "../domain/run.js";
import { randomUUID } from "node:crypto";
import { lstatSync, promises as fs } from "node:fs";
import path from "node:path";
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
import { progressResolver } from "./progress-references.js";
import type { RunProgressRecord, RunProgressReference } from "../domain/run-progress.js";
import { digest } from "../domain/values.js";
import { logKernelEvent } from "../audit/kernel-log.js";
import { ResearchError } from "../errors/research-error.js";
import { ensureDirectoryWithReadme } from "../infrastructure/directory-readme.js";
import { assertInside, removePathWithoutFollowingLinks } from "../infrastructure/filesystem.js";
import { gitRoot } from "../infrastructure/git.js";
import { KernelDatabase } from "../storage/database.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import type { AutoArchiveService } from "./auto-archive-service.js";
import {
  buildGuidanceNextRead,
  reportBreadcrumb,
  buildRunSplitReminder,
  buildWorkflowGuidance,
  countRunRootLooseEntries,
  mergeRecommendedGuidanceIds,
  resolveRecommendedGuidanceIds,
  toCustomL4Hints,
  type GuidanceNextRead,
  type L4RuleMatchContext,
  type L4RuleMatcher,
  type MatchedL4Rule,
  type WorkflowGuidance,
} from "./workflow-guidance.js";
import { ReadmeService, type ReadmeRequirement, type ReadmeStatus } from "./readme-service.js";
import { requireActiveTopic, requireTopic } from "./research-access.js";
import { requireRun } from "./run-access.js";
import { createRunScaffold, writeProgressMirror, writeRunMirror } from "./run-files.js";
import { withCreationLock, verifyCreation } from "./run-creation.js";
import { runName, runRelativeDirectory } from "./run-name.js";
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
  workflow?: string;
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
 * 明确告知 Agent 双层职责：Run 根 README.md 承担面向研究者的自由叙事主汇报，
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
  /** 1-2 句自由叙事汇报核心要求（summary 模式下也必须保留）。 */
  narrativeFocus: string;
  /** 按当前 Run 类别/workflow 与动作推荐阅读的 Playbook / 规范条目 ID。 */
  recommendedGuidanceIds: string[];
  /** 可直接照抄的 L2 经验阅读调用模板，按推荐顺序列出。 */
  nextRead?: GuidanceNextRead[];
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
  keepOpen?: boolean;
  nextCheckAt?: string | null;
  assigneeId?: string | null;
  appendAcceptance?: AcceptanceAddition;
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
  splitReminder?: string;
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
    archiveCategory, disposition, favorite, keepOpen, lastActivityAt, candidateStatus } = run;
  return { id, topicId, title, runType, status, directoryPath, relativeDirectory, version,
    archiveCategory, disposition, favorite: favorite === true, keepOpen, lastActivityAt, candidateStatus, patchCount };
}

export interface ListRunsResult {
  items: RunListItem[];
  nextCursor?: string;
  total: number;
  queueCounts: Record<RunQueue, number>;
}

export class RunService {
  private readonly listScans = new Map<string, Promise<void>>();
  private readonly topics: TopicRepository;
  private readonly runs: RunRepository;
  private readonly progress: RunProgressRepository;
  private readonly governanceRecords: RunGovernanceRepository;
  private readonly readmes: ReadmeService;

  constructor(
    private readonly database: KernelDatabase,
    private readonly workspaceService: WorkspaceService,
    private readonly governance = new RunGovernanceService(database),
    private readonly suspend?: SuspendService,
    private readonly timeZone = process.env.DASHBEAR_TIMEZONE ?? "Asia/Shanghai",
    private readonly autoArchive?: AutoArchiveService,
    private readonly l4RuleMatcher?: L4RuleMatcher,
  ) {
    this.readmes = new ReadmeService(database);
    this.topics = new TopicRepository(database.connection);
    this.runs = new RunRepository(database.connection);
    this.progress = new RunProgressRepository(database.connection);
    this.governanceRecords = new RunGovernanceRepository(database.connection);
  }

  private matchCustomL4Rules(context: L4RuleMatchContext): MatchedL4Rule[] {
    if (this.l4RuleMatcher === undefined) return [];
    try {
      return this.l4RuleMatcher(context);
    } catch (error) {
      logKernelEvent("guidance.l4_match_failed", {
        trigger: context.trigger,
        reason: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  // 一次创建跨越 SQLite 和异步文件操作。同一内核的所有客户端按课题排队，
  // 后到请求只看到已完成的脚手架或已回滚的失败，不占用其他课题的写入队列。
  private static readonly creations = new Map<string, Promise<void>>();

  async create(caller: CallerIdentity, command: CreateRunCommand, trace: TopicTrace): Promise<CreateRunResult> {
    const key = command.topicId;
    const queues = RunService.creations;
    const previous = queues.get(key) ?? Promise.resolve();
    const result = previous.then(() => withCreationLock(this.database.databasePath, key,
      () => this.createOnce(caller, command, trace)));
    const tail = result.then(() => undefined, () => undefined);
    queues.set(key, tail);
    try {
      return await result;
    } finally {
      if (queues.get(key) === tail) queues.delete(key);
    }
  }

  /** 预览和写入共用请求解析。请求键跨调用方、限本课题；旧版调用方回执只在原课题读取。 */
  private planCreation(caller: CallerIdentity, command: CreateRunCommand) {
    const topic = requireActiveTopic(this.topics, command.topicId);
    const requestHash = digest(command);
    const receipt = {
      callerId: topic.id, toolName: "research_create_run:v2", key: command.idempotencyKey, requestHash,
    };
    const replay = this.topics.getIdempotency(receipt.callerId, receipt.toolName, receipt.key)
      ?? this.topics.getIdempotency(caller.id, "research_create_run", receipt.key);
    const name = runName(command.slug ?? command.title, command.runType);
    const now = new Date();
    const runDate = localDate(typeof topic.preferences.timezone === "string" ? topic.preferences.timezone : this.timeZone, now);
    const bucketKey = command.runType === "daily"
      ? `${runDate}:${command.slug ? name.fragment : "default"}` : undefined;
    const base = { topic, receipt, name, runDate, bucketKey, nowIso: now.toISOString() };
    // 未完成请求不能经同一交付或无键 daily 间接取得成功回执。
    const intents = this.runs.pendingCreations(topic.id);
    const own = intents.find(item => item.requestKey === receipt.key);
    if (own && own.requestHash !== requestHash) {
      throw new ResearchError("IDEMPOTENCY_CONFLICT", "未完成请求已使用此键，参数不同。", { runId: own.runId });
    }
    const saved = replay ? JSON.parse(replay.response_json) as RunRecord : undefined;
    const pending = own ?? (saved?.topicId !== topic.id && intents.find(item => command.deliveryKey
      ? item.deliveryKey === command.deliveryKey && item.goal === command.goal.trim()
      : bucketKey && !item.deliveryKey && item.bucketKey === bucketKey));
    if (pending) {
      throw new ResearchError("RUN_STATUS_CONFLICT", "创建尚未确认完成，未重放或补建。请用 dashbear run reconcile 核对。",
        { runId: pending.runId, relativeDirectory: pending.relativeDirectory });
    }
    if (replay && saved?.topicId === topic.id) {
      if (replay.request_hash !== requestHash) {
        throw new ResearchError("IDEMPOTENCY_CONFLICT",
          "本课题已用此 idempotencyKey 创建或复用 Run，但请求参数不同。重试请保持原参数，新请求请换键。",
          { topicId: topic.id, runId: saved.id });
      }
      const current = this.runs.findById(saved.id);
      if (!current || current.topicId !== topic.id) {
        throw new ResearchError("RUN_NOT_FOUND", "原请求的 Run 已取消登记，请核对历史并为新请求换键。", { runId: saved.id });
      }
      if (current.directoryMissing) name.warnings.push("原请求的目录标记缺失，保留登记。请用 dashbear run reconcile 核对。");
      if (current.status === "archived") name.warnings.push("原请求指向已归档 Run，仅返回当前登记，不拉起。新建请换请求键。");
      return { ...base, existing: current, reason: "idempotency" };
    }
    // 显式交付以键和目标为准；只有未给交付键的 daily 才回退到同日无键桶。
    const existing = command.deliveryKey !== undefined
      ? this.runs.listByDeliveryKey(topic.id, command.deliveryKey)
          .find(run => run.status !== "archived" && !run.directoryMissing && run.goal === command.goal.trim())
      : bucketKey ? this.runs.findOpenDaily(topic.id, bucketKey) : undefined;
    return { ...base, existing, reason: command.deliveryKey ? "deliveryKey" : "dailyBucket" };
  }

  /** 删除登记后原目录仍属于用户。预览和正式分配一起顺延，最终以独占 mkdir 为准。 */
  private nextLocation(topic: TopicRecord, type: RunType, date: string, slug: string) {
    for (let sequenceNumber = this.runs.nextSequence(topic.id, date); ; sequenceNumber++) {
      const relativeDirectory = runRelativeDirectory(type, date, sequenceNumber, slug);
      const directoryPath = assertInside(topic.workspaceRoot, path.join(topic.workspaceRoot, relativeDirectory));
      if (!lstatSync(directoryPath, { throwIfNoEntry: false })) return { sequenceNumber, relativeDirectory, directoryPath };
    }
  }

  previewCreation(caller: CallerIdentity, command: CreateRunCommand) {
    // 同一次预览的回执、预留和复用查询共享只读快照。
    const { topic, existing, reason, name, runDate } = this.database.connection.transaction(
      () => this.planCreation(caller, command),
    ).deferred();
    const relativeDirectory = existing?.relativeDirectory ?? this.nextLocation(topic, command.runType, runDate, name.slug).relativeDirectory;
    return {
      preview: { relativeDirectory, slug: existing?.slug ?? name.slug,
        ...(existing ? { runId: existing.id, reason } : {}) },
      reused: !!existing, warnings: name.warnings,
    };
  }

  /** 请求、交付匹配与新身份预留共用短事务。写盘完成后才能发布成功回执。 */
  private reserveCreation(caller: CallerIdentity, command: CreateRunCommand) {
    const plan = this.planCreation(caller, command);
    const { topic, existing, receipt, name: { slug }, runDate, bucketKey, nowIso } = plan;
    if (existing) {
      return { ...plan, run: existing, reused: true };
    }
    const { requestHash } = receipt;
    const { sequenceNumber, relativeDirectory, directoryPath } = this.nextLocation(topic, command.runType, runDate, slug);
    const normalizedWorkflow = command.workflow?.trim();
    const categories = normalizedWorkflow !== undefined && normalizedWorkflow.length > 0
      ? [...new Set([...command.categories, normalizedWorkflow])]
      : command.categories;
    const run = this.runs.insert({
      id: `run_${randomUUID()}`,
      topicId: topic.id,
      runType: command.runType,
      title: command.title.trim(),
      goal: command.goal.trim(),
      slug,
      categories,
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
    this.runs.reserveCreation(run, receipt.key, requestHash);
    return { ...plan, run, reused: false };
  }

  private async createOnce(caller: CallerIdentity, command: CreateRunCommand, trace: TopicTrace): Promise<CreateRunResult> {
    const reservation = this.database.immediate(() => this.reserveCreation(caller, command));
    const { topic, receipt, reason, name: { warnings }, nowIso } = reservation;
    if (reservation.reused) {
      const existing = reservation.run;
      const run = reason === "dailyBucket" ? await this.reopenDaily(caller, topic, existing, command, trace, nowIso) : existing;
      await verifyCreation(run);
      const guidance = await this.creationGuidance(topic, run, command.workflow);
      if (reason !== "idempotency") {
        this.topics.saveIdempotency({ ...receipt, response: run, createdAt: nowIso });
      }
      trace.step("reuse_run", { runId: run.id, reason });
      logKernelEvent("run.reused", { runId: run.id, reason, by: caller.id });
      return { run, reused: true, ...guidance, warnings, ...this.reuseHints(topic, run) };
    }

    let ownsDirectory = false;
    let created = reservation.run;
    const { directoryPath } = created;
    try {
      // 独占新目录。绝不覆盖未登记的同名内容，也不在失败清理时删除它。
      await fs.mkdir(path.dirname(created.directoryPath), { recursive: true });
      await fs.mkdir(created.directoryPath);
      ownsDirectory = true;
      // 默认直接使用正式工作区；显式请求 isolated/direct 时才准备对应工作区，worktree 的唯一用途是生成 patch。
      const autoMode = command.workspaceMode === "auto";
      const requestedMode = command.workspaceMode === "auto"
        ? await this.defaultWorkspaceMode(topic)
        : command.workspaceMode;
      const scaffoldRules = this.matchCustomL4Rules({
        trigger: "run_scaffold",
        runType: created.runType,
        ...(command.workflow === undefined ? {} : { workflow: command.workflow }),
        categories: created.categories,
      });
      const scaffoldHints = toCustomL4Hints(scaffoldRules);
      await createRunScaffold({
        run: created,
        topic,
        workspaceMode: requestedMode,
        acceptance: command.acceptance,
        nonGoals: command.nonGoals,
        ...(scaffoldHints.length > 0 ? { customHints: scaffoldHints } : {}),
      });
      const initialProgress = this.progress.findByRunId(created.id);
      if (initialProgress !== undefined) {
        await writeProgressMirror(created, initialProgress);
      }
      await stampRunDiskFingerprint(this.runs, created);
      // 索引只加入本次创建，不能顺带发布其他中断的预留。
      await this.governance.refreshIndexes(topic, [...this.runs.listByTopic(topic.id), created]);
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
          }, trace, { run: created, topic });
        } catch (error) {
          // 显式请求的工作区失败照实抛出；默认解析出的独享 worktree 失败只降级，不回滚已创建的 Run。
          if (!autoMode) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          warnings.push(
            `独享 worktree 准备失败（${reason}）；Run 仍可在正式工作区直接使用，需要隔离时调用 research_prepare_run_workspace 重试。`,
          );
          logKernelEvent("run.workspace_prepare_degraded", { runId: created.id, reason });
        }
        created = this.runs.findById(created.id, "registered")!;
      }
      const hints = this.reuseHints(topic, created, true);
      if (hints.reuseCandidates.length > 0) {
        warnings.push(
          `已新建 Run。另有相同目标的未归档任务，请核对交付范围。`,
        );
      }
      await verifyCreation(created);
      const guidance = await this.creationGuidance(topic, created, command.workflow);
      // 复用、重放和拉起都有引导，只有真正新建才需要开题提醒。
      if (created.runType === "explore" && !created.acceptance.length) {
        guidance.workflowGuidance.acceptanceReminder =
          "尚未登记验收条件。可在归档前用 dashbear run update 补记条件和来源，补记不算预注册。";
      }
      // 成功回执是最后一步。退出后即使响应丢失，也不能再回滚已经确认的结果。
      this.database.immediate(() => {
        if (!this.runs.releaseCreation(created, receipt.key, receipt.requestHash)) {
          throw new ResearchError("RUN_STATUS_CONFLICT", "原创建预留已改变，请核对登记。", { runId: created.id });
        }
        // 即使有旧版同步曾在预留期写过缺失，本次核验通过才允许复位。
        this.runs.setDirectoryMissing(created, false);
        this.topics.insertAudit({
          eventId: `evt_${randomUUID()}`,
          traceId: trace.traceId,
          callerId: caller.id,
          callerKind: caller.kind,
          action: "RUN_CREATED",
          topicId: topic.id,
          toVersion: created.version,
          inputDigest: receipt.requestHash,
          details: {
            runId: created.id,
            runType: created.runType,
            relativeDirectory: created.relativeDirectory,
            deliveryKey: created.deliveryKey,
            acceptance: created.acceptance,
            ...(command.forceReason === undefined ? {} : { forceReason: command.forceReason }),
          },
          createdAt: new Date().toISOString(),
        });
        this.topics.saveIdempotency({ ...receipt, response: created, createdAt: nowIso });
      });
      trace.step("write_idempotency", { runId: created.id });
      logKernelEvent("run.created", { runId: created.id, topicId: topic.id, runType: created.runType,
        relativeDirectory: created.relativeDirectory, title: created.title, by: caller.id });
      return {
        run: created,
        reused: false,
        ...guidance,
        warnings,
        ...hints,
        ...(workspace === undefined ? {} : { workspace }),
      };
    } catch (error) {
      // 已确认、身份已改变或已被显式取消的登记均不在本次清理范围。
      const latest = this.runs.findById(created.id, "registered");
      if (!latest || latest.directoryPath !== directoryPath || latest.status !== "active"
          || !this.runs.pendingCreations(topic.id).some(item => item.runId === created.id
            && item.requestKey === receipt.key && item.requestHash === receipt.requestHash)) throw error;
      if (latest.candidateStatus === "prepared") {
        await this.workspaceService.removeCandidate(topic.workspaceRoot, latest).catch(() => undefined);
      }
      // 保留预留直到自有目录清理完毕，防止同步把待回滚镜像重新导入。
      if (ownsDirectory) {
        await removePathWithoutFollowingLinks(directoryPath)
          .then(links => {
            if (links.length > 0) logKernelEvent("run.rollback_links_removed", { directoryPath, links });
          })
          .catch(() => { throw error; });
      }
      const released = this.database.immediate(() => {
        if (!this.runs.releaseCreation(latest, receipt.key, receipt.requestHash)) return false;
        this.runs.deleteById(latest.id);
        return true;
      });
      if (!released) throw error;
      await this.governance.refreshIndexes(topic).catch(() => undefined);
      throw error;
    }
  }

  async get(caller: CallerIdentity, runId: string, trace: TopicTrace, checkDrift = false): Promise<RunDetail> {
    await this.syncIfRunMissing(runId);
    const { run, topic } = requireRun(this.runs, this.topics, runId);
    const patches = this.runs.listPatches(run.id);
    const readmes = await this.readmes.inspectRun(topic, run, undefined, true);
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
      action: "get",
    });
    const currentProgress = this.progress.findByRunId(run.id);
    const rootLooseEntries = await countRunRootLooseEntries(run.directoryPath);
    const splitReminder = buildRunSplitReminder({
      ...(currentProgress === undefined ? {} : { progressVersion: currentProgress.version }),
      patchCount: patches.length,
      rootLooseEntries,
    });
    return {
      run,
      patches,
      allowedActions: this.allowedActions(run, summary),
      readmes,
      summary,
      ...(reportingGuidance === undefined ? {} : { reportingGuidance }),
      ...(splitReminder === undefined ? {} : { splitReminder }),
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
    await this.syncTopicsBestEffort(topicIds, true);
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
    const addition = command.appendAcceptance;
    // 在任何目录操作前判断，不能借同一请求的 status=active 解冻补记。
    if (addition && run.status !== "active") {
      throw new ResearchError("RUN_STATUS_CONFLICT", "归档记录已冻结，不能补记验收条件。", { runId: run.id });
    }
    // 归档可逆：重新打开已归档 Run 时由内核把目录移回工作区、退役 manifest 并重建索引。
    const unarchiving = run.status === "archived" && command.status === "active";
    if (command.keepOpen !== undefined && run.status === "archived" && !unarchiving) {
      throw new ResearchError("RUN_STATUS_CONFLICT", "已归档任务需恢复后才能设置常驻。", { runId: run.id });
    }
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
        if (addition) {
          // 类型变更可能经过异步搬迁，写锁内重新核对状态和版本，再与同一 Run 的既有补记比较。
          const latest = requireRun(this.runs, this.topics, run.id).run;
          if (latest.status !== "active" || latest.topicId !== run.topicId) {
            throw new ResearchError("RUN_STATUS_CONFLICT", "Run 已变化，不能补记。");
          }
          if (latest.version !== command.expectedVersion) {
            throw new ResearchError("RUN_VERSION_CONFLICT", "Run 版本已变化，请重新读取。");
          }
          const history = this.topics.acceptanceHistories(topic.id, [latest]).get(run.id)!;
          if (history.additions.some(item => item.criterion === addition.criterion && item.source === addition.source)) {
            throw new ResearchError("VALIDATION_ERROR", "同一条件与来源已经补记，请读取 Run 核对。");
          }
          this.topics.insertAudit({
            eventId: `evt_${randomUUID()}`, traceId: trace.traceId,
            callerId: caller.id, callerKind: caller.kind, action: "RUN_ACCEPTANCE_ADDED",
            topicId: topic.id, fromVersion: latest.version, toVersion: latest.version + 1,
            inputDigest: digest(command), details: { runId: run.id, addition },
            createdAt: new Date().toISOString(),
          });
        }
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
          ...(command.keepOpen === undefined ? {} : { keepOpen: command.keepOpen }),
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
              : [],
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
          ...(command.keepOpen === undefined ? {} : { keepOpen: updated.keepOpen }),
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

  private async syncTopicsBestEffort(topicIds: readonly string[], listing = false): Promise<void> {
    for (const topicId of topicIds) {
      const topic = this.topics.findById(topicId);
      if (topic === undefined || topic.status !== "active") continue;
      // 不同队列与搜索可共享同一轮在途扫描。完成即释放，后续读取和缺失定位仍能发现外部变化。
      const key = JSON.stringify([topicId, topic.workspaceRoot, topic.version]);
      const pending = listing && this.listScans.get(key);
      if (pending) {
        await pending;
        continue;
      }
      const scan = this.governance.sync.syncTopic(topic).then(() => {}, error => {
        logKernelEvent("run.workspace_sync_failed", {
          topicId,
          reason: error instanceof Error ? error.message : String(error),
        });
      });
      if (listing) this.listScans.set(key, scan);
      try { await scan; }
      finally { if (listing) this.listScans.delete(key); }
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
      ...(detail.splitReminder === undefined ? {} : { splitReminder: detail.splitReminder }),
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
          : [];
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
      const readmes = await this.readmes.inspectRun(topic, result.updated, undefined, true);
      const summary = await this.governance.summarize(result.updated, topic, new Date(), { readmes });
      const matchedRules = this.matchCustomL4Rules({
        trigger: "resume_run",
        runType: result.updated.runType,
        categories: result.updated.categories,
      });
      const rootLooseEntries = await countRunRootLooseEntries(result.updated.directoryPath);
      const workflowGuidance = buildWorkflowGuidance(result.updated, {
        readmeStatus: readmes.find(item => item.scope === "run")?.status,
        action: "resume",
        matchedRules,
        splitMetrics: {
          progressVersion: result.progress.version,
          patchCount: summary.patches.total,
          rootLooseEntries,
        },
      });
      const resumeWarnings: string[] = [];
      if (summary.signals.overlappingPaths.length) {
        resumeWarnings.push(`与其他 Run 有 ${summary.signals.overlappingPaths.length} 个改动路径重叠，请核对 summary.signals.overlappingPaths。`);
      }
      const reportingGuidance = this.buildReportingGuidance(result.updated, readmes, {
        force: restoring || result.resumedFromSuspend,
        action: "resume",
        matchedRules,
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

  /** 新建、幂等重放、交付复用和 daily 接续共享同一份现场事实与提示。 */
  private async creationGuidance(topic: TopicRecord, run: RunRecord, workflow?: string) {
    const selection = workflow === undefined ? {} : { workflow };
    const matchedRules = this.matchCustomL4Rules({
      trigger: "create_run", runType: run.runType, categories: run.categories, ...selection,
    });
    const readmes = await this.readmes.inspectRun(topic, run);
    const context = { action: "create" as const, matchedRules, ...selection };
    const workflowGuidance = buildWorkflowGuidance(run, {
      ...context, readmeStatus: readmes.find(item => item.scope === "run")?.status,
    });
    const reportingGuidance = this.buildReportingGuidance(run, readmes, { ...context, force: false });
    return { readmes, workflowGuidance, ...(reportingGuidance ? { reportingGuidance } : {}) };
  }

  /**
   * 为创建、拉起或按收敛条件读取的 Run 生成任务报告与结构化标注即时引导（纯建议，不构成门禁）。
   * 明确区分两层职责：
   * - 任务报告（Run 根 README.md）：面向研究者的自由叙事主汇报，讲清前因后果、推进路线与结果依据；
   * - 结构化标注（progress.json）：面向 AI 接续与内核治理的实时状态、决策与证据/产物清单。
   */
  private buildReportingGuidance(
    run: RunRecord,
    readmes: readonly ReadmeRequirement[],
    options: {
      force: boolean;
      onlyWhenReadmeIncomplete?: boolean;
      workflow?: string;
      action?: "create" | "get" | "resume";
      matchedRules?: readonly MatchedL4Rule[];
    },
  ): ReportingGuidance | undefined {
    if (run.status !== "active") return undefined;
    const rootReadme = readmes.find(item => item.scope === "run");
    const readmeStatus: ReadmeStatus = rootReadme?.status ?? "missing";
    const currentProgress = this.progress.findByRunId(run.id);
    const progressVersion = currentProgress?.version ?? 1;
    const readmeIncomplete = readmeStatus !== "complete";
    const progressUntouched = progressVersion <= 1;
    // 开局判定：进展仍是初始版本且报告尚未完成，说明这一轮还停在「动手之前」。
    const kickoff = progressUntouched && readmeIncomplete && !rootReadme?.report?.outputDirectories.length;
    const scenario: ReportingScenario = kickoff ? "new-run" : "existing-run";
    const baseRecommendedIds = resolveRecommendedGuidanceIds({
      readmeStatus,
      runType: run.runType,
      categories: run.categories,
      ...(options.workflow === undefined ? {} : { workflow: options.workflow }),
      ...(options.action === undefined ? {} : { action: options.action }),
    });
    const recommendedGuidanceIds = mergeRecommendedGuidanceIds(baseRecommendedIds, options.matchedRules);
    const nextRead = buildGuidanceNextRead(recommendedGuidanceIds, options.matchedRules);
    if (!readmeIncomplete && (options.onlyWhenReadmeIncomplete || (!options.force && !progressUntouched))) return undefined;
    const narrativeFocus = "面向研究者的书面汇报，讲清前因后果、结果、依据与边界。";
    const reportPhases: ReportingPhase[] = kickoff ? [
      { phase: "开局（动手前）", when: "开始前", mustCover: ["前因后果与思路"] },
      { phase: "收口（全部做完后）", when: "验证后", mustCover: ["结果与依据、局限和成果入口"] },
    ] : [{ phase: "本轮收口（只写一次）", when: "验证后", mustCover: ["变化、证据与未决项"] }];
    const appendPolicy = ["结论变化直接改写原段落，新增证据追加。"];
    const reportContentContract = ["自主组织结构，用小标题和有效链接导航。"];
    const readmePath = path.posix.join(run.relativeDirectory.replaceAll("\\", "/"), "README.md");
    const taskReportResponsibilities = ["「文件」页主报告负责对人阅读引导，交代前因后果，不抄实时文件树。"];
    const structuredAnnotationResponsibilities = ["research_update_run_progress 维护接续事实，progress.json 是镜像。"];
    const hint = rootReadme?.report?.findings.length || rootReadme?.danglingAssets.length
      ? reportBreadcrumb(rootReadme)!.hint
      : kickoff ? "自由叙事，先写问题与思路，收口用实际结果替代计划并删除占位提示。"
        : "本轮只写一次，核对结论、证据与链接。";
    return {
      readmePath,
      readmeStatus,
      scenario,
      writeCount: reportPhases.length,
      narrativeFocus,
      recommendedGuidanceIds,
      ...(nextRead.length > 0 ? { nextRead } : {}),
      reportPhases,
      appendPolicy,
      reportContentContract,
      progressVersion,
      taskReportResponsibilities,
      structuredAnnotationResponsibilities,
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

  /** 复用依据来自交付意图。父子和标签只描述关联，不能证明任务重复。 */
  private reuseHints(
    topic: TopicRecord,
    current: RunRecord,
    publishing = false,
  ): { reuseCandidates: ReuseCandidate[]; backlog: RunBacklog } {
    const rows = this.runs.listByTopic(topic.id);
    if (publishing) rows.push(current);
    const backlog: RunBacklog = {
      active: rows.filter(run => run.status === "active").length,
      archived: rows.filter(run => run.status === "archived").length,
      total: rows.length,
    };
    // 复用默认来自活跃池：已归档的 Run 只有在用户显式指定时才拉起，因此不再作为候选。
    // 保留数字、大小写和技术符号，避免把不同实验变量误并为同一目标。
    const normalize = (goal: string) => goal.normalize("NFC").trim().replace(/\s+/gu, " ").replace(/[。！？]+$/u, "");
    const goal = normalize(current.goal);
    const reuseCandidates = rows
      .filter(run => run.id !== current.id && run.status !== "archived" && !run.directoryMissing
        && goal.length > 0 && normalize(run.goal) === goal
        && (!run.deliveryKey || !current.deliveryKey || run.deliveryKey === current.deliveryKey))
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
        reason: "目标一致，请核对是否同一交付",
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
    let sequenceNumber = this.runs.nextSequence(topic.id, runDate);
    let relativeDirectory = runRelativeDirectory(targetType, runDate, sequenceNumber, run.slug);
    let directoryPath = assertInside(topic.workspaceRoot, path.join(topic.workspaceRoot, relativeDirectory));
    while (await fs.stat(directoryPath).then(() => true, () => false)) {
      sequenceNumber += 1;
      relativeDirectory = runRelativeDirectory(targetType, runDate, sequenceNumber, run.slug);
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
    // 显式拉起仍按原协议更新已搬迁的路径。与只读解析共用目录边界和可读性检查。
    const resolve = progressResolver(topic, run, operations, previousDirectory);
    const rewrite = async (reference: RunProgressReference): Promise<RunProgressReference> => {
      const original = reference.path.replaceAll("\\", "/");
      if (!path.isAbsolute(original) && !original.startsWith("runs/")) return reference;
      const result = await resolve(original);
      if (result.kind !== "run" || !result.currentPath) return reference;
      return { ...reference, path: path.isAbsolute(original)
        ? result.currentPath : nextRelativeDirectory + "/" + result.relativePath };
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
    await repairAssetIndex(path.join(directoryPath, "README.md"), "report").catch(() => false);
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
