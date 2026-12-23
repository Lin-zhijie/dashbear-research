// 独立使用旧版 JSON-RPC 报文探测，避免管理台与服务端使用同一新版 SDK 而漏测 Codex 路径。
// 此探测证明端点兼容，不代表已运行的 Codex 会话已经加载工具。
async function probeMcpReadiness(endpoint, token, { timeoutMs = 5_000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let stage = "initialize";
  let protocolVersion;
  let sessionId;
  let requestId = 0;
  const request = async (method, params, notification = false) => {
    const id = ++requestId;
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(protocolVersion ? { "MCP-Protocol-Version": protocolVersion } : {}),
        ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(!notification ? { id } : {}), method, ...(params ? { params } : {}) }),
      signal,
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}（${method}）`);
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    if (notification) return;
    // Streamable HTTP 可以返回普通 JSON 或 SSE；只接纳本次请求对应的结果。
    const messages = response.headers.get("content-type")?.includes("text/event-stream")
      ? text.split(/\r?\n\r?\n/).flatMap(event => {
          const data = event.split(/\r?\n/).filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).trimStart()).join("\n");
          return data ? [JSON.parse(data)] : [];
        })
      : [JSON.parse(text)];
    const message = messages.find(item => item.id === id);
    if (!message || message.error || !message.result) throw new Error(`${method} 未返回有效结果`);
    return message.result;
  };
  try {
    const init = await request("initialize", {
      protocolVersion: "2025-06-18", capabilities: {},
      clientInfo: { name: "dashbear-codex-compatibility-probe", version: require("../../package.json").version },
    });
    protocolVersion = init.protocolVersion;
    if (typeof protocolVersion !== "string") throw new Error("握手未返回协议版本");
    stage = "initialized";
    await request("notifications/initialized", undefined, true);
    stage = "tools/list";
    const names = new Set();
    let cursor;
    do {
      const listed = await request("tools/list", cursor ? { cursor } : {});
      if (!Array.isArray(listed.tools)) throw new Error("工具目录格式无效");
      listed.tools.forEach(tool => names.add(tool.name));
      cursor = listed.nextCursor;
    } while (cursor);
    if (!names.has("research_get_guidance")) throw new Error("缺少科研内核入口工具");
    stage = "tools/call";
    const called = await request("tools/call", { name: "research_get_guidance", arguments: { category: "bootstrap" } });
    if (called.isError) throw new Error("bootstrap 调用失败");
    const bootstrap = called.structuredContent ?? JSON.parse(called.content?.find(block => block.type === "text")?.text ?? "null");
    if (bootstrap?.mode !== "bootstrap" || typeof bootstrap.philosophy !== "string") throw new Error("bootstrap 内容无效");
    return { ready: true, protocolVersion, toolCount: names.size, stage: "complete", checkedAt: new Date().toISOString() };
  } catch (error) {
    // 不回传请求头、凭据或原始响应正文；界面只需要定位失败阶段。
    const message = signal.aborted ? "探测超时" : String(error.message ?? error).split(token).join("[redacted]");
    return { ready: false, protocolVersion, stage, message, checkedAt: new Date().toISOString() };
  }
}

module.exports = { probeMcpReadiness };
