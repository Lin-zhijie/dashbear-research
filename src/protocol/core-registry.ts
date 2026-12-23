import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/server";
import { z } from "zod";
import { agentNames, supportsDetail } from "./core-commands.js";
import { present } from "./presentation.js";

interface Definition<S extends z.ZodObject> {
  title?: string;
  description: string;
  inputSchema: S;
  outputSchema?: z.ZodObject;
  annotations: ToolAnnotations;
}

/** Only kernel tools go through this adapter. Plugin registration stays on the SDK server. */
export interface CoreRegistry {
  registerTool<S extends z.ZodObject>(
    name: string, definition: Definition<S>, call: (args: z.output<S>) => Promise<CallToolResult>,
  ): void;
}

interface AgentSurface {
  registerTool(name: string, definition: Omit<Definition<z.ZodObject>, "outputSchema">,
    call: (args: Record<string, unknown>) => Promise<CallToolResult>): void;
}

// Internal and external agents see the same inputs, summaries and action hints.
export class AgentRegistry implements CoreRegistry {
  constructor(private readonly target: AgentSurface, private readonly channel: "internal" | "mcp") {}

  registerTool<S extends z.ZodObject>(
    name: string, definition: Definition<S>, call: (args: z.output<S>) => Promise<CallToolResult>,
  ): void {
    if (!agentNames.has(name)) return;
    const { inputSchema, outputSchema, ...metadata } = definition;
    const list = name === "research_list_runs";
    const selectable = supportsDetail.has(name);
    const input = list
      ? inputSchema.safeExtend({ view: z.enum(["summary", "navigation", "counts", "full"]).default("summary") })
      : selectable
        ? inputSchema.safeExtend({ detail: z.enum(["summary", "full"]).default("summary") })
        : inputSchema;
    this.target.registerTool(name, {
      ...metadata,
      inputSchema: input,
      ...(list ? { description: "搜索 Run 与队列统计，默认 view=\"summary\" 可能截断长字段；view=\"full\" 取本页治理详情，navigation 取导航，counts 只计数。读取会同步并触发默认 72h 无活动挂起与 24h 收口自动归档检查。" } : {}),
    }, async args => {
      const raw: Record<string, unknown> = { ...args };
      const summary = list ? raw.view === "summary" : selectable && raw.detail === "summary";
      if (selectable) delete raw.detail;
      if (list && summary) raw.view = "full";
      // The adapter already parsed all business fields. Only the two presentation switches differ.
      const result = await call(raw as z.output<S>);
      if (result.isError || !result.structuredContent) return result;
      const data = result.structuredContent as Record<string, unknown>;
      outputSchema?.parse(data);
      const output = present(name, data, summary, this.channel);
      return output === data ? result : {
        ...result, structuredContent: output,
        content: [{ type: "text", text: JSON.stringify(output) }],
      };
    });
  }
}
