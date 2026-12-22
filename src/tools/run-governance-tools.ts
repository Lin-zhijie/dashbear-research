import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { RunGovernanceService } from "../application/run-governance-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const reconcileInputSchema = z.object({
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i),
  dryRun: z.boolean().default(true),
  repairIndexes: z.boolean().default(false),
  quarantineUnregistered: z.boolean().default(false),
  syncFromDisk: z.boolean().default(false)
    .describe("dryRun=false 时强制从工作区磁盘重新同步所有带合法 run.json 的 Run 到本机数据库（不改写工作区文件）"),
  includeTombstoned: z.boolean().default(false)
    .describe("与 syncFromDisk 配合使用：是否重新导入本机曾主动删除登记（存在 tombstone）的 Run"),
  reason: z.string().trim().max(2_000).default(""),
});

const releaseInputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().max(2_000).default(""),
});

export interface RunGovernanceToolDependencies {
  caller: CallerIdentity;
  service: RunGovernanceService;
  traceSink: TraceSink;
}

export function registerRunGovernanceTools(
  server: CoreRegistry,
  dependencies: RunGovernanceToolDependencies,
): void {
  const { caller, service, traceSink } = dependencies;

  server.registerTool(
    "research_reconcile_runs",
    {
      title: "对账科研 Run",
      description: "核对 Run 登记、磁盘目录、Git worktree、README 索引；区分带合法 run.json 的可同步 Run（importable，不会被隔离）与无合法 run.json 的未登记普通目录（unregistered）。默认只读核查未确认创建、目录缺失、不可访问、原始声明冲突和失效索引，返回处理预览。仅显式应用时按选项修复或同步。",
      inputSchema: reconcileInputSchema,
      outputSchema: z.object({ traceId: z.string() }).passthrough(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_reconcile_runs", caller, input);
      try {
        const output = await service.reconcile(caller, input, trace);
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
    "research_release_run_workspace",
    {
      title: "释放 Run 候选工作区",
      description: "先把候选 worktree 的完整净变化保存为保全快照，再移除 Git worktree 并释放 Run 登记；不会把快照伪装成已应用 patch。",
      inputSchema: releaseInputSchema,
      outputSchema: z.object({ traceId: z.string() }).passthrough(),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_release_run_workspace", caller, input);
      try {
        const output = await service.releaseWorkspace(caller, input, trace);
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
