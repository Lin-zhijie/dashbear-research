import { cliOperations, guidanceWrites, supportsDetail } from "./core-commands.js";

type Data = Record<string, unknown>;
export async function postCommand(endpoint: string, token: string, command: string, args: Data, path = "/cli") {
  const response = await fetch(new URL(path, endpoint), {
    method: "POST", redirect: "error",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ command, arguments: args }),
  });
  if (response.status >= 500) throw new Error("内核未能确认结果，先核对操作记录");
  const body = await response.json() as { ok: true; data: Data } | { ok?: false; error: unknown; traceId?: string };
  if (!body.ok) return { ...body, ok: false as const };
  return body;
}

// The desktop composes distinct transports. It needs the full business fields
// for editing, while ordinary MCP calls keep the short default.
export async function invokeOperation<T>(
  endpoint: string, token: string, name: string, args: Data,
  shared: (args: Data) => Promise<T>,
) {
  const path = [...guidanceWrites].find(([, id]) => name === id)?.[0];
  let command = Object.hasOwn(cliOperations, name) ? cliOperations[name] : undefined;
  if (command === "handoff") command += " " + String(args.direction);
  if (!path && !command) {
    const defaults = supportsDetail.has(name) ? { detail: "full" } : name === "research_list_runs" ? { view: "full" } : {};
    return shared({ ...defaults, ...args });
  }
  const result = await postCommand(endpoint, token, command ?? "", args, path);
  const structuredContent = result.ok ? result.data : { error: result.error, traceId: result.traceId };
  return { isError: !result.ok, structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
}

// Called only by the desktop main process. The same registry handles full desktop
// records and compact session results. A failed request must never be replayed.
export async function invokeDesktopOperation(endpoint: string, token: string, name: string, args: Data) {
  const result = await invokeOperation(endpoint, token, name, args, async input => {
    const requestId = crypto.randomUUID();
    const response = await fetch(new URL("/desktop/operation", endpoint), {
      method: "POST", redirect: "error",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ version: 1, action: "invoke", requestId, name, arguments: input }),
    });
    if (response.status === 404) throw Error("当前内核未提供工作台操作，请更新并重启内核。");
    if (response.status >= 500) throw Error("内核未能确认结果，请先核对操作记录。");
    const reply = await response.json() as { requestId?: string; ok?: boolean; data?: Data; error?: { message?: string } };
    if (!response.ok) throw Error(reply.error?.message || "工作台操作失败");
    if (reply.requestId !== requestId || !reply.data || typeof reply.ok !== "boolean")
      throw Error("工作台未收到对应操作的回执，请先核对操作记录。");
    return { isError: !reply.ok, structuredContent: reply.data };
  });
  if (result.isError) throw Error(JSON.stringify(result.structuredContent));
  return result.structuredContent;
}
