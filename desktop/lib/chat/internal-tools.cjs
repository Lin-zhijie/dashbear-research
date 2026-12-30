// The desktop owns the credentials. An interrupted invocation is never retried,
// and does not invalidate the next invocation on this connection.
const { randomUUID } = require("node:crypto");
const { getRuntimeCredentials } = require("../config.cjs");

function fail(text) {
  return { isError: true, content: [{ type: "text", text }] };
}

async function request(body, signal, cli = false) {
  let credentials;
  try {
    credentials = await getRuntimeCredentials({ workbench: true });
  } catch {
    return fail("无法读取工作台连接配置，未发送操作。");
  }
  const response = await fetch(new URL("/desktop/agent", credentials.endpoint), {
    method: "POST", redirect: "error", signal,
    headers: { "X-DashBear-Workbench": "1", Authorization: "Bearer " + credentials.token, "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, ...body }),
  });
  const reply = await response.json();
  if (cli && response.status < 500 && typeof reply?.ok === "boolean") return reply;
  if (response.status === 403 && reply?.error?.code === "READ_ONLY") return fail(reply.error.message);
  if (response.status === 401 || response.status === 403)
    return fail("内核未接受 Agent 身份，未执行操作。请核对工作台和内核的连接配置。");
  if (response.status === 404 && reply?.error?.code === "NOT_FOUND")
    return fail("当前内核不支持工作台内部调用，请更新并重启内核。");
  if (response.status >= 400 && response.status < 500 && reply?.error?.message)
    return fail(reply.error.message);
  if (!response.ok || reply?.version !== 1) throw Error("内核未确认操作结果");
  return reply;
}

async function command(command, args, readOnly, signal) {
  const reply = await request({ action: "command", command, arguments: args, readOnly }, signal, true);
  if (typeof reply?.ok !== "boolean") throw Error("工作台未确认命令结果。");
  return reply;
}

function catalogTools(reply) {
  if (reply.version !== 1 || !reply.tools?.some(t => t.name === "research_get_guidance") ||
      !reply.tools.every(t => /^research_\w+$/.test(t.name) && t.inputSchema?.type === "object"))
    throw Error(reply.content?.[0]?.text || "未获得内核操作定义。");
  return [...reply.tools];
}

// A packaged desktop has a generated catalog from the same registrations as
// the server. Source-only checkouts may ask the local kernel for definitions.
async function catalog(binding, signal) {
  try {
    let reply;
    try {
      reply = require("../../../dist/cli/agent-tools.json");
    } catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
      reply = await request({ action: "catalog" }, signal);
    }
    const tools = catalogTools(reply);
    binding.coreUnavailable = false;
    return tools;
  } catch (error) {
    signal?.throwIfAborted();
    binding.coreUnavailable = true;
    binding.problem = error.message;
    return [];
  }
}

async function invoke(session, binding, name, args, signal) {
  const requestId = randomUUID();
  // The client cannot substitute the session identity or its credentials.
  // Apply the topic default only to operations that actually take a topic.
  if (["research_get_guidance", "research_get_topic", "research_list_runs", "research_create_run"].includes(name)
      && args.topicId === undefined && /^top_[\da-f-]{36}$/i.test(session.topicId))
    args = { ...args, topicId: session.topicId };
  try {
    const reply = await request({
      action: "invoke", name, arguments: args, requestId, readOnly: session.permission === "readOnly",
    }, signal);
    if (reply.isError) return reply;
    if (reply.requestId !== requestId || typeof reply.ok !== "boolean" || !reply.data)
      throw Error("回执不匹配");
    binding.coreUnavailable = false;
    return {
      ...(!reply.ok && { isError: true }), structuredContent: reply.data,
      content: [{ type: "text", text: JSON.stringify(reply.data) }],
    };
  } catch {
    signal?.throwIfAborted();
    return fail("内核连接中断，操作结果未确认。请先核对原操作，切勿重复写入。");
  }
}

// registerExpertTools is the public plugin contract. Use its registered
// Standard Schema and handler directly, without starting a plugin transport.
function expertOperations(plugin, descriptor, scope) {
  const { layer1 } = descriptor.manifest;
  const operations = new Map();
  const registry = { registerTool(name, definition, handler) {
    if (!layer1.tools.includes(name) || /^(research_|dashbear_)/.test(name) || operations.has(name))
      throw Error("专家工具与清单不一致。");
    const tool = { ...definition, handler, enabled: true };
    operations.set(name, tool);
    return tool;
  } };
  plugin.registerExpertTools(registry, scope);
  if (!operations.get(layer1.bootstrapTool.split("(")[0].trim())?.enabled)
    throw Error("该版本缺少专家启动工具。");
  return {
    list() {
      const tools = [];
      for (const [name, tool] of operations) {
        if (!tool.enabled) continue;
        const inputSchema = tool.inputSchema?.["~standard"].jsonSchema.input({ target: "draft-07" })
          ?? { type: "object", properties: {} };
        const { title, description, annotations } = tool;
        tools.push({ name, title, description, annotations, inputSchema });
      }
      return tools;
    },
    async invoke(name, args, signal, readOnly) {
      const tool = operations.get(name);
      if (!tool?.enabled) return fail("当前专家没有此工具。");
      if (readOnly && !tool.annotations?.readOnlyHint) return fail("该专家操作可能写入数据，当前会话为只读。");
      const input = await tool.inputSchema?.["~standard"].validate(args);
      if (input?.issues) return fail(input.issues.map(issue => issue.message).join("\n"));
      signal?.throwIfAborted();
      const context = { mcpReq: { signal, id: randomUUID() } };
      const result = await (input ? tool.handler(input.value, context) : tool.handler(context));
      if (!result?.isError && tool.outputSchema) {
        const output = await tool.outputSchema["~standard"].validate(result?.structuredContent);
        if (output.issues) return fail("专家回执格式异常，请先核对原操作。");
      }
      return result;
    },
  };
}

module.exports = { command, catalog, catalogTools, invoke, expertOperations, fail };
