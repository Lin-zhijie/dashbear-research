import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { GuidanceService } from "../application/guidance-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import {
  guidanceStatusSchemaValues,
  type GuidanceCategoryRecord,
  type GuidanceEntryView,
} from "../domain/guidance.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const guidanceStatusSchema = z.enum(guidanceStatusSchemaValues);
const identifierListSchema = z.array(z.string().trim().min(1).max(80)).max(50);
const slugSchema = z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/i);

const categorySchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  description: z.string(),
  useWhen: z.string(),
  taskTypes: z.array(z.string()),
  status: guidanceStatusSchema,
  priority: z.number().int(),
  version: z.number().int().positive(),
  createdBy: z.string(),
  createdByKind: z.string(),
  updatedBy: z.string(),
  updatedByKind: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const entrySchema = z.object({
  id: z.string(),
  categoryId: z.string(),
  categorySlug: z.string(),
  categoryTitle: z.string(),
  categoryStatus: guidanceStatusSchema,
  builtin: z.boolean(),
  slug: z.string(),
  title: z.string(),
  summary: z.string(),
  contentPath: z.string(),
  content: z.string().optional(),
  taskTypes: z.array(z.string()),
  stages: z.array(z.string()),
  artifactTypes: z.array(z.string()),
  triggers: z.array(z.string()),
  prerequisites: z.array(z.string()),
  acceptanceChecks: z.array(z.string()),
  status: guidanceStatusSchema,
  version: z.number().int().positive(),
  source: z.string(),
  createdBy: z.string(),
  createdByKind: z.string(),
  updatedBy: z.string(),
  updatedByKind: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const categoryResultSchema = categorySchema.extend({
  entries: z.array(entrySchema).optional(),
});

// 课题作用域已彻底移除：strict 让仍携带 topicId 或 scope 的旧调用明确失败，而不是被静默忽略。
const getInputSchema = z.object({
  category: z.string().trim().min(1).max(80).default("bootstrap"),
  entryId: z.string().trim().min(1).max(80).optional(),
  taskType: z.string().trim().min(1).max(80).optional(),
  stage: z.string().trim().min(1).max(80).optional(),
  artifactType: z.string().trim().min(1).max(80).optional(),
  query: z.string().trim().min(1).max(500).optional(),
  entryIds: identifierListSchema.default([]),
}).strict();

const getOutputSchema = z.object({
  traceId: z.string(),
  registryVersion: z.number().int().positive(),
  mode: z.enum(["bootstrap", "category", "entry", "admin"]),
  access: z.object({ endpoint: z.string(), cli: z.record(z.string(), z.string()), help: z.string() }).optional(),
  philosophy: z.string().optional(),
  philosophyEntryId: z.string().optional(),
  entry: entrySchema.optional(),
  entryIndex: z.array(entrySchema),
  instructions: z.array(z.string()),
  categories: z.array(categoryResultSchema),
}).superRefine((value, context) => {
  // 同一个读取接口按模式约束形态，防止 bootstrap 再次重复输出完整条目索引。
  value.categories.forEach((category, index) => {
    if ((value.mode === "bootstrap") !== (category.entries === undefined)) {
      context.addIssue({
        code: "custom",
        path: ["categories", index, "entries"],
        message: "bootstrap must omit entries; other modes must include entries",
      });
    }
  });
});

const upsertCategoryInputSchema = z.object({
  categoryId: z.string().trim().min(1).max(80).optional(),
  expectedVersion: z.number().int().positive().optional(),
  slug: slugSchema,
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(2_000),
  useWhen: z.string().trim().min(1).max(2_000),
  taskTypes: identifierListSchema.default([]),
  status: guidanceStatusSchema.default("active"),
  priority: z.number().int().min(-1_000).max(1_000).default(0),
}).strict();

const upsertEntryInputSchema = z.object({
  entryId: z.string().trim().min(1).max(80).optional(),
  expectedVersion: z.number().int().positive().optional(),
  categoryId: z.string().trim().min(1).max(80),
  slug: slugSchema,
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(1_000),
  content: z.string().max(500_000),
  taskTypes: identifierListSchema.default([]),
  stages: identifierListSchema.default([]),
  artifactTypes: identifierListSchema.default([]),
  triggers: identifierListSchema.default([]),
  prerequisites: identifierListSchema.default([]),
  acceptanceChecks: identifierListSchema.default([]),
  status: guidanceStatusSchema.default("active"),
  source: z.string().trim().min(1).max(160).default("manual"),
});

function visibleCategory(category: GuidanceCategoryRecord): GuidanceCategoryRecord {
  return category;
}

function visibleEntry(entry: GuidanceEntryView): GuidanceEntryView {
  return entry;
}

export interface GuidanceToolDependencies {
  caller: CallerIdentity;
  service: GuidanceService;
  traceSink: TraceSink;
}

export function registerGuidanceTools(
  server: CoreRegistry,
  dependencies: GuidanceToolDependencies,
): void {
  const { caller, service, traceSink } = dependencies;

  server.registerTool(
    "research_get_guidance",
    {
      title: "读取科研经验",
      description: "只维护通用经验：bootstrap 用 entryIndex 动态返回完整启用经验目录，categories 只含分类说明；可按类别筛选或按 entryId 读取正文。admin 仅管理台可用。课题专属约定由课题工作区根目录的 AGENTS.md 承担。",
      inputSchema: getInputSchema,
      outputSchema: getOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_get_guidance", caller, input);
      try {
        const result = await service.query(caller, {
          category: input.category,
          ...(input.entryId === undefined ? {} : { entryId: input.entryId }),
          ...(input.taskType === undefined ? {} : { taskType: input.taskType }),
          ...(input.stage === undefined ? {} : { stage: input.stage }),
          ...(input.artifactType === undefined ? {} : { artifactType: input.artifactType }),
          ...(input.query === undefined ? {} : { query: input.query }),
          entryIds: input.entryIds,
        }, trace);
        const output = result;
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
    "research_upsert_guidance_category",
    {
      title: "新增或更新经验类别",
      description: "管理台专用：新增或按乐观锁更新通用经验类别。Agent 调用方无权写入。",
      inputSchema: upsertCategoryInputSchema,
      outputSchema: z.object({ traceId: z.string(), category: categorySchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_upsert_guidance_category", caller, input);
      try {
        const category = await service.upsertCategory(caller, {
          ...(input.categoryId === undefined ? {} : { categoryId: input.categoryId }),
          ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
          slug: input.slug,
          title: input.title,
          description: input.description,
          useWhen: input.useWhen,
          taskTypes: input.taskTypes,
          status: input.status,
          priority: input.priority,
        }, trace);
        const output = { category: visibleCategory(category) };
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
    "research_upsert_guidance_entry",
    {
      title: "新增或更新经验条目",
      description: "管理台专用：新增或按乐观锁更新 Markdown 经验正文、适用任务类型、阶段和验收检查。",
      inputSchema: upsertEntryInputSchema,
      outputSchema: z.object({ traceId: z.string(), entry: entrySchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_upsert_guidance_entry", caller, input);
      try {
        const entry = await service.upsertEntry(caller, {
          ...(input.entryId === undefined ? {} : { entryId: input.entryId }),
          ...(input.expectedVersion === undefined ? {} : { expectedVersion: input.expectedVersion }),
          categoryId: input.categoryId,
          slug: input.slug,
          title: input.title,
          summary: input.summary,
          content: input.content,
          taskTypes: input.taskTypes,
          stages: input.stages,
          artifactTypes: input.artifactTypes,
          triggers: input.triggers,
          prerequisites: input.prerequisites,
          acceptanceChecks: input.acceptanceChecks,
          status: input.status,
          source: input.source,
        }, trace);
        const output = { entry: visibleEntry(entry) };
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
