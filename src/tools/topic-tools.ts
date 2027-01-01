import type { CoreRegistry } from "../protocol/core-registry.js";
import { z } from "zod";
import { safelyWriteTrace, toolResult, toolError } from "./tool-common.js";
import type { TopicService } from "../application/topic-service.js";
import { visibleTopic } from "../application/topic-service.js";
import { TraceRecorder, type TraceSink } from "../audit/trace.js";
import type { CallerIdentity, TopicRecord } from "../domain/types.js";
import type { PluginManifest } from "@dashbear/plugin-sdk";
import { formatLink, linkCatalog, linkViews } from "../domain/links.js";
import { ResearchError, normalizeResearchError } from "../errors/research-error.js";

const topicStatusSchema = z.enum(["active", "archived"]);
const preferencesSchema = z.record(z.string(), z.unknown());

const topicSchema = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string(),
  workspaceRoot: z.string(),
  status: topicStatusSchema,
  version: z.number().int().positive(),
  owner: z.object({
    id: z.string(),
    kind: z.enum(["external-agent", "dsh-session", "user-ui"]),
  }),
  preferences: preferencesSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const createInputSchema = z.object({
  title: z.string().trim().max(120).default("").describe(
    "课题名称；可省略或留空，留空时取工作区文件夹名",
  ),
  goal: z.string().trim().max(4_000).default("").describe(
    "课题研究目标；可省略或留空，表示尚未写明",
  ),
  workspaceRoot: z.string().min(1).max(2_048).describe(
    "任意已有工作区目录的绝对路径",
  ),
  preferences: preferencesSchema.default({}).describe("可选的结构化课题偏好"),
  reuseExisting: z.boolean().optional().describe("目录已登记时打开已有的活跃课题，保留原有字段。默认报冲突"),
  idempotencyKey: z.string().min(8).max(200).describe("同一调用方内唯一的创建幂等键"),
});

const createOutputSchema = z.object({
  traceId: z.string(),
  topic: topicSchema,
  reused: z.boolean(),
});

const key = z.string().min(1);
// Only returned on catalog discovery. An object's owner, not a filename or a
// word such as "task" in a plugin label, determines the reading destination.
const linkUsage = {
  web: "HTTP(S) 网页，仅给可点击链接",
  file: "普通课题文件、附件或明确要求查看源码和编辑原件，path 相对课题根目录",
  report: "课题根 reports/ 中的重大报告正文，套件传目录",
  run: "已登记的 Run 和任务内材料，传 runId，path 相对该任务目录，省略时读 README.md",
  session: "会话或消息，仅给可点击链接，会切换对话",
  plugin: "专业产物优先用插件实际返回的 pluginId、kind、key，含插件自己的任务或报告。预览与工作台共用同一对象链接",
  view: "仅打开整页。overview 看课题概况，tasks 查任务，reports 查报告，plugin:<pluginId> 打开完整工作台",
};
const linkInput = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("catalog") }),
  z.strictObject({ type: z.literal("view"), view: key.describe("取 linkCatalog.views 中的 view。terminal 仅显示当前课题会话的终端面板") }),
  z.strictObject({ type: z.literal("report"), path: key.describe("课题根 reports/ 下的重大报告文件或套件目录，打开右栏报告阅读页") }),
  z.strictObject({ type: z.literal("file"), path: key.describe("普通文件相对课题根目录的路径"), anchor: key.optional() }),
  z.strictObject({ type: z.literal("run"), runId: key, path: key.optional().describe("在任务页打开。具体材料传相对该 Run 目录的路径，省略时打开任务 README.md"), anchor: key.optional() }),
  z.strictObject({ type: z.literal("session"), sessionId: key, messageId: key.optional() }),
  z.strictObject({ type: z.literal("web"), url: key }),
  z.strictObject({
    type: z.literal("plugin"), pluginId: key, kind: key, key: key.describe("使用插件核实过的对象键。仅在目标支持时附加对应路径、页码或锚点"),
    path: key.optional(), page: z.number().int().positive().optional(), anchor: key.optional(),
  }),
]);

function topicLink(topicId: string, input: z.infer<typeof linkInput>, manifests: readonly PluginManifest[]) {
  const plugins = linkCatalog(manifests);
  if (input.type === "catalog") return { linkCatalog: {
    types: Object.keys(linkUsage), usage: linkUsage, views: linkViews(manifests), plugins,
  } };
  if (input.type === "view") {
    const item = linkViews(manifests).find(entry => entry.view === input.view);
    if (!item) throw new ResearchError("VALIDATION_ERROR", "此工作台页面不可用，请先查询 link.type=catalog。");
    return { link: { label: item.label, href: formatLink({ type: "view", topicId, view: item.view }) } };
  }
  const label = input.type === "plugin"
    ? plugins.find(p => p.pluginId === input.pluginId && p.kind === input.kind)?.label
    : { report: "重大报告", file: "课题文件", web: "网页", run: "任务", session: "会话" }[input.type];
  if (!label) throw new ResearchError("VALIDATION_ERROR", "未装配该插件链接类型，请先查询 link.type=catalog。");
  try {
    const href = formatLink(input.type === "plugin" ? { ...input, topicId, available: true } : { ...input, topicId });
    return { link: { label, href } };
  } catch (error) {
    throw new ResearchError("VALIDATION_ERROR", error instanceof Error ? error.message : "链接参数无效。");
  }
}

const getInputSchema = z.object({
  includeContinuity: z.boolean().optional().describe("按需附带课题交接与最近三份进展摘要，不触发任务同步。"),
  link: linkInput.optional().describe("type=catalog 查询工作台链接类型，其他类型按稳定 ID 或相对路径生成链接。"),
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i).describe("稳定课题 ID"),
});

const getOutputSchema = z.object({
  continuity: z.object({
    handoff: z.object({ summary: z.string(), createdAt: z.string() }).optional(),
    runs: z.array(z.object({
      id: z.string(), title: z.string(), updatedAt: z.string(),
      summary: z.string(), decision: z.string().nullable(), nextStep: z.string().nullable(),
    })),
  }).optional(),
  link: z.object({ label: z.string(), href: z.string() }).optional(),
  linkCatalog: z.object({
    types: z.array(z.string()),
    usage: z.record(z.string(), z.string()),
    views: z.array(z.object({ view: z.string(), label: z.string() })),
    plugins: z.array(z.object({
      pluginId: z.string(), workspaceDir: z.string(), kind: z.string(), label: z.string(), extensions: z.array(z.string()),
    })),
  }).optional(),
  traceId: z.string(),
  topic: topicSchema,
  allowedActions: z.array(z.string()),
});

const listInputSchema = z.object({
  includeActivity: z.boolean().optional().describe("返回最近任务时间、任务总数和近七个自然日有活动的任务数"),
  cursor: z.string().min(1).optional().describe("上一页返回的不透明游标"),
  limit: z.number().int().min(1).max(100).default(20).describe("每页数量"),
  status: topicStatusSchema.optional().describe("可选的课题状态过滤"),
});

const listOutputSchema = z.object({
  traceId: z.string(),
  items: z.array(topicSchema.extend({
    activity: z.object({ latest: z.string(), total: z.number().int(), recent: z.number().int() }).optional(),
  })),
  nextCursor: z.string().optional(),
});

const updatePatchSchema = z.object({
  title: z.string().trim().min(1).max(120).optional().describe("新的课题名称"),
  goal: z.string().trim().max(4_000).optional().describe("新的研究目标，传空字符串清空，省略则保留"),
  preferences: preferencesSchema.optional().describe("新的结构化课题偏好"),
}).refine(
  value => value.title !== undefined || value.goal !== undefined || value.preferences !== undefined,
  { message: "patch must contain at least one supported field" },
);

const updateInputSchema = z.object({
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i).describe("稳定课题 ID"),
  expectedVersion: z.number().int().positive().describe("读取到并在这次更新中使用的当前版本"),
  patch: updatePatchSchema.describe("要更新的字段；至少包含一个"),
});

const updateOutputSchema = z.object({
  traceId: z.string(),
  topic: topicSchema,
});

const deleteInputSchema = z.object({
  topicId: z.string().regex(/^top_[0-9a-f-]{36}$/i).describe("要删除的课题 ID"),
  expectedVersion: z.number().int().positive().describe("读取到的当前课题版本"),
  confirmTopicId: z.string().describe("必须与 topicId 完全一致"),
  reason: z.string().trim().min(3).max(500).describe("删除课题登记的原因"),
});

const deleteOutputSchema = z.object({
  traceId: z.string(),
  topicId: z.string(),
  workspaceRoot: z.string(),
  deletedAt: z.string(),
  workspaceFilesPreserved: z.literal(true),
});

export interface TopicToolDependencies {
  linkManifests?: () => readonly PluginManifest[];
  caller: CallerIdentity;
  service: TopicService;
  traceSink: TraceSink;
  onTopicCreated?: (topic: TopicRecord) => void | Promise<void>;
}


export function registerTopicTools(
  server: CoreRegistry,
  dependencies: TopicToolDependencies,
): void {
  const { caller, service, traceSink, onTopicCreated } = dependencies;

  server.registerTool(
    "research_create_topic",
    {
      title: "创建科研课题",
      description: "登记课题并绑定现有工作区。",
      inputSchema: createInputSchema,
      outputSchema: createOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_create_topic", caller, input);
      try {
        trace.step("input_validated");
        const created = await service.createTopic(caller, input, trace);
        if ((!created.reused || input.reuseExisting) && onTopicCreated !== undefined) {
          try {
            await onTopicCreated(created.topic);
          } catch (error) {
            console.error("onTopicCreated hook failed", error);
          }
        }
        const output = {
          traceId: trace.traceId,
          topic: visibleTopic(created.topic),
          reused: created.reused,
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
    "research_get_topic",
    {
      title: "读取科研课题",
      description: "按课题 ID 读取登记信息。传 link.type=catalog 查询链接目录，或传 link 生成可放进 Markdown 的工作台链接。",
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
      const trace = new TraceRecorder(traceSink, "research_get_topic", caller, input);
      try {
        trace.step("input_validated");
        const topic = service.getTopic(caller, input.topicId, trace);
        const output = {
          traceId: trace.traceId,
          topic: visibleTopic(topic),
          ...(input.includeContinuity && topic.status === "active" && { continuity: service.continuity(topic.id) }),
          ...(input.link ? topicLink(topic.id, input.link, dependencies.linkManifests?.() ?? []) : {}),
          allowedActions: topic.status === "active" ? ["research_update_topic"] : [],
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
    "research_list_topics",
    {
      title: "列出科研课题",
      description: "按状态分页列出本机内核登记的课题。用户要求把当前项目注册成课题时，在项目目录用 dashbear topic create --help 查看登记参数；登记后读取项目 AGENTS.md 和 bootstrap。",
      inputSchema: listInputSchema,
      outputSchema: listOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_list_topics", caller, input);
      try {
        trace.step("input_validated");
        const result = service.listTopics(caller, {
          limit: input.limit,
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          ...(input.status === undefined ? {} : { status: input.status }),
        }, trace);
        const activity = input.includeActivity ? service.topicActivity(result.items.map(topic => topic.id)) : undefined;
        const output = {
          traceId: trace.traceId,
          items: result.items.map(topic => {
            const stats = activity?.get(topic.id);
            return stats ? { ...visibleTopic(topic), activity: stats } : visibleTopic(topic);
          }),
          ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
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
    "research_update_topic",
    {
      title: "更新科研课题",
      description: "以乐观锁版本更新课题标题、目标或偏好；不能修改工作区根目录和状态。",
      inputSchema: updateInputSchema,
      outputSchema: updateOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_update_topic", caller, input);
      try {
        trace.step("input_validated");
        const topic = service.updateTopic(
          caller,
          {
            topicId: input.topicId,
            expectedVersion: input.expectedVersion,
            ...(input.patch.title === undefined ? {} : { title: input.patch.title }),
            ...(input.patch.goal === undefined ? {} : { goal: input.patch.goal }),
            ...(input.patch.preferences === undefined ? {} : { preferences: input.patch.preferences }),
          },
          trace,
        );
        const output = { traceId: trace.traceId, topic: visibleTopic(topic) };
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
    "research_delete_topic",
    {
      title: "删除科研课题",
      description: "删除课题内核登记、Run 元数据和 patch 元数据；课题工作区文件保持不变。",
      inputSchema: deleteInputSchema,
      outputSchema: deleteOutputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async input => {
      const trace = new TraceRecorder(traceSink, "research_delete_topic", caller, input);
      try {
        trace.step("input_validated");
        const deleted = service.deleteTopic(caller, input, trace);
        const output = {
          ...deleted,
          workspaceFilesPreserved: true as const,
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
