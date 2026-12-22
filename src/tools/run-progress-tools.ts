import { referenceResolutionSchema, temporaryReferencesSchema } from "../domain/run-progress.js";
import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { RunProgressService } from "../application/run-progress-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { reportBreadcrumbSchema, safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const referenceSchema = z.object({
  path: z.string().trim().min(1).max(2_048)
    .describe("持久引用可用 evidence/、artifacts/ 下的 Run 相对文件、literature:KEY、DOI 或 HTTP(S) URL。根 tmp/ 随归档清理。"),
  note: z.string().trim().min(1).max(1_000).optional(),
});

const stringListSchema = z.array(z.string().trim().min(1).max(2_000)).max(100);

export const progressSchema = z.object({
  id: z.string(),
  runId: z.string(),
  topicId: z.string(),
  summary: z.string(),
  completed: z.array(z.string()),
  inProgress: z.array(z.string()),
  nextSteps: z.array(z.string()),
  decisions: z.array(z.string()),
  evidence: z.array(referenceSchema),
  artifacts: z.array(referenceSchema),
  claims: z.array(z.object({
    id: z.string(),
    runId: z.string(),
    topicId: z.string(),
    callerId: z.string(),
    callerKind: z.string(),
    scope: z.string(),
    claimedAt: z.string(),
  })).optional(),
  version: z.number().int().positive(),
  createdBy: z.string(),
  createdByKind: z.string(),
  updatedBy: z.string(),
  updatedByKind: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const getInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
});

const updateInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive().optional()
    .describe("replace 模式必填；append 模式可省略，内核按最新版本追加"),
  mode: z.enum(["replace", "append"]).default("replace")
    .describe("replace 覆盖整份报告；append 只追加列表项，多 Agent 协作时不会互相覆盖"),
  claims: z.array(z.string().trim().min(1).max(500)).max(20).optional()
    .describe("声明本次在该 Run 上做哪一块；传空数组表示释放自己的全部 claims"),
  verification: z.object({
    command: z.string().trim().min(1).max(2_000),
    note: z.string().trim().min(1).max(1_000).optional(),
  }).optional().describe("声明当前工作区内容已用这条命令验证过；内核记录树哈希、命令与时间戳，不执行命令或推断结果"),
  summary: z.string().trim().min(1).max(4_000),
  completed: stringListSchema.default([]),
  inProgress: stringListSchema.default([]),
  nextSteps: stringListSchema.default([]),
  decisions: stringListSchema.default([]),
  evidence: z.array(referenceSchema).max(100).default([]),
  artifacts: z.array(referenceSchema).max(100).default([]),
});

export interface RunProgressToolDependencies {
  caller: CallerIdentity;
  service: RunProgressService;
  traceSink: TraceSink;
}

export function registerRunProgressTools(
  server: CoreRegistry,
  dependencies: RunProgressToolDependencies,
): void {
  const { caller, service, traceSink } = dependencies;

  server.registerTool(
    "research_get_run_progress",
    {
      title: "读取任务进展报告",
      description: "读取 Run 当前实时进展报告；已归档 Run 返回冻结的进展快照。按 references 同字段下标读取现址，仅 available 有可读本地文件。",
      inputSchema: getInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        progress: progressSchema,
        references: z.object({
          evidence: z.array(referenceResolutionSchema),
          artifacts: z.array(referenceResolutionSchema),
        }),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_get_run_progress", caller, input);
      try {
        await service.syncIfMissing(input.runId);
        const progress = service.get(caller, input.runId, trace);
        const { references } = await service.references(progress);
        const output = { progress, references };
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
    "research_update_run_progress",
    {
      title: "更新任务进展报告",
      description: "更新未归档 Run 进展。replace 使用进展版本，append 合并列表并更新摘要。回执分别报告进展、镜像与验证声明登记结果。",
      inputSchema: updateInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        temporaryReferences: temporaryReferencesSchema.optional(),
        reportingGuidance: reportBreadcrumbSchema.optional(),
        receipt: z.object({
          runId: z.string(),
          progress: z.object({
            status: z.literal("recorded"), runId: z.string(), progressId: z.string(),
            version: z.number().int().positive(), updatedAt: z.string(),
          }),
          mirror: z.union([z.object({ status: z.literal("recorded") }), z.object({ status: z.literal("failed"), reason: z.string() })]),
          verification: z.union([
            z.object({ status: z.literal("recorded"), id: z.string(), treeHash: z.string(), recordedAt: z.string() }),
            z.object({ status: z.enum(["skipped", "failed"]), reason: z.string() }),
          ]),
          progressId: z.string(),
          version: z.number().int().positive(),
          updatedAt: z.string(),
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
      const trace = new TraceRecorder(traceSink, "research_update_run_progress", caller, input);
      try {
        const progress = await service.update(caller, {
          runId: input.runId,
          ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
          mode: input.mode,
          ...(input.claims === undefined ? {} : { claims: input.claims }),
          ...(input.verification === undefined ? {} : { verification: input.verification }),
          summary: input.summary,
          completed: input.completed,
          inProgress: input.inProgress,
          nextSteps: input.nextSteps,
          decisions: input.decisions,
          evidence: input.evidence,
          artifacts: input.artifacts,
        }, trace);
        const identity = { runId: progress.runId, progressId: progress.id, version: progress.version, updatedAt: progress.updatedAt };
        const output = {
          ...(progress.temporaryReferences ? { temporaryReferences: progress.temporaryReferences } : {}),
          ...(progress.reportingGuidance ? { reportingGuidance: progress.reportingGuidance } : {}),
          receipt: {
            ...identity, // 保留旧调用方依赖的版本与标识
            progress: { status: "recorded", ...identity },
            mirror: progress.mirror,
            verification: progress.verification,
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
}
