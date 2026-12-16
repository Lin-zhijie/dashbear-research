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
