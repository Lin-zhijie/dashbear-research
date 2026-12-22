import { z } from "zod";
import { AgentRegistry } from "./core-registry.js";
import { registerOperations, type KernelOperations } from "./kernel-operations.js";

// Used by the desktop build and by development clients without a bundle.
export function agentCatalog(options: KernelOperations) {
  const tools: object[] = [];
  registerOperations(new AgentRegistry({
    registerTool(name, definition) {
      tools.push({ ...definition, name, inputSchema: z.toJSONSchema(definition.inputSchema, {
        io: "input", target: "draft-7",
      }) });
    },
  }, "internal"), options);
  return { version: 1, tools };
}

// Only the agent surface is available here. CLI verbs, desktop settings and
// plugin tools are never looked up by a model-provided name.
export async function agentOperation(
  options: KernelOperations, body: unknown,
  send: (status: number, data: unknown) => void,
  reject: (status: number, code: string, message: string) => void,
) {
  const parsed = z.discriminatedUnion("action", [
    z.strictObject({ version: z.literal(1), action: z.literal("catalog") }),
    z.strictObject({
      version: z.literal(1), action: z.literal("invoke"), name: z.string(),
      arguments: z.record(z.string(), z.unknown()), readOnly: z.boolean().optional(), requestId: z.string().uuid(),
    }),
  ]).safeParse(body);
  if (!parsed.success) return reject(400, "INVALID_INPUT", "请核对工作台与内核的调用版本及参数。");
  const request = parsed.data;
  if (request.action === "catalog") return send(200, agentCatalog(options));
  let execute: (() => Promise<void>) | undefined;
  registerOperations(new AgentRegistry({
    registerTool(name, definition, call) {
      if (name === request.name) {
        execute = async () => {
          if (request.readOnly && !definition.annotations.readOnlyHint)
            return reject(403, "READ_ONLY", "该操作可能写入数据，当前会话为只读。");
          const input = definition.inputSchema.safeParse(request.arguments);
          if (!input.success) return reject(400, "INVALID_INPUT", input.error.message);
          const result = await call(input.data);
          const data = result.structuredContent;
          if (!data) return reject(500, "UNKNOWN_RESULT", "内核未返回操作回执，请先核对原操作。");
          send(200, { version: 1, requestId: request.requestId, ok: !result.isError, data });
        };
      }
    },
  }, "internal"), options);
  if (!execute) return reject(404, "UNKNOWN_OPERATION", "当前内核没有此会话操作。");
  await execute();
}
