// 每条工作台连接只提供一个 Root。子进程仅凭临时管道接入，模型参数不参与角色和目录解析。
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { getConfigSummary, getRuntimeCredentials } = require("../config.cjs");
const { assertInside, discoverPlugins, loadDiscoveredPlugin } = require("../../../shared/plugin-discovery.cjs");
const proposal = {
  name: "dashbear_propose_expert",
  description: "提出一次专家委派，待用户确认。可关联本课题的任务并标出重点文件。",
  inputSchema: {
    type: "object",
    properties: {
      roleId: { type: "string", description: "当前专家目录中的稳定 ID" },
      task: { type: "string", description: "交付目标、材料要求与验收标准。" },
      runId: { type: "string", description: "已准备好的本课题任务 ID" },
      inputs: {
        type: "array",
        maxItems: 12,
        items: { type: "string" },
        description: "关联任务中需重点查看的文件，路径相对于该任务的 artifacts/。需同时指定 runId。",
      },
    },
    required: ["roleId", "task"],
    additionalProperties: false,
  },
};
function fail(text) {
  return { isError: true, content: [{ type: "text", text }] };
}

// 对主干沿用内核的认证、参数校验、审计及即时提示。先核对服务器明确确认的主干目录，
// 防止尚未升级的内核把其他插件的工具交给会话。绝不把宿主的 user-ui 凭据传给会话。
async function coreRequest(method, params, signal) {
  const { endpoint, token } = await getRuntimeCredentials({ agentOnly: true });
  const id = randomUUID();
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-11-25",
      "X-DashBear-Tools": "core",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  if (!response.ok || response.headers.get("x-dashbear-tools") !== "core") {
    await response.body?.cancel();
    throw Error("内核尚未确认主干工具范围，请检查工作台与内核版本。");
  }
  const text = await response.text();
  const result = response.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => JSON.parse(line.slice(5)))
        .find((message) => message.id === id)
    : JSON.parse(text);
  if (result?.id === id && method === "tools/call" && result.error)
    return fail(result.error.message || "内核未能执行本次操作。");
  if (result?.id !== id || !result.result) throw Error("内核未确认结果，请核对原操作。");
  return result.result;
}
// 同一条 stdio 连接共用主干。仅所选专家在进程内接入本包 MCP，保留 SDK 的参数和结果校验。
async function roleServer(s, binding) {
  const { Server, InMemoryTransport } = require("@modelcontextprotocol/server");
  const server = new Server({ name: "dashbear-role", version: "1.0" }, { capabilities: { tools: {} } });
  const propose = s.guidance.id === "core" && s.onProposeExpert;
  const plugin = binding.create?.();
  let expert;
  if (plugin) {
    const { Client } = require("@modelcontextprotocol/client");
    const [local, remote] = InMemoryTransport.createLinkedPair();
    expert = new Client({ name: "dashbear-workbench", version: "1.0" });
    const close = () => expert.close().catch(() => {});
    server.onclose = close;
    try {
      await plugin.connect(remote);
      await expert.connect(local);
    } catch (error) {
      await close();
      throw error;
    }
  }
  const names = new Set();
  function unavailable() {
    names.clear();
    binding.coreUnavailable = true;
  }
  server.setRequestHandler("tools/list", async ({ params }, { mcpReq }) => {
    let page;
    try {
      page = await coreRequest("tools/list", params ?? {}, mcpReq.signal);
      if (!params?.cursor) names.clear();
      for (const { name } of page.tools) names.add(name);
      binding.coreUnavailable = false;
    } catch (error) {
      if (mcpReq.signal.aborted) throw error;
      unavailable();
      // 主干离线时子会话可继续讨论、调用本域工具。绝不使用上次的主干清单或改连全量目录。
      if (s.guidance.id === "core") throw error;
      page = { tools: [] };
    }
    if (!page.nextCursor) {
      if (propose) page.tools.push(proposal);
      if (expert) page.tools.push(...(await expert.listTools({}, { signal: mcpReq.signal })).tools);
    }
    return page;
  });
  server.setRequestHandler("tools/call", async ({ params }, { mcpReq }) => {
    if (params.name === proposal.name && propose) {
      const { roleId, task, runId, inputs } = params.arguments || {};
      if (
        typeof roleId !== "string" ||
        typeof task !== "string" ||
        !roleId.trim() ||
        !task.trim() ||
        Object.keys(params.arguments).some((key) => !Object.hasOwn(proposal.inputSchema.properties, key))
      )
        return fail("请指定目录中的专家 ID 和具体任务。");
      if (
        (runId !== undefined && (typeof runId !== "string" || !runId.trim())) ||
        (inputs !== undefined &&
          (!Array.isArray(inputs) ||
            inputs.length > 12 ||
            (inputs.length && !runId) ||
            inputs.some(
              (file) =>
                typeof file !== "string" ||
                !file.trim() ||
                /[:\0]/.test(file) ||
                file.split(/[\\/]/).some((part) => !part || part === "." || part === ".."),
            )))
      )
        return fail("请指定已准备的任务，资料最多 12 项并使用任务成果目录内的相对文件名。");
      try {
        await s.onProposeExpert({ roleId, task, runId, inputs });
        return { content: [{ type: "text", text: "已提交委派建议，等待用户确认，专家尚未接单。" }] };
      } catch {
        return fail("无法提交委派建议，请检查专家是否可用以及当前轮次是否仍有效。");
      }
    }
    const call = { name: params.name, arguments: params.arguments ?? {} };
    if (names.has(params.name)) {
      try {
        return await coreRequest("tools/call", call, mcpReq.signal);
      } catch (error) {
        if (mcpReq.signal.aborted) throw error;
        unavailable();
        return fail("主干连接中断，结果未确认。请刷新工具清单，先核对原操作再决定是否重试。");
      }
    }
    if (expert && !/^(research_|dashbear_)/.test(params.name))
      return expert.callTool(call, { signal: mcpReq.signal });
    return fail("当前会话目录没有该工具，请刷新目录。");
  });
  return server;
}

const loaded = new Map();
async function expertBinding(s) {
  const { id, pluginRoot, pluginVersion, entry, topicRoot, residentRoot, taskId, libraryMode, libraryFolder } = s.guidance;
  const unavailable = "专家已停用或版本有变，请重新核对插件和会话。";
  const workspaceRoot = fs.realpathSync(s.cwd);
  if (!path.isAbsolute(s.cwd) || path.relative(workspaceRoot, s.cwd)) throw Error("专家工作目录已变化。");
  let signature;
  async function verify() {
    const { plugins } = await getConfigSummary();
    const descriptor = discoverPlugins({ pluginPaths: plugins.paths }).plugins.find(
      (p) => p.manifest.id === id,
    );
    if (
      !descriptor?.entryExists ||
      !descriptor.manifest.expert ||
      descriptor.manifest.version !== pluginVersion ||
      !pluginRoot ||
      path.relative(pluginRoot, descriptor.pluginDir) ||
      (entry && entry !== descriptor.manifest.entry) ||
      (plugins.enabled && !plugins.enabled.includes(id)) ||
      path.relative(fs.realpathSync(s.cwd), workspaceRoot)
    )
      throw Error(unavailable);
    const root = fs.realpathSync(descriptor.pluginDir);
    assertInside(root, fs.realpathSync(descriptor.manifestPath));
    const file = assertInside(root, fs.realpathSync(descriptor.entryPath));
    const stamp = JSON.stringify([descriptor.manifest, file, fs.statSync(file).mtimeMs]);
    if ((signature && signature !== stamp) || (loaded.has(file) && loaded.get(file) !== stamp))
      throw Error("插件入口或清单已更新，请重启工作台后重新核对。");
    signature = stamp;
    return descriptor;
  }
  const descriptor = await verify();
  const plugin = await loadDiscoveredPlugin(descriptor);
  if (plugin.manifest.id !== id || plugin.manifest.version !== pluginVersion || !plugin.registerExpertTools)
    throw Error("插件未提供当前版本的专家工具。");
  loaded.set(fs.realpathSync(descriptor.entryPath), signature);
  const scope = Object.freeze({ workspaceRoot, topicRoot, residentRoot, taskId, libraryMode, libraryFolder });
  function create() {
    const { McpServer } = require("@modelcontextprotocol/server");
    const server = new McpServer({ name: id, version: pluginVersion });
    // 专家入口只注册本包声明的领域工具。内核操作独立转发，不调用插件的嵌入入口。
    const registered = new Set();
    const register = server.registerTool.bind(server);
    server.registerTool = (name, definition, handle) => {
      if (!descriptor.manifest.layer1.tools.includes(name) || /^(research_|dashbear_)/.test(name))
        throw Error("专家工具与清单不一致。");
      registered.add(name);
      return register(name, definition, handle);
    };
    plugin.registerExpertTools(server, scope);
    const bootstrap = descriptor.manifest.layer1.bootstrapTool.split("(")[0].trim();
    if (!registered.has(bootstrap)) throw Error("该版本缺少专家启动工具。");
    return server;
  }
  let prepared = create();
  return {
    verify,
    descriptor,
    create: () => {
      const current = prepared;
      prepared = null;
      return current || create();
    },
  };
}

// 以插件现有的 npm bin 映射为准，避免命中 PATH 上旧版全局 CLI。
// 私有包装仅对本次子进程有效，不安装命令、不修改用户配置。
function expertCommand(descriptor) {
  const name = descriptor?.manifest.cli?.executable;
  if (!name || name !== "dashbear-" + descriptor.manifest.id) return;
  const root = fs.realpathSync(descriptor.pluginDir);
  const manifest = path.join(root, "package.json");
  if (!fs.existsSync(manifest)) return;
  const pkg = JSON.parse(fs.readFileSync(assertInside(root, fs.realpathSync(manifest)), "utf8"));
  const bin = pkg.bin?.[name];
  if (typeof bin !== "string") return;
  const file = assertInside(root, fs.realpathSync(assertInside(root, path.resolve(root, bin))));
  const windows = process.platform === "win32";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dashbear-cli-"));
  const wrapper = path.join(dir, name + (windows ? ".cmd" : ""));
  const script = windows
    ? '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%DASHBEAR_EXPERT_NODE%" "%DASHBEAR_EXPERT_CLI%" %*\r\n'
    : '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "$DASHBEAR_EXPERT_NODE" "$DASHBEAR_EXPERT_CLI" "$@"\n';
  try {
    fs.writeFileSync(wrapper, script, { mode: 0o700, flag: "wx" });
  } catch (error) {
    fs.rmdirSync(dir);
    throw error;
  }
  return {
    configure(env) {
      const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
      env[key] = [dir, env[key]].filter(Boolean).join(path.delimiter);
      env.DASHBEAR_EXPERT_CLI = file;
      env.DASHBEAR_EXPERT_NODE = process.execPath;
    },
    close() {
      try {
        fs.unlinkSync(wrapper);
        fs.rmdirSync(dir);
      } catch {}
    },
  };
}

// 只记录已实际返回的结构化事实。没有正文的目录元数据不能作为已读记录。
function receipt(callId, tool, frame) {
  const result = frame.result || {};
  let data = result.structuredContent;
  if (!data) {
    try {
      data = JSON.parse(result.content?.find((item) => item.type === "text")?.text);
    } catch {}
  }
  const ok = !frame.error && !result.isError;
  const rows = [
    data?.entry,
    ...(Array.isArray(data?.entries) ? data.entries : []),
    ...(Array.isArray(data?.entryIndex) ? data.entryIndex : []),
  ];
  const read = rows
    .filter(
      (row) =>
        typeof row?.id === "string" &&
        /^[\w.:-]{1,160}$/.test(row.id) &&
        typeof row.content === "string" &&
        row.content.trim(),
    )
    .map((row) => row.id);
  return {
    callId,
    tool: typeof tool === "string" && /^[\w.-]{1,128}$/.test(tool) ? tool : "unknown",
    ok,
    bootstrap: ok && typeof data?.philosophy === "string",
    instructions: ok && Array.isArray(data?.instructions),
    catalog: ok && Array.isArray(data?.entryIndex),
    entries: ok ? [...new Set(read)].slice(0, 128) : [],
    hints:
      ok && !!(data?.workflowGuidance || data?.reportingGuidance || data?.applyGuidance || data?.customHints),
  };
}
function serve(socket, binding, session) {
  const { StdioServerTransport, serveStdio } = require("@modelcontextprotocol/server/stdio");
  const wire = new StdioServerTransport(socket, socket, { maxBufferSize: 1_048_576 });
  const pending = new Map();
  const handle = serveStdio(() => roleServer(session, binding), { transport: wire });
  const send = wire.send.bind(wire);
  wire.send = async (frame, options) => {
    await send(frame, options);
    const call = pending.get(frame.id);
    if (!call || frame.method) return;
    pending.delete(frame.id);
    session.onRoleTool?.(receipt(call.id, call.tool, frame));
  };
  const dispatch = wire.onmessage;
  wire.onmessage = async (message) => {
    if (!["tools/list", "tools/call"].includes(message.method)) return dispatch(message);
    try {
      await binding.verify?.();
    } catch {
      await wire
        .send({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32603, message: "专家连接已失效，请重新核对分配。" },
        })
        .catch(() => {});
      socket.end();
      return;
    }
    if (!socket.destroyed) {
      if (message.method === "tools/call")
        pending.set(message.id, { id: randomUUID(), tool: message.params?.name });
      dispatch(message);
    }
  };
  socket.once("close", () => handle.close().catch(() => {}));
}

async function roleTools(s) {
  if (s.discovery || !s.guidance) return;
  const binding = ["core", "general"].includes(s.guidance.id) ? {} : await expertBinding(s);
  const key = randomUUID();
  const address =
    process.platform === "win32"
      ? "\\\\.\\pipe\\dashbear-" + randomUUID()
      : path.join(os.tmpdir(), "dashbear-" + randomUUID() + ".sock");
  const sockets = new Set();
  const listener = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    function authenticate() {
      const header = socket.read(key.length + 1);
      if (!header) return;
      socket.off("readable", authenticate);
      if (header.toString() !== key + "\n") return socket.destroy();
      socket.setTimeout(0);
      serve(socket, binding, s);
      socket.resume();
    }
    socket.on("readable", authenticate);
  });
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(address, resolve);
  });
  let cli;
  try {
    cli = expertCommand(binding.descriptor);
  } catch (error) {
    listener.close();
    throw error;
  }
  const bootstrap = binding.descriptor?.manifest.layer1.bootstrapTool.split("(")[0].trim();
  let notified = false;
  return {
    configure: cli?.configure,
    ready(names) {
      if (bootstrap && !names.includes(bootstrap)) return false;
      return names.includes("research_get_guidance") || (s.guidance.id !== "core" && binding.coreUnavailable);
    },
    notify(emit) {
      if (!binding.coreUnavailable || notified) return;
      notified = true;
      emit({ type: "notice", text: "主干工具暂不可用，可继续讨论。要操作 Run 或 Patch，请检查内核并重新连接。" });
    },
    servers: {
      dashbear_role: {
        command: process.execPath,
        args: [path.join(__dirname, "role-tools-stdio.cjs")],
        env: { ELECTRON_RUN_AS_NODE: "1", DASHBEAR_ROLE_PIPE: address, DASHBEAR_ROLE_KEY: key },
      },
    },
    close() {
      listener.close();
      for (const socket of sockets) socket.destroy();
      cli?.close();
    },
  };
}
module.exports = { roleTools };
