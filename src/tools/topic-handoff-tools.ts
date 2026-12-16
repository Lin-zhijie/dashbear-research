import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { TopicHandoffService } from "../application/topic-handoff-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const stringListSchema = z.array(z.string().trim().min(1).max(2_000)).max(100);
const evidenceSchema = z.array(z.object({
  path: z.string().trim().min(1).max(2_048),
  note: z.string().trim().min(1).max(1_000).optional(),
})).max(100);

const handoffStateSchema = z.object({
  currentState: z.string().trim().min(1).max(4_000),
  completed: stringListSchema.default([]),
  decisions: stringListSchema.default([]),
  openQuestions: stringListSchema.default([]),
  failedRoutes: stringListSchema.default([]),
  evidence: evidenceSchema.default([]),
  artifacts: evidenceSchema.default([]),
  nextChecks: stringListSchema.default([]),
  risks: stringListSchema.default([]),
});

const inputSchema = z.object({
  direction: z.enum(["out", "in"]),
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i),
  summary: z.string().trim().min(1).max(4_000).optional(),
  state: handoffStateSchema.optional(),
  targetRole: z.string().trim().min(1).max(80).optional(),
  handoffId: z.string().trim().min(1).max(80).optional(),
  claim: z.boolean().default(true),
}).superRefine((value, context) => {
  if (value.direction === "out" && value.summary === undefined) {
    context.addIssue({ code: "custom", path: ["summary"], message: "summary is required for an outgoing handoff" });
  }
  if (value.direction === "out" && value.state === undefined) {
    context.addIssue({ code: "custom", path: ["state"], message: "state is required for an outgoing handoff" });
  }
  if (value.direction === "in" && (value.summary !== undefined || value.state !== undefined)) {
    context.addIssue({
      code: "custom",
      path: ["direction"],
      message: "incoming handoffs only read state and do not accept summary or state",
    });
  }
});

const handoffSchema = z.object({
  id: z.string(),
  topicId: z.string(),
  status: z.enum(["pending", "claimed"]),
  summary: z.string(),
  state: handoffStateSchema,
  targetRole: z.string().optional(),
  createdBy: z.string(),
  createdByKind: z.string(),
  claimedBy: z.string().optional(),
  claimedByKind: z.string().optional(),
  claimedAt: z.string().optional(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export interface TopicHandoffToolDependencies {
  caller: CallerIdentity;
  service: TopicHandoffService;
  traceSink: TraceSink;
}

export function registerTopicHandoffTools(
  server: CoreRegistry,
  dependencies: TopicHandoffToolDependencies,
): void {
  const { caller, service, traceSink } = dependencies;

  server.registerTool(
    "research_topic_handoff",
    {
      title: "课题工作交接",
      description: "direction=out 创建课题级不可变交接快照；direction=in 读取课题最新交接并可由当前调用方认领。",
      inputSchema,
      outputSchema: z.object({
        traceId: z.string(),
        direction: z.enum(["out", "in"]),
        handoff: handoffSchema,
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_topic_handoff", caller, input);
      try {
        const handoff = input.direction === "out"
          ? service.create(caller, {
              topicId: input.topicId,
              summary: input.summary!,
              state: input.state!,
              ...(input.targetRole === undefined ? {} : { targetRole: input.targetRole }),
            }, trace)
          : service.read(caller, {
              topicId: input.topicId,
              ...(input.handoffId === undefined ? {} : { handoffId: input.handoffId }),
              claim: input.claim,
            }, trace);
        const output = { direction: input.direction, handoff };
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
