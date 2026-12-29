// 迁移只用本机 app-server 的索引、恢复和归档接口，绝不启动模型轮次。
const { connect } = require("../../desktop/lib/chat/transport.cjs");
const path = require("node:path");
const { codexHomeArgs } = require("../../desktop/lib/chat/codex-home.cjs");

async function withServer(exe, home, run) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(CODEX_|OPENAI_|DASHBEAR_|ELECTRON_|RUST_LOG|NODE_OPTIONS)/i.test(key)));
  env.CODEX_HOME = env.CODEX_SQLITE_HOME = home;
  const overrides = [
    "analytics.enabled=false", "check_for_update_on_startup=false",
    ...["apps", "plugins", "hooks", "goals", "memories", "skill_mcp_dependency_install",
      "shell_snapshot", "external_agent_memory_import"].map(k => "features." + k + "=false"),
  ];
  const args = [...codexHomeArgs(home), ...overrides.flatMap(s => ["-c", s]), "app-server", "--listen", "stdio://"];
  const rpc = connect({ file: exe, args, env }, home, frame => {
    if (frame.id != null) rpc.answer(frame.id, null, { code: -32601, message: "Migration is offline" });
  }, () => {});
  try {
    const hello = await rpc.call("initialize", {
      clientInfo: { name: "dashbear", title: "DashBear", version: "1.0" },
      capabilities: { experimentalApi: true },
    });
    if (!hello.codexHome || path.relative(hello.codexHome, home)) throw Error("Codex 未使用指定目录");
    rpc.notify("initialized");
    return await run((method, params) => rpc.call(method, params, 90_000));
  } finally {
    await rpc.close();
  }
}

async function* pages(call, method, params) {
  const seen = new Set();
  let cursor;
  do {
    const page = await call(method, { ...params, cursor });
    yield* page.data;
    cursor = page.nextCursor;
    if (seen.has(cursor)) throw Error("Codex 返回重复分页游标");
    seen.add(cursor);
  } while (cursor);
}

async function resume(call, row) {
  // Codex 对表做深合并。逐项关掉全局和项目配置中的 MCP，不能只传空表。
  const { config } = await call("config/read", { cwd: row.cwd, includeLayers: false });
  const mcp_servers = Object.fromEntries(Object.keys(config.mcp_servers || {}).map(key => [key, { enabled: false }]));
  // 只让 CLI 在本地识别旧名称以重建分页投影，不配置凭据、不访问原服务、不切换模型。
  const name = row.archivedProvider;
  const offline = name && !config.model_providers?.[name] ? {
    model_providers: { [name]: { name: "Archived provider", wire_api: "responses", base_url: "http://127.0.0.1:1/v1" } },
  } : {};
  const { thread, cwd } = await call("thread/resume", {
    threadId: row.id, cwd: row.cwd, excludeTurns: true, ...(name && { modelProvider: name }),
    config: { ...offline, mcp_servers, features: { hooks: false, plugins: false, apps: false } },
  });
  if (thread.id !== row.id || thread.originator !== "dashbear" || path.relative(cwd, row.cwd) ||
      (name && thread.modelProvider !== name))
    throw Error("Codex 恢复的线程标识、来源或工作目录不符");
}

// 按原顺序、原标识核对所有轮次。消息和工具记录另从只读投影逐项比对，无需取出正文。
async function verifyTurns(call, row) {
  const params = { threadId: row.id, limit: 100, sortDirection: "asc", itemsView: "notLoaded" };
  let index = 0;
  for await (const turn of pages(call, "thread/turns/list", params)) {
    if (turn.id !== row.turns[index++]) throw Error("Codex 轮次标识或顺序不符");
  }
  if (index !== row.turns.length) throw Error("Codex 轮次数不符 " + index + "/" + row.turns.length);
}

module.exports = { withServer, resume, verifyTurns };
