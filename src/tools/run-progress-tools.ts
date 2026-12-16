import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { RunProgressService } from "../application/run-progress-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const referenceSchema = z.object({
  path: z.string().trim().min(1).max(2_048),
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
  }).optional().describe("声明当前工作区内容已用这条命令验证过；内核记录树哈希、命令与时间戳，归档时据此判断能否免验证"),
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
      description: "读取 Run 当前实时进展报告；已归档 Run 返回冻结的进展快照。",
      inputSchema: getInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        progress: progressSchema,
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
        const output = { progress };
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
      description: "以乐观锁更新 Run 的当前进展摘要、已完成项、进行中工作、下一步、关键决策、证据和产物；仅未归档（active）Run 可写。mode=append 时改为追加式写入（不覆盖其它 Agent 的列表项，可省略 expectedVersion），claims 声明自己在这个 Run 里做哪一块。进展只有描述性事实：没有进展状态、没有阻塞标记，不存在需要你事后取消的标记；需要用户回答的问题直接在对话里问，不落在 Run 上，卡点写在 summary 或 nextSteps 里即可。传入 verification 可登记「当前工作区内容已用某条命令验证过」的证据。只返回精简回执（runId、版本、更新时间）；完整进展用 research_get_run_progress 读取。",
      inputSchema: updateInputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        receipt: z.object({
          runId: z.string(),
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
        const output = {
          receipt: {
            runId: progress.runId,
            progressId: progress.id,
            version: progress.version,
            updatedAt: progress.updatedAt,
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
