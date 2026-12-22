import { acceptanceAdditionSchema } from "../domain/run.js";
import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { RunService } from "../application/run-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import {
  archiveCategorySchema,
  patchStatusSchema,
  runDispositionSchema,
  runQueueSchema,
  runStatusSchema,
  runTypeSchema,
  visibleRun,
} from "../domain/run.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { guidanceNextReadSchema, reportFactsSchema, safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const runSchema = z.object({
  id: z.string(),
  topicId: z.string(),
  runType: runTypeSchema,
  status: runStatusSchema,
  title: z.string(),
  goal: z.string(),
  slug: z.string(),
  categories: z.array(z.string()),
  tags: z.array(z.string()),
  directoryPath: z.string(),
  relativeDirectory: z.string(),
  version: z.number().int().positive(),
  owner: z.object({ id: z.string(), kind: z.enum(["external-agent", "dsh-session", "user-ui"]) }),
  baseCommit: z.string().optional(),
  candidatePath: z.string().optional(),
  candidateStatus: z.enum(["none", "direct", "prepared"]),
  archiveCategory: archiveCategorySchema.optional(),
  deliveryKey: z.string().optional(),
  parentRunId: z.string().optional(),
  disposition: runDispositionSchema,
  acceptance: z.array(z.string()),
  nonGoals: z.array(z.string()),
  lastActivityAt: z.string(),
  keepOpen: z.boolean().describe("常驻时跳过自动挂起和自动归档，仍可手动归档"),
  nextCheckAt: z.string().optional(),
  assigneeId: z.string().optional(),
  reopenedAt: z.string().optional(),
  legacy: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().optional(),
  suspendedAt: z.string().optional(),
  favorite: z.boolean().describe("用户收藏标记：独立于状态、队列与计时，只影响查看"),
});

const patchSchema = z.object({
  id: z.string(),
  runId: z.string(),
  title: z.string(),
  slug: z.string(),
  source: z.enum(["candidate", "official-dirty"]),
  baseCommit: z.string(),
  patchPath: z.string(),
  manifestPath: z.string(),
  sha256: z.string(),
  status: patchStatusSchema,
  affectedPaths: z.array(z.string()),
  validation: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
  appliedAt: z.string().optional(),
  reversedAt: z.string().optional(),
});

const workspaceSchema = z.object({
  baselineId: z.string().optional(),
  head: z.string().optional(),
  runId: z.string(),
  runVersion: z.number().int().positive(),
  mode: z.enum(["direct", "isolated"]),
  workspacePath: z.string(),
  baseCommit: z.string().optional(),
  candidateStatus: z.enum(["none", "direct", "prepared"]),
  reused: z.boolean(),
  linkedPaths: z.array(z.string()).optional()
    .describe("isolated 模式下本次以联接接入的依赖目录名称"),
});

const readmeSchema = z.object({
  path: z.string(),
  scope: z.enum(["workspace", "project-config", "run-type", "run", "run-directory"]),
  requiredForApply: z.boolean(),
  requiredSections: z.array(z.string()),
  assets: z.array(z.object({
    name: z.string(),
    type: z.enum(["file", "directory"]),
    linkPaths: z.array(z.string()),
  })),
  report: reportFactsSchema.optional(),
  readFailure: z.object({ path: z.string(), reason: z.string() }).optional(),
  missingAssets: z.array(z.string()),
  danglingAssets: z.array(z.string()),
  status: z.enum(["complete", "pending", "missing", "incomplete"]),
});

const customL4HintSchema = z.object({
  id: z.string(),
  title: z.string(),
  hint: z.string(),
});

const workflowGuidanceSchema = z.object({
  hint: z.string(),
  splitReminder: z.string().optional(),
  researchReminder: z.string().optional(),
  acceptanceReminder: z.string().optional(),
  recommendedGuidanceIds: z.array(z.string()),
  customHints: z.array(customL4HintSchema).optional(),
  runTypeChoice: z.object({ hint: z.string(), daily: z.string() }),
  patchFirst: z.object({ hint: z.string(), exceptions: z.array(z.string()) }),
  lightPatch: z.object({
    hint: z.string(),
    createPatch: z.object({
      tool: z.literal("research_create_patch"),
      arguments: z.record(z.string(), z.unknown()),
    }),
  }),
  dailyReport: z.string(),
});

const reportingGuidanceSchema = z.object({
  readmePath: z.string(),
  readmeStatus: z.enum(["complete", "pending", "missing", "incomplete"]),
  progressVersion: z.number().int().positive(),
  scenario: z.enum(["new-run", "existing-run"]),
  writeCount: z.number().int().positive(),
  narrativeFocus: z.string(),
  recommendedGuidanceIds: z.array(z.string()),
  nextRead: z.array(guidanceNextReadSchema).optional(),
  reportPhases: z.array(z.object({
    phase: z.string(),
    when: z.string(),
    mustCover: z.array(z.string()),
  })),
  appendPolicy: z.array(z.string()),
  reportContentContract: z.array(z.string()),
  taskReportResponsibilities: z.array(z.string()),
  structuredAnnotationResponsibilities: z.array(z.string()),
  hint: z.string(),
  updateProgressTemplate: z.object({
    tool: z.literal("research_update_run_progress"),
    arguments: z.object({
      runId: z.string(),
      expectedVersion: z.number().int().positive(),
      summary: z.string(),
    }),
  }).optional(),
});

const createInputSchema = z.object({
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i),
  runType: runTypeSchema,
  title: z.string().trim().min(1).max(160),
  goal: z.string().trim().min(1).max(4_000),
  slug: z.string().trim().min(1).max(160).optional().describe("目录片段，日期序号由内核分配"),
  previewOnly: z.boolean().optional().describe("只预览复用或目录名，不登记、不预占序号"),
  workflow: z.string().trim().min(1).max(80).optional()
    .describe("可选任务流程类型（如 experiment-study / architecture-plan / code-change / research-resume / daily-maintenance 或自定义 slug）；传入后自动记入 categories 并匹配对应 Playbook 推荐"),
  categories: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  tags: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  workspaceMode: z.enum(["auto", "none", "direct", "isolated"]).default("auto")
    .describe("auto 解析为 direct：Run 默认直接在正式工作区工作；独享 worktree 的唯一目的是生成 patch，需要时显式调用 research_prepare_run_workspace"),
  idempotencyKey: z.string().min(8).max(200).describe("同课题同一次请求跨调用方沿用，参数变化请换键"),
  deliveryKey: z.string().trim().min(3).max(200).optional(),
  parentRunId: z.string().regex(/^run_[0-9a-f-]{36}$/i).optional(),
  acceptance: z.array(z.string().trim().min(1).max(1_000)).max(20).default([]).describe("推荐的验收标准；不阻塞创建"),
  nonGoals: z.array(z.string().trim().min(1).max(1_000)).max(20).default([]),
  forceReason: z.string().trim().min(3).max(1_000).optional(),
});

const getInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  checkDrift: z.boolean().default(false).describe("仅在需要核对基线和已应用补丁后像时开启，普通读取不运行漂移检查"),
});

const resumeInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  note: z.string().trim().min(1).max(2_000).optional().describe("追加到进展决策的一笔记录；不覆盖既有进展"),
  claim: z.boolean().default(true).describe("默认认领负责人；已有负责人时不覆盖"),
});

const listInputSchema = z.object({
  view: z.enum(["full", "navigation", "counts"]).default("full")
    .describe("full 返回当前页的治理摘要，navigation 仅返回导航字段，counts 仅返回计数。均不检查漂移"),
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i).optional(),
  runType: runTypeSchema.optional(),
  status: runStatusSchema.optional(),
  queue: runQueueSchema.optional(),
  search: z.string().trim().max(200).optional(),
  includeArchived: z.boolean().default(true),
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(100).default(20),
  favorite: z.boolean().optional()
    .describe("只看收藏（true）或只看未收藏（false）；省略时不过滤。收藏不影响队列归属"),
});

const updateInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive(),
  patch: z.object({
    appendAcceptance: acceptanceAdditionSchema.optional().describe("活跃 Run 追加一条验收条件与来源，时间和调用方由内核登记"),
    title: z.string().trim().min(1).max(160).optional(),
    goal: z.string().trim().min(1).max(4_000).optional(),
    categories: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    tags: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    runType: runTypeSchema.optional(),
    status: z.literal("active").optional(),
    disposition: runDispositionSchema.optional(),
    keepOpen: z.boolean().optional().describe("开启或取消常驻，仅影响本 Run 的自动挂起和自动归档"),
    nextCheckAt: z.string().nullable().optional(),
    assigneeId: z.string().trim().min(1).max(200).nullable().optional(),
  }).refine(value => Object.values(value).some(item => item !== undefined), {
    message: "patch must contain at least one supported field",
  }),
});

const setFavoriteInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  favorite: z.boolean().describe("true 收藏，false 取消收藏"),
});

const deleteInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive(),
  confirmRunId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  reason: z.string().trim().min(3).max(500),
});

export interface RunToolDependencies {
  caller: CallerIdentity;
  service: RunService;
  traceSink: TraceSink;
  /** 可选：记录调用方当前活跃课题 ID，供 AI 学习轨迹按课题自动归因。 */
  onCallerTopic?: (callerId: string, topicId: string) => void;
}

export function registerRunTools(
  server: CoreRegistry,
  dependencies: RunToolDependencies,
): void {
  const { caller, service, traceSink, onCallerTopic } = dependencies;
  const recordCallerTopic = (topicId: string | undefined) => {
    if (onCallerTopic === undefined || topicId === undefined || topicId.trim().length === 0) return;
    try {
      onCallerTopic(caller.id, topicId);
    } catch {
      // 课题归属记录异常不阻塞 Run 工具主路径。
    }
  };

  server.registerTool(
    "research_create_run",
    {
      title: "创建科研 Run",
      description: "创建 explore、change 或 daily Run。previewOnly 可预览目录。创建未确认时保留原请求键，按提示核对。相同交付键和目标复用活跃 Run，无键 daily 按日期和桶复用。",
      inputSchema: createInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        preview: z.object({ relativeDirectory: z.string(), slug: z.string(), runId: z.string().optional(), reason: z.string().optional() }).optional(),
        run: runSchema.optional(),
        reused: z.boolean(),
        workspace: workspaceSchema.optional(),
        readmes: z.array(readmeSchema).optional(),
        warnings: z.array(z.string()),
        reuseCandidates: z.array(z.object({
          runId: z.string(),
          title: z.string(),
          goal: z.string(),
          runType: runTypeSchema,
          status: runStatusSchema,
          disposition: runDispositionSchema,
          relativeDirectory: z.string(),
          lastActivityAt: z.string(),
          reason: z.string(),
          resume: z.object({
            tool: z.literal("research_resume_run"),
            arguments: z.object({ runId: z.string(), note: z.string() }),
          }),
        })).optional(),
        backlog: z.object({
          active: z.number().int().nonnegative(),
          archived: z.number().int().nonnegative(),
          total: z.number().int().nonnegative(),
        }).optional(),
        workflowGuidance: workflowGuidanceSchema.optional(),
        reportingGuidance: reportingGuidanceSchema.optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_create_run", caller, input);
      try {
        trace.step("input_validated");
        const { previewOnly } = input;
        const command = {
          topicId: input.topicId,
          runType: input.runType,
          title: input.title,
          goal: input.goal,
          ...(input.slug === undefined ? {} : { slug: input.slug }),
          ...(input.workflow === undefined ? {} : { workflow: input.workflow }),
          categories: input.categories,
          tags: input.tags,
          workspaceMode: input.workspaceMode,
          idempotencyKey: input.idempotencyKey,
          ...(input.deliveryKey === undefined ? {} : { deliveryKey: input.deliveryKey }),
          ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
          acceptance: input.acceptance,
          nonGoals: input.nonGoals,
          ...(input.forceReason === undefined ? {} : { forceReason: input.forceReason }),
        };
        if (previewOnly) {
          const output = service.previewCreation(caller, command);
          await safelyWriteTrace(() => trace.success(output));
          return toolResult(output, trace.traceId);
        }
        const result = await service.create(caller, command, trace);
        recordCallerTopic(result.run.topicId);
        const output = {
          run: visibleRun(result.run),
          reused: result.reused,
          readmes: result.readmes,
          warnings: result.warnings,
          reuseCandidates: result.reuseCandidates,
          backlog: result.backlog,
          ...(result.workspace === undefined ? {} : { workspace: result.workspace }),
          ...(result.workflowGuidance === undefined ? {} : { workflowGuidance: result.workflowGuidance }),
          ...(result.reportingGuidance === undefined ? {} : { reportingGuidance: result.reportingGuidance }),
        };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_get_run",
    {
      title: "读取科研 Run",
      description: "读取 Run 元数据、patch 摘要、版本和允许动作。",
      inputSchema: getInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        run: runSchema,
        patches: z.array(patchSchema),
        allowedActions: z.array(z.string()),
        readmes: z.array(readmeSchema),
        summary: z.object({}).passthrough(),
        reportingGuidance: reportingGuidanceSchema.optional(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_get_run", caller, input);
      try {
        const detail = await service.get(caller, input.runId, trace, input.checkDrift);
        recordCallerTopic(detail.run.topicId);
        const output = service.visibleDetail(detail);
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_resume_run",
    {
      title: "拉起已有科研 Run",
      description: "一次调用拉起旧 Run，不需要版本号：已归档的 Run 由内核移回工作目录并重建索引，已挂起的 Run 立即解除挂起；note 追加到进展决策，默认认领负责人但不覆盖已有负责人。拉起后不自带独享 worktree，返回体附带 workflowGuidance（Run 类型判断、patch 优先与小改动免 worktree 的 official-dirty 模板）。复用默认来自活跃池：已归档的 Run 只有在用户显式指定时才拉起（这是引导约定，不是内核限制）。",
      inputSchema: resumeInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        run: runSchema,
        progress: z.object({}).passthrough(),
        reopened: z.boolean(),
        restoredFromArchive: z.boolean(),
        claimed: z.boolean(),
        resumedFromSuspend: z.boolean(),
        note: z.string().optional(),
        allowedActions: z.array(z.string()),
        summary: z.object({}).passthrough(),
        warnings: z.array(z.string()).optional(),
        workflowGuidance: workflowGuidanceSchema.optional(),
        reportingGuidance: reportingGuidanceSchema.optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_resume_run", caller, input);
      try {
        const result = await service.resume(caller, {
          runId: input.runId,
          ...(input.note === undefined ? {} : { note: input.note }),
          claim: input.claim,
        }, trace);
        recordCallerTopic(result.run.topicId);
        const output = {
          run: visibleRun(result.run),
          progress: result.progress,
          reopened: result.reopened,
          restoredFromArchive: result.restoredFromArchive,
          claimed: result.claimed,
          resumedFromSuspend: result.resumedFromSuspend,
          ...(result.note === undefined ? {} : { note: result.note }),
          allowedActions: result.allowedActions,
          summary: result.summary,
          ...(result.warnings === undefined ? {} : { warnings: result.warnings }),
          ...(result.workflowGuidance === undefined ? {} : { workflowGuidance: result.workflowGuidance }),
          ...(result.reportingGuidance === undefined ? {} : { reportingGuidance: result.reportingGuidance }),
        };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_list_runs",
    {
      title: "列出科研 Run",
      description: "按课题、类型、状态、治理队列和搜索词分页列出 Run，返回各队列计数。存在未应用 patch（已创建、已校验或已回退）时进入 unlanded，否则进入 active。读取时对超期未落地任务标记挂起（suspended，缺省 72 小时），对超期活跃任务自动归档（archived，缺省 24 小时）。工作区可覆盖阈值。常驻任务（keepOpen=true）跳过两种自动操作，仍可手动归档。",
      inputSchema: listInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        items: z.array(z.object({}).passthrough()),
        nextCursor: z.string().optional(),
        total: z.number().int().nonnegative(),
        queueCounts: z.record(z.string(), z.number().int().nonnegative()),
      }),
      annotations: {
        // 读取会顺带写入挂起标记，因此不再声明为纯只读。
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_list_runs", caller, input);
      try {
        const result = await service.list(caller, {
          view: input.view,
          ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
          ...(input.runType === undefined ? {} : { runType: input.runType }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          limit: input.limit,
          ...(input.queue === undefined ? {} : { queue: input.queue }),
          ...(input.search === undefined ? {} : { search: input.search }),
          ...(input.favorite === undefined ? {} : { favorite: input.favorite }),
          includeArchived: input.includeArchived,
        }, trace);
        recordCallerTopic(input.topicId);
        const output = {
          items: result.items,
          ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
          total: result.total,
          queueCounts: result.queueCounts,
        };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_update_run",
    {
      title: "更新科研 Run",
      description: "以乐观锁更新 Run 元数据、类型、处置或从归档拉回 active。用 patch.keepOpen 切换常驻，用 patch.appendAcceptance 补记验收条件与来源。只返回精简回执，完整 Run 内容用 research_get_run 读取。",
      inputSchema: updateInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        receipt: z.object({
          runId: z.string(),
          version: z.number().int().positive(),
          status: runStatusSchema,
          disposition: runDispositionSchema,
          keepOpen: z.boolean(),
          updatedAt: z.string(),
          lastActivityAt: z.string(),
          warnings: z.array(z.string()).optional(),
          readmePending: z.array(z.string()).optional(),
        }),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_update_run", caller, input);
      try {
        const updated = await service.update(caller, {
          runId: input.runId,
          expectedVersion: input.expectedVersion,
          ...(input.patch.appendAcceptance ? { appendAcceptance: input.patch.appendAcceptance } : {}),
          ...(input.patch.title === undefined ? {} : { title: input.patch.title }),
          ...(input.patch.goal === undefined ? {} : { goal: input.patch.goal }),
          ...(input.patch.categories === undefined ? {} : { categories: input.patch.categories }),
          ...(input.patch.tags === undefined ? {} : { tags: input.patch.tags }),
          ...(input.patch.runType === undefined ? {} : { runType: input.patch.runType }),
          ...(input.patch.status === undefined ? {} : { status: input.patch.status }),
          ...(input.patch.disposition === undefined ? {} : { disposition: input.patch.disposition }),
          ...(input.patch.keepOpen === undefined ? {} : { keepOpen: input.patch.keepOpen }),
          ...(input.patch.nextCheckAt === undefined ? {} : { nextCheckAt: input.patch.nextCheckAt }),
          ...(input.patch.assigneeId === undefined ? {} : { assigneeId: input.patch.assigneeId }),
        }, trace);
        const output = {
          receipt: {
            runId: updated.id,
            version: updated.version,
            status: updated.status,
            disposition: updated.disposition,
            keepOpen: updated.keepOpen,
            updatedAt: updated.updatedAt,
            lastActivityAt: updated.lastActivityAt,
            ...(updated.warnings === undefined || updated.warnings.length === 0 ? {} : { warnings: updated.warnings }),
            ...(updated.readmePending === undefined || updated.readmePending.length === 0
              ? {}
              : { readmePending: updated.readmePending.map(requirement => requirement.path) }),
          },
        };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_delete_run",
    {
      title: "删除科研 Run",
      description: "删除 Run 及其 patch 的内核登记；Run 目录、文档、证据和工作区文件保持不变。",
      inputSchema: deleteInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        runId: z.string(),
        title: z.string(),
        directoryPath: z.string(),
        deletedAt: z.string(),
        tombstoneId: z.string(),
        workspaceFilesPreserved: z.literal(true),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_delete_run", caller, input);
      try {
        const deleted = await service.delete(caller, {
          runId: input.runId,
          expectedVersion: input.expectedVersion,
          confirmRunId: input.confirmRunId,
          reason: input.reason,
        }, trace);
        const output = {
          ...deleted,
          workspaceFilesPreserved: true as const,
        };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_set_run_favorite",
    {
      title: "收藏或取消收藏科研 Run",
      description: "给 Run 打上或取消收藏标记。收藏只是一个独立的查看标记：不改变状态、队列、挂起标记、最后活动时间与版本号，也不写入工作区文件；被收藏的 Run 仍然照常出现在它原本的队列里，只是方便集中查看。收藏只保存在本机内核数据库。",
      inputSchema: setFavoriteInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        runId: z.string(),
        favorite: z.boolean(),
        version: z.number().int().positive(),
        changedAt: z.string(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_set_run_favorite", caller, input);
      try {
        const result = await service.setFavorite(caller, {
          runId: input.runId,
          favorite: input.favorite,
        }, trace);
        const output = {
          runId: result.runId,
          favorite: result.favorite,
          version: result.version,
          changedAt: result.changedAt,
        };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );
}
