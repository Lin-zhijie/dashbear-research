import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { PatchService } from "../application/patch-service.js";
import type { RunGovernanceService } from "../application/run-governance-service.js";
import { toCustomL4Hints, type L4RuleMatcher } from "../application/workflow-guidance.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import { patchStatusSchema } from "../domain/run.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError, ResearchError } from "../errors/research-error.js";
import { buildApplyGuidance } from "./patch-guidance.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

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

const validationSchema = z.object({
  contentContract: z.unknown().optional(),
  targetApplicable: z.boolean().optional(),
  targetConflicts: z.array(z.string()).optional(),
  targetUnmergeable: z.array(z.unknown()).optional(),
  valid: z.boolean(),
  checkedAt: z.string(),
  hashMatches: z.boolean(),
  applyCheck: z.boolean(),
});

const patchApplyGuidanceSchema = z.object({
  state: z.enum(["applied", "failed"]),
  hint: z.string(),
  facts: z.array(z.string()),
  recoverySteps: z.array(z.string()),
  customHints: z.array(z.object({
    id: z.string(),
    title: z.string(),
    hint: z.string(),
  })).optional(),
});

const runPatchInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  patchId: z.string().regex(/^pat_[0-9a-f-]{36}$/i),
});

const createInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive(),
  title: z.string().trim().min(1).max(160),
  slug: z.string().trim().min(1).max(80).optional(),
  source: z.enum(["candidate", "official-dirty"]),
  baseCommit: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
  includePaths: z.array(z.string().min(1)).max(200).default([]),
  excludePaths: z.array(z.string().min(1)).max(200).default([]),
  validateAfterCreate: z.boolean().default(true),
  releaseWorkspaceAfterCreate: z.boolean().default(true)
    .describe("source=candidate 时生成 patch 后立即释放候选 worktree；worktree 的唯一目的就是生成 patch"),
});

export interface PatchToolDependencies {
  caller: CallerIdentity;
  service: PatchService;
  traceSink: TraceSink;
  /** 用于 patch 生成后的即用即删；缺省时只生成 patch，不释放工作区。 */
  governance?: RunGovernanceService;
  /** 可选：解析 Run 元数据（runType/categories），供 apply_patch 匹配用户自定义 L4 规则。 */
  resolveRunContext?: (runId: string) => { runType?: string; categories?: readonly string[] } | undefined;
  /** 可选：第四层自定义规则匹配器（apply_patch 成功时注入 customHints）。 */
  l4RuleMatcher?: L4RuleMatcher;
}

export function registerPatchTools(
  server: CoreRegistry,
  dependencies: PatchToolDependencies,
): void {
  const { caller, service, traceSink, governance, resolveRunContext, l4RuleMatcher } = dependencies;

  server.registerTool(
    "research_create_patch",
    {
      title: "创建候选 Patch",
      description: "从候选 worktree 或正式脏工作区提取最终净变化，生成包含新文件和删除的可应用 patch。一个 Run 可以有多个 patch：鼓励按语义拆分，用命名区分「语义不同」与「同一语义的不同轮次」。source=candidate 时默认在生成后立即释放候选 worktree（先保存完整保全快照），需要下一次 patch 时重新准备干净工作区。",
      inputSchema: createInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        patch: patchSchema,
        validation: validationSchema.optional(),
        workspaceReleased: z.boolean().optional(),
        warnings: z.array(z.string()).optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_create_patch", caller, input);
      try {
        const result = await service.create(caller, {
          runId: input.runId,
          expectedVersion: input.expectedVersion,
          title: input.title,
          ...(input.slug === undefined ? {} : { slug: input.slug }),
          source: input.source,
          ...(input.baseCommit === undefined ? {} : { baseCommit: input.baseCommit }),
          includePaths: input.includePaths,
          excludePaths: input.excludePaths,
          validateAfterCreate: input.validateAfterCreate,
        }, trace);
        const warnings: string[] = [];
        let workspaceReleased = false;
        if (input.source === "candidate" && input.releaseWorkspaceAfterCreate && governance !== undefined) {
          try {
            const released = await governance.releaseWorkspaceNow(
              caller,
              input.runId,
              "patch 生成后按即用即删约定释放候选 worktree。",
              trace,
            );
            workspaceReleased = released !== undefined;
          } catch (releaseError) {
            // patch 已经生成成功：释放失败只如实记录，不回退 patch。
            warnings.push(`候选 worktree 释放失败：${releaseError instanceof Error ? releaseError.message : String(releaseError)}`);
          }
        }
        const output = {
          patch: service.view(result.patch),
          ...(result.validation === undefined ? {} : { validation: result.validation }),
          ...(input.source === "candidate" ? { workspaceReleased } : {}),
          ...(warnings.length === 0 ? {} : { warnings }),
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
    "research_validate_patch",
    {
      title: "验证 Patch",
      description: "验证 patch 哈希、路径保护规则、基线内容和可应用性。",
      inputSchema: runPatchInputSchema,
      outputSchema: z.object({ traceId: z.string(), patch: patchSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_validate_patch", caller, input);
      try {
        const patch = await service.validate(caller, input, trace);
        const output = { patch: service.view(patch) };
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
    "research_apply_patch",
    {
      title: "应用 Patch",
      description: "将已验证 patch 应用到正式工作区；不自动 commit 或 merge。返回体附带第四层 applyGuidance：成功说明已应用≠已提交与回退顺序，失败说明可能是他人并发改动与调整重来的步骤。",
      inputSchema: runPatchInputSchema,
      outputSchema: z.object({ traceId: z.string(), patch: patchSchema, applyGuidance: patchApplyGuidanceSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_apply_patch", caller, input);
      try {
        const patch = await service.apply(caller, input, trace);
        let customHints;
        if (l4RuleMatcher !== undefined) {
          try {
            const runContext = resolveRunContext?.(input.runId);
            customHints = toCustomL4Hints(l4RuleMatcher({
              trigger: "apply_patch",
              ...(runContext?.runType === undefined ? {} : { runType: runContext.runType }),
              ...(runContext?.categories === undefined ? {} : { categories: runContext.categories }),
            }));
          } catch {
            // 自定义 L4 规则匹配失败不阻塞 patch 应用回执。
          }
        }
        const output = { patch: service.view(patch), applyGuidance: buildApplyGuidance("applied", customHints) };
        await safelyWriteTrace(() => trace.success(output));
        return toolResult(output, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        // 应用失败最常见的原因是他人并发改动或基线过期，不是本 Run 的改动错了：
        // 把排查与重来口径随错误详情一起返回，避免 Agent 对着同一条 patch 盲目重复应用。
        const failure = normalized.code === "PATCH_APPLY_FAILED"
          ? new ResearchError(normalized.code, normalized.message, {
            ...(normalized.details ?? {}),
            applyGuidance: buildApplyGuidance("failed"),
          })
          : normalized;
        await safelyWriteTrace(() => trace.failure(failure));
        return toolError(failure, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_reverse_patch",
    {
      title: "反向应用 Patch",
      description: "将已应用 patch 从正式工作区反向撤销；不自动 commit 或 merge。回退必须按相反顺序：仍有更晚落地且路径重叠的 patch 时，先回退它们。已回退的 patch 计入未落地。",
      inputSchema: runPatchInputSchema,
      outputSchema: z.object({ traceId: z.string(), patch: patchSchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_reverse_patch", caller, input);
      try {
        const patch = await service.reverse(caller, input, trace);
        const output = { patch: service.view(patch) };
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
    "research_reconcile_patch",
    {
      title: "核对外部落地的 Patch",
      description: "凭已授权外部应用的证据及完整后像核对 patch，保留外部来源；不伪装内核执行。",
      inputSchema: z.object({
        runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
        patchId: z.string().regex(/^pat_[0-9a-f-]{36}$/i),
        evidencePath: z.string().min(1),
        reason: z.string().min(3),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_reconcile_patch", caller, input);
      try {
        const output = { patch: service.view(await service.reconcile(caller, input, trace)) };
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
