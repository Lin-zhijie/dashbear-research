import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { WorkspaceService } from "../application/workspace-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const inputSchema = z.object({
  runId: z.string().regex(/^run_[0-9a-f-]{36}$/i),
  expectedVersion: z.number().int().positive(),
  mode: z.enum(["direct", "isolated"]),
  baseCommit: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
  baselineMode: z.enum(["head", "working"]).optional(),
  untrackedPaths: z.array(z.string().min(1)).max(200).default([]),
  refresh: z.boolean().default(false),
});

const outputSchema = z.object({
  traceId: z.string(),
  runId: z.string(),
  runVersion: z.number().int().positive(),
  mode: z.enum(["direct", "isolated"]),
  workspacePath: z.string(),
  baseCommit: z.string().optional(),
  baselineId: z.string().optional(),
  head: z.string().optional(),
  candidateStatus: z.enum(["none", "direct", "prepared"]),
  reused: z.boolean(),
  linkedPaths: z.array(z.string()).optional(),
});

export interface WorkspaceToolDependencies {
  caller: CallerIdentity;
  service: WorkspaceService;
  traceSink: TraceSink;
}

export function registerWorkspaceTools(
  server: CoreRegistry,
  dependencies: WorkspaceToolDependencies,
): void {
  const { caller, service, traceSink } = dependencies;

  server.registerTool(
    "research_prepare_run_workspace",
    {
      title: "准备 Run 工作区",
      description: "为 Run 返回直接工作区，或基于明确基线创建、恢复、刷新独享 Git worktree；isolated 会把官方工作区的依赖目录以联接方式接入，返回的 linkedPaths 列出本次接入的联接。独享 worktree 的唯一目的是生成 patch：research_create_patch 默认在生成后立即释放它，需要下一个 patch 时重新准备干净工作区。核对 cleanupPolicy，根 tmp/ 仅放可重建内容，交付前将证据和成果保存到正式位置。",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_prepare_run_workspace", caller, input);
      try {
        const output = await service.prepare(caller, {
          runId: input.runId,
          expectedVersion: input.expectedVersion,
          mode: input.mode,
          ...(input.baseCommit === undefined ? {} : { baseCommit: input.baseCommit }),
          ...(input.baselineMode ? { baselineMode: input.baselineMode } : {}),
          untrackedPaths: input.untrackedPaths,
          refresh: input.refresh,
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
