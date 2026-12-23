const clientPool = new Map();
let sdkPromise;

async function loadSdk() {
  if (!sdkPromise) {
    sdkPromise = import("@modelcontextprotocol/client");
  }
  return sdkPromise;
}

function poolKey(endpoint, token) {
  return `${endpoint}::${token}`;
}

async function getClient(endpoint, token) {
  const key = poolKey(endpoint, token);
  const existing = clientPool.get(key);
  if (existing) return existing;

  const connecting = (async () => {
    const { Client, StreamableHTTPClientTransport } = await loadSdk();
    const client = new Client(
      { name: "dashbear-kernel-manager", version: require("../../package.json").version },
      // 优先协商新版，并允许 SDK 回退到旧版服务端，避免管理台绑定单一协议。
      { versionNegotiation: { mode: "auto" } },
    );
    const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
      authProvider: { token: async () => token },
    });
    await client.connect(transport);
    return client;
  })().catch(err => {
    clientPool.delete(key);
    throw err;
  });

  clientPool.set(key, connecting);
  return connecting;
}

async function evictClient(endpoint, token) {
  const key = poolKey(endpoint, token);
  const entry = clientPool.get(key);
  clientPool.delete(key);
  if (entry) {
    const client = await entry.catch(() => undefined);
    await client?.close().catch(() => undefined);
  }
}

async function resetClients() {
  const entries = [...clientPool.values()];
  clientPool.clear();
  await Promise.all(
    entries.map(async entry => {
      const client = await entry.catch(() => undefined);
      await client?.close().catch(() => undefined);
    }),
  );
}

async function withClient(endpoint, token, fn) {
  try {
    const client = await getClient(endpoint, token);
    return await fn(client);
  } catch (error) {
    // 若内核重启导致长连接失效，清理缓存后自动重连重试一次
    await evictClient(endpoint, token);
    const client = await getClient(endpoint, token);
    return await fn(client);
  }
}

async function listTools(endpoint, token) {
  return withClient(endpoint, token, async client => {
    const result = await client.listTools();
    return result.tools.map(tool => ({
      name: tool.name,
      title: tool.title ?? tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema,
    }));
  });
}

async function callTool(endpoint, token, name, args) {
  const { invokeOperation } = await import("../../dist/protocol/operation-client.js");
  const result = await invokeOperation(endpoint, token, name, args, input =>
    withClient(endpoint, token, client => client.callTool({ name, arguments: input })));
  if (result.isError) {
    const message = result.content
      .filter(block => block.type === "text")
      .map(block => block.text)
      .join("\n");
    throw new Error(message || `${name} 调用失败`);
  }
  return result.structuredContent;
}

module.exports = { callTool, listTools, resetClients };
