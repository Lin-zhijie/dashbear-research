import type { IncomingMessage, ServerResponse } from "node:http";
import { agentOperation } from "./agent-operations.js";
import { commands } from "../cli/commands.js";
import { guidanceWrites } from "./core-commands.js";
import { registerOperations, type KernelOperations } from "./kernel-operations.js";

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
  if (internal && options.caller.kind === "user-ui") return reject(403, "PERMISSION_DENIED", "会话需要 Agent 身份");
  const desktop = guidanceWrites.get(req.url!);
  if (desktop && options.caller.kind !== "user-ui") return reject(403, "PERMISSION_DENIED", "仅管理台可调用此操作");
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
  if (internal) return agentOperation(options, body, send, reject);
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
