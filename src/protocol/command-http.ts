import { z } from "zod";
import type { IncomingMessage, ServerResponse } from "node:http";
import { agentOperation } from "./agent-operations.js";
import { commands } from "../cli/commands.js";
import { guidanceWrites } from "./core-commands.js";
import { registerOperations, type KernelOperations } from "./kernel-operations.js";

export const desktopRuns = new Set([
  "/desktop/runs/activity", "/desktop/runs/cleanup/preview", "/desktop/runs/cleanup/history",
  "/desktop/runs/cleanup/restore", "/desktop/runs/cleanup/protect",
]);

// Local JSON requests use the same business handlers as external clients.
export async function handleCommand(req: IncomingMessage, res: ServerResponse, options: KernelOperations) {
  const send = (status: number, body: unknown) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(text);
  };
  const reject = (status: number, code: string, message: string) => send(status, { ok: false, error: { code, message } });
  if (req.method !== "POST") return reject(405, "METHOD", "POST required");
  const internal = req.url === "/desktop/agent";
  const manager = req.url === "/desktop/operation";
  // Authentication always happens first. The desktop can delegate only as a
  // session on this route. Neither the operation nor the client picks the actor.
  const session = internal && req.headers["x-dashbear-workbench"] === "1";
  if (session && options.caller.kind === "user-ui")
    options = { ...options, caller: { id: "workbench:" + options.caller.id, kind: "dsh-session" } };
  if (internal && options.caller.kind === "user-ui") return reject(403, "PERMISSION_DENIED", "会话需要 Agent 身份");
  const desktop = guidanceWrites.get(req.url!);
  if ((manager || desktop || desktopRuns.has(req.url!)) && options.caller.kind !== "user-ui") return reject(403, "PERMISSION_DENIED", "仅管理台可调用此操作");
  const chunks: Buffer[] = [];
  let length = 0;
  const limit = desktop === "desktop_l1" ? 6_001_024 : 1_048_576;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) return reject(413, "BODY_LIMIT", "请求超过正文大小限制");
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return reject(400, "INVALID_INPUT", "需要 JSON 对象"); }
  // The desktop keeps its own identity. Model processes never receive this credential.
  if (manager) return agentOperation(options, body, send, reject);
  // An older kernel rejects the new action before executing anything. In
  // particular it cannot silently ignore a read-only restriction on /cli.
  if (internal) {
    if (!session || body?.action !== "command") return agentOperation(options, body, send, reject);
    const parsed = z.strictObject({
      version: z.literal(1), action: z.literal("command"), command: z.string(),
      arguments: z.record(z.string(), z.unknown()), readOnly: z.boolean(),
    }).safeParse(body);
    if (!parsed.success) return reject(400, "INVALID_INPUT", "请核对工作台命令参数与版本。");
    body = parsed.data;
  }
  if (desktopRuns.has(req.url!)) {
    const cleanup = options.cleanup;
    if (!cleanup) return reject(503, "UNAVAILABLE", "内核未装配 Run 清理服务");
    const input = body?.arguments ?? body;
    try {
      let data;
      switch (req.url) {
        case "/desktop/runs/activity": {
          const { topicId, relativePath } = z.object({
            topicId: z.string().min(1), relativePath: z.string().min(1),
          }).strict().parse(input);
          data = await cleanup.fileSaved(topicId, relativePath);
          break;
        }
        case "/desktop/runs/cleanup/preview": data = await cleanup.preview(input); break;
        case "/desktop/runs/cleanup/history": data = cleanup.history(); break;
        case "/desktop/runs/cleanup/restore": data = await cleanup.restore(input?.runId); break;
        case "/desktop/runs/cleanup/protect":
          data = cleanup.protect(input?.runIds, input?.topicId, input?.paths);
          break;
      }
      return send(200, { ok: true, data });
    } catch (error) {
      if (error instanceof z.ZodError) return reject(400, "INVALID_INPUT", error.message);
      return reject(422, "RUN_OPERATION_FAILED", String(error));
    }
  }
  const command = body?.command;
  if (!desktop && command === "doctor") return send(200, { ok: true, data: { commands: [...commands.keys()] } });
  const name = desktop ?? commands.get(command);
  if (!name) return reject(404, "UNKNOWN_COMMAND", "未知命令");
  const args = body?.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return reject(400, "INVALID_INPUT", "参数应为对象");
  if (desktop === "desktop_l1") {
    if (!options.l1) return reject(503, "UNAVAILABLE", "内核未装配 L1 服务");
    try { send(200, { ok: true, data: await options.l1.execute(args) }); }
    catch (error) { reject(422, "L1_FAILED", String(error)); }
    return;
  }
  if (name === "research_topic_handoff") {
    const direction = command.split(" ")[1];
    if (args.direction !== undefined && args.direction !== direction) return reject(400, "INVALID_INPUT", "交接方向冲突");
    args.direction = direction;
  }
  let execute: (() => Promise<void>) | undefined;
  registerOperations({
    registerTool(id, definition, call) {
      if (id !== name) return;
      execute = async () => {
        if (session && body.readOnly === true && !definition.annotations.readOnlyHint)
          return reject(403, "READ_ONLY", "该操作可能写入数据，当前会话为只读。");
        const input = definition.inputSchema.safeParse(args);
        if (!input.success) return reject(400, "INVALID_INPUT", input.error.message);
        const result = await call(input.data);
        if (result.isError) return send(422, { ok: false, ...(result.structuredContent ?? { error: result.content }) });
        definition.outputSchema?.parse(result.structuredContent);
        send(200, { ok: true, data: result.structuredContent });
      };
    },
  }, options);
  if (!execute) return reject(404, "UNKNOWN_COMMAND", "命令未装配");
  await execute();
}
