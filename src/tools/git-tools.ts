import { normalizeResearchError } from "../errors/research-error.js";
import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import { GitService } from "../application/git-service.js";
import type { CallerIdentity } from "../domain/types.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

/**
 * Git 历史工具只读：内核不执行提交、不维护提交策略与发布收据。
 * 提交由用户或 Agent 用原生 git 完成；这里只把仓库历史按课题展示出来。
 */
export function registerGitTools(server: CoreRegistry, dependencies: { caller: CallerIdentity; service: GitService; traceSink: TraceSink }): void {
 const { caller, service, traceSink } = dependencies;
 const topic = z.string().regex(/^top_[0-9a-f-]{36}$/i);
 const register = <S extends z.ZodRawShape>(name: string, description: string, inputSchema: z.ZodObject<S>, handler: (input: z.infer<z.ZodObject<S>>, trace: TraceRecorder) => unknown | Promise<unknown>) => {
  server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, async input => {
   const trace = new TraceRecorder(traceSink, name, caller, input);
   try { const result = await handler(input as z.infer<z.ZodObject<S>>, trace); await safelyWriteTrace(() => trace.success(result)); return toolResult(result, trace.traceId); }
   catch (error) { await safelyWriteTrace(() => trace.failure(normalizeResearchError(error))); return toolError(error, trace.traceId); }
  });
 };
 register("research_list_commits", "按课题读取 Git 提交历史时间线；只读，不改变工作区、分支或暂存区。内核不执行提交，历史完全来自仓库自身的 git log。", z.object({ topicId: topic.optional(), limit: z.number().int().min(1).max(200).default(50), search: z.string().min(1).max(200).optional() }), (input, trace) => service.listCommits(caller, input, trace));
 register("research_get_commit", "读取课题单个提交的元数据、文件变更与补丁片段；只读。内核不执行提交，因此没有内核收据。", z.object({ topicId: topic, commit: z.string().regex(/^[0-9a-f]{4,40}$/i) }), (input, trace) => service.getCommit(caller, input, trace));
}
