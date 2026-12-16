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
  mcp: (args: Data) => Promise<T>,
) {
  const path = [...guidanceWrites].find(([, id]) => name === id)?.[0];
  let command = Object.hasOwn(cliOperations, name) ? cliOperations[name] : undefined;
  if (command === "handoff") command += " " + String(args.direction);
  if (!path && !command) {
    const defaults = supportsDetail.has(name) ? { detail: "full" } : name === "research_list_runs" ? { view: "full" } : {};
    return mcp({ ...defaults, ...args });
  }
  const result = await postCommand(endpoint, token, command ?? "", args, path);
  const structuredContent = result.ok ? result.data : { error: result.error, traceId: result.traceId };
  return { isError: !result.ok, structuredContent, content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }] };
}
