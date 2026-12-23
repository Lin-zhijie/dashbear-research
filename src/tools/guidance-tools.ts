import type { PluginManifest } from "@dashbear/plugin-sdk";
import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import type { GuidanceService } from "../application/guidance-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import {
  guidanceStatusSchemaValues,
  l4RuleTriggerValues,
  type GuidanceCategoryRecord,
  type GuidanceEntryView,
} from "../domain/guidance.js";
import type { CallerIdentity } from "../domain/types.js";
import { normalizeResearchError } from "../errors/research-error.js";
import { safelyWriteTrace, toolError, toolResult } from "./tool-common.js";

const guidanceStatusSchema = z.enum(guidanceStatusSchemaValues);
const identifierListSchema = z.array(z.string().trim().min(1).max(80)).max(50);
const phraseListSchema = z.array(z.string().trim().min(1).max(240)).max(50);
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
  overridden: z.boolean().optional(),
  slug: z.string(),
  title: z.string(),
  summary: z.string(),
  contentPath: z.string(),
  content: z.string().optional(),
  contentOmitted: z.literal("budget").optional(),
  builtinContent: z.string().optional(),
  builtinUpdateAvailable: z.boolean().optional(),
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

// 经验库保持跨课题通用，不按课题分域（scope 仍禁止传入）；可选 topicId 仅用于按课题归因 AI 学习轨迹，不影响返回内容。
const getInputSchema = z.object({
  category: z.string().trim().min(1).max(80).default("bootstrap"),
  entryId: z.string().trim().min(1).max(80).optional(),
  topicId: z.string().trim().min(1).max(80).optional(),
  taskType: z.string().trim().min(1).max(80).optional(),
  stage: z.string().trim().min(1).max(80).optional(),
  artifactType: z.string().trim().min(1).max(80).optional(),
  query: z.string().trim().min(1).max(500).optional(),
  entryIds: identifierListSchema.default([]),
}).strict();

const getOutputSchema = z.object({
  traceId: z.string(),
  registryVersion: z.number().int().positive(),
  mode: z.enum(["bootstrap", "category", "entry", "entries", "admin"]),
  access: z.object({
    endpoint: z.string().optional(), channel: z.literal("internal").optional(),
    cli: z.record(z.string(), z.string()), commands: z.array(z.string()),
    help: z.string(), doctor: z.string().optional(), hint: z.string(),
  }).optional(),
  plugins: z.array(z.object({
    id: z.string(),
    displayName: z.string(),
    bootstrapTool: z.string(),
    assetLocation: z.string(),
    cliExecutable: z.string().optional(),
  })).optional(),
  philosophy: z.string().optional(),
  philosophyEntryId: z.string().optional(),
  entry: entrySchema.optional(),
  entries: z.array(entrySchema).optional(),
  missingEntryIds: z.array(z.object({
    entryId: z.string(),
    reason: z.enum(["not_found", "inactive", "over_budget"]),
  })).optional(),
  entryIndex: z.array(entrySchema),
  instructions: z.array(z.string()),
  categories: z.array(categoryResultSchema),
}).superRefine((value, context) => {
  if (value.mode === "entries" && (!value.entries || !value.missingEntryIds || value.categories.length)) {
    context.addIssue({ code: "custom", message: "entries requires a flat batch and missingEntryIds" });
  }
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
  triggers: phraseListSchema.default([]),
  prerequisites: phraseListSchema.default([]),
  acceptanceChecks: phraseListSchema.default([]),
  status: guidanceStatusSchema.default("active"),
  source: z.string().trim().min(1).max(160).default("manual"),
});

const resetEntryInputSchema = z.object({
  entryId: z.string().trim().min(1).max(80),
}).strict();

const getFlowInputSchema = z.object({
  limit: z.number().int().min(1).max(500).default(100),
  sinceIso: z.string().trim().min(1).max(64).nullish(),
  sinceHours: z.number().positive().max(24 * 365).nullish(),
  callerId: z.string().trim().max(120).nullish(),
  topicId: z.string().trim().max(120).nullish(),
}).strict();

const flowOutputSchema = z.object({
  traceId: z.string(),
  generatedAt: z.string(),
  summary: z.object({
    totalQueries: z.number().int().nonnegative(),
    bootstrapCalls: z.number().int().nonnegative(),
    contentReads: z.number().int().nonnegative(),
    uniqueEntriesRead: z.number().int().nonnegative(),
    totalActiveEntries: z.number().int().nonnegative(),
    coverageRatio: z.number().min(0).max(1),
  }),
  callers: z.array(z.object({
    callerId: z.string(),
    callerKind: z.string(),
    queryCount: z.number().int().nonnegative(),
    lastSeenAt: z.string(),
  })),
  topics: z.array(z.object({
    topicId: z.string(),
    title: z.string(),
    queryCount: z.number().int().nonnegative(),
    lastSeenAt: z.string(),
  })),
  nodeStats: z.record(z.string(), z.object({
    entryId: z.string(),
    title: z.string(),
    categoryId: z.string(),
    contentReadCount: z.number().int().nonnegative(),
    indexSeenCount: z.number().int().nonnegative(),
    lastHitAt: z.string().nullable(),
    lastReadAt: z.string().nullable(),
    callers: z.array(z.string()),
    overridden: z.boolean(),
  })),
  events: z.array(z.object({
    id: z.string(),
    at: z.string(),
    callerId: z.string(),
    callerKind: z.string(),
    mode: z.enum(["bootstrap", "entry", "entries", "category"]),
    category: z.string(),
    topicId: z.string().optional(),
    entryId: z.string().optional(),
    taskType: z.string().optional(),
    artifactType: z.string().optional(),
    query: z.string().optional(),
    returnedEntryIds: z.array(z.string()),
    returnedEntries: z.array(z.object({
      id: z.string(),
      title: z.string(),
      categoryId: z.string(),
      overridden: z.boolean(),
    })),
  })),
});

const instructionRuleInputSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  text: z.string().trim().min(1).max(2_000),
  builtin: z.boolean().optional(),
  enabled: z.boolean().default(true),
  overridden: z.boolean().optional(),
  builtinText: z.string().optional(),
});

const instructionRuleOutputSchema = z.object({
  id: z.string(),
  text: z.string(),
  builtin: z.boolean(),
  enabled: z.boolean(),
  overridden: z.boolean().optional(),
  builtinText: z.string().optional(),
});

const manageInstructionsInputSchema = z.object({
  action: z.enum(["list", "save", "reset"]),
  items: z.array(instructionRuleInputSchema).max(200).optional(),
}).strict();

const manageInstructionsOutputSchema = z.object({
  traceId: z.string(),
  items: z.array(instructionRuleOutputSchema),
  activeInstructions: z.array(z.string()),
});

const l4RuleTriggerSchema = z.enum(l4RuleTriggerValues);

const upsertL4RuleInputSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(160),
  trigger: l4RuleTriggerSchema,
  runTypes: identifierListSchema.default([]),
  workflows: identifierListSchema.default([]),
  hint: z.string().trim().min(1).max(2_000),
  recommendedEntryIds: identifierListSchema.default([]),
  enabled: z.boolean().default(true),
});

const customL4RuleOutputSchema = z.object({
  id: z.string(),
  title: z.string(),
  trigger: l4RuleTriggerSchema,
  runTypes: z.array(z.string()),
  workflows: z.array(z.string()),
  hint: z.string(),
  recommendedEntryIds: z.array(z.string()),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const manageL4RulesInputSchema = z.object({
  action: z.enum(["list", "upsert", "delete"]),
  rule: upsertL4RuleInputSchema.optional(),
  ruleId: z.string().trim().min(1).max(80).optional(),
}).strict();

const manageL4RulesOutputSchema = z.object({
  traceId: z.string(),
  rules: z.array(customL4RuleOutputSchema),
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
  enabledPlugins?: () => readonly PluginManifest[];
  traceSink: TraceSink;
}

export function registerGuidanceTools(
  server: CoreRegistry,
  dependencies: GuidanceToolDependencies,
): void {
  const { caller, service, enabledPlugins, traceSink } = dependencies;

  server.registerTool(
    "research_get_guidance",
    {
      title: "读取科研经验",
      description: "只维护通用经验：bootstrap 用 entryIndex 动态返回完整启用经验目录，categories 只含分类说明；可按类别筛选、entryId 单读或 entryIds 跨类批读。admin 仅管理台可用。课题专属约定由课题工作区根目录的 AGENTS.md 承担。",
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
          ...(input.topicId === undefined ? {} : { topicId: input.topicId }),
          ...(input.taskType === undefined ? {} : { taskType: input.taskType }),
          ...(input.stage === undefined ? {} : { stage: input.stage }),
          ...(input.artifactType === undefined ? {} : { artifactType: input.artifactType }),
          ...(input.query === undefined ? {} : { query: input.query }),
          entryIds: input.entryIds,
        }, trace);
        const plugins = result.mode === "bootstrap" && enabledPlugins
          ? enabledPlugins().map(manifest => ({
              id: manifest.id,
              displayName: manifest.displayName,
              bootstrapTool: manifest.layer1.bootstrapTool,
              assetLocation: manifest.layer1.assetLocation,
              ...(manifest.cli?.executable ? { cliExecutable: manifest.cli.executable } : {}),
            }))
          : undefined;
        const output = plugins === undefined ? result : { ...result, plugins };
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

  server.registerTool(
    "research_reset_guidance_entry",
    {
      title: "恢复内置经验默认版本",
      description: "管理台专用：将已被用户覆写的内置经验条目恢复为出厂默认元数据与正文。",
      inputSchema: resetEntryInputSchema,
      outputSchema: z.object({ traceId: z.string(), entry: entrySchema }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_reset_guidance_entry", caller, input);
      try {
        const entry = await service.resetBuiltinEntry(caller, input.entryId, trace);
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

  server.registerTool(
    "research_get_guidance_flow",
    {
      title: "查询经验实时流经图",
      description: "管理台专用：基于近期经验查询记录聚合各调用方与每条经验的正文实读/目录扫过统计及事件流。",
      inputSchema: getFlowInputSchema,
      outputSchema: flowOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_get_guidance_flow", caller, input);
      try {
        const result = await service.getGuidanceFlow(caller, {
          limit: input.limit,
          ...(input.sinceIso == null ? {} : { sinceIso: input.sinceIso }),
          ...(input.sinceHours == null ? {} : { sinceHours: input.sinceHours }),
          ...(input.callerId == null ? {} : { callerId: input.callerId }),
          ...(input.topicId == null ? {} : { topicId: input.topicId }),
        }, trace);
        await safelyWriteTrace(() => trace.success(result));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_manage_guidance_instructions",
    {
      title: "管理 L3 行为红线",
      description: "管理台专用：查看、保存或恢复出厂默认的 bootstrap L3 行为红线指令（instructions）。",
      inputSchema: manageInstructionsInputSchema,
      outputSchema: manageInstructionsOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_manage_guidance_instructions", caller, input);
      try {
        const result = await service.manageInstructions(caller, {
          action: input.action,
          ...(input.items === undefined
            ? {}
            : {
                items: input.items.map(item => ({
                  ...(item.id === undefined ? {} : { id: item.id }),
                  text: item.text,
                  ...(item.builtin === undefined ? {} : { builtin: item.builtin }),
                  enabled: item.enabled,
                  ...(item.overridden === undefined ? {} : { overridden: item.overridden }),
                  ...(item.builtinText === undefined ? {} : { builtinText: item.builtinText }),
                })),
              }),
        }, trace);
        await safelyWriteTrace(() => trace.success(result));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );

  server.registerTool(
    "research_manage_l4_rules",
    {
      title: "管理自定义 L4 动作提示规则",
      description: "管理台专用：查看、创建/更新或删除用户自定义 L4 动作触发提示规则（create_run / resume_run / apply_patch / run_scaffold）。",
      inputSchema: manageL4RulesInputSchema,
      outputSchema: manageL4RulesOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_manage_l4_rules", caller, input);
      try {
        const result = await service.manageL4Rules(caller, {
          action: input.action,
          ...(input.rule === undefined
            ? {}
            : {
                rule: {
                  ...(input.rule.id === undefined ? {} : { id: input.rule.id }),
                  title: input.rule.title,
                  trigger: input.rule.trigger,
                  runTypes: input.rule.runTypes,
                  workflows: input.rule.workflows,
                  hint: input.rule.hint,
                  recommendedEntryIds: input.rule.recommendedEntryIds,
                  enabled: input.rule.enabled,
                },
              }),
          ...(input.ruleId === undefined ? {} : { ruleId: input.ruleId }),
        }, trace);
        await safelyWriteTrace(() => trace.success(result));
        return toolResult(result, trace.traceId);
      } catch (error) {
        const normalized = normalizeResearchError(error);
        await safelyWriteTrace(() => trace.failure(normalized));
        return toolError(normalized, trace.traceId);
      }
    },
  );
}
