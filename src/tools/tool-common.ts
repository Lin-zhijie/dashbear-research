import { z } from "zod";
import { normalizeResearchError } from "../errors/research-error.js";

export async function safelyWriteTrace(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (error) {
    console.error("Failed to write MCP trace", error);
  }
}

export function toolResult(output: unknown, traceId: string) {
  return {
    content: [{
      type: "text" as const,
      text: JSON.stringify({ ...(output as Record<string, unknown>), traceId }),
    }],
    structuredContent: { ...(output as Record<string, unknown>), traceId },
  };
}

export function toolError(error: unknown, traceId: string) {
  const normalized = normalizeResearchError(error);
  const details = normalized.details === undefined
    ? ""
    : ` details=${JSON.stringify(normalized.details)}`;
  return {
    content: [{
      type: "text" as const,
      text: `${normalized.code}: ${normalized.message}${details} (traceId=${traceId})`,
    }],
    // Keep legacy text; errors bypass success-schema validation in the SDK.
    structuredContent: { traceId, error: {
      code: normalized.code, message: normalized.message,
      ...(normalized.details === undefined ? {} : { details: normalized.details }),
    } },
    isError: true as const,
  };
}

export const guidanceNextReadSchema = z.object({
  tool: z.literal("research_get_guidance"),
  arguments: z.union([z.object({ entryId: z.string() }), z.object({ entryIds: z.array(z.string()).min(1) })]),
  reason: z.string(),
});

// 主报告体检在 Run 详情、进展与归档回执中使用同一个输出契约。
export const reportFactsSchema = z.object({
  evolution: z.enum(["unobserved", "unchanged", "changed"]),
  sectionCount: z.number().int().nonnegative(),
  outputDirectories: z.array(z.string()),
  linkedOutputs: z.number().int().nonnegative(),
  findings: z.array(z.string()),
});

export const reportBreadcrumbSchema = z.object({
  hint: z.string(),
  facts: reportFactsSchema.optional(),
  nextRead: z.array(guidanceNextReadSchema),
});
