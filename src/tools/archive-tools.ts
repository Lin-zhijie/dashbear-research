import { temporaryReferencesSchema } from "../domain/run-progress.js";
import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { ArchiveService } from "../application/archive-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import { acceptanceHistorySchema, archiveCategorySchema } from "../domain/run.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { reportBreadcrumbSchema, safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const inputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive().optional().describe("可选；省略时内核使用当前版本"),
  category: archiveCategorySchema,
  summary: z.string().trim().max(4_000).default(""),
  dryRun: z.boolean().default(false),
});

const linkChangeSchema = z.object({
  source: z.string(),
  sourceAfter: z.string(),
  line: z.number().int().positive(),
  originalTarget: z.string(),
  suggestedTarget: z.string(),
});

export const archiveOutputSchema = z.object({
  traceId: z.string(),
  runId: z.string(),
  category: archiveCategorySchema,
  archivePath: z.string().nullable(),
  dryRun: z.boolean(),
  inventory: z.array(z.object({
    path: z.string(),
    size: z.number().int().nonnegative(),
    sha256: z.string(),
  })),
  tmpCleaned: z.boolean(),
  deletedEphemeral: z.array(z.object({
    path: z.string(),
    type: z.enum(["file", "directory", "symlink"]),
    size: z.number().int().nonnegative().optional(),
    target: z.string().optional().describe("被摘除的链接指向的目标；只删链接本身"),
  })),
  operationId: z.string().optional(),
  checklist: z.unknown().optional(),
  acceptanceHistory: acceptanceHistorySchema,
  warnings: z.array(z.string()).optional(),
  reportingGuidance: reportBreadcrumbSchema.optional(),
  temporaryReferences: temporaryReferencesSchema.optional(),
  linkImpact: z.object({
    incoming: z.array(linkChangeSchema),
    outgoing: z.array(linkChangeSchema),
    unchecked: z.array(z.string()).optional(),
  }).optional(),
  readmePending: z.array(z.unknown()).optional(),
  alreadyArchived: z.boolean().optional(),
  ignoredExpectedVersion: z.object({
    expectedVersion: z.number().int(),
    currentVersion: z.number().int(),
  }).optional(),
  renamedFrom: z.string().optional(),
  unlandedPatches: z.array(z.object({
    id: z.string(),
    title: z.string(),
    status: z.string(),
  })).optional().describe("归档时仍未落地的 patch；如实记录，不阻塞归档"),
  driftedPatches: z.array(z.string()).optional()
    .describe("已落地但后像已被后续修改覆盖的 patch；只作为体检事实，代价是不能再回退"),
});

export interface ArchiveToolDependencies {
  caller: CallerIdentity;
  service: ArchiveService;
  traceSink: TraceSink;
}

export function registerArchiveTools(
  server: CoreRegistry,
  dependencies: ArchiveToolDependencies,
): void {
  const { caller, service, traceSink } = dependencies;

  server.registerTool(
    "research_archive_run",
    {
      title: "归档科研 Run",
      description: "归档 Run：纯迁移——移动目录、生成清单、清理临时内容。归档不做交付、不产生提交，也不因内容不成立而拒绝：未落地的 patch 与后像漂移事实如实写入 manifest、返回体与 warnings。归档不设前置门禁：Run README 或一级资产不完整、expectedVersion 不匹配、归档目标已存在（顺延编号）、Run 已归档、进展报告缺失或并发变化都不会拒绝归档。expectedVersion 可省略。若仍留着候选 worktree，内核先保存完整保全快照再释放，不留下无人清理的工作区。任何调用方都可以执行。归档可逆：用 research_resume_run 拉起即可移回工作目录。",
      inputSchema,
      outputSchema: archiveOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_archive_run", caller, input);
      try {
        const output = await service.archive(caller, {
          runId: input.runId,
          ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
          category: input.category,
          summary: input.summary,
          dryRun: input.dryRun,
        }, trace);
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
