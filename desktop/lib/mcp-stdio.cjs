// Launched by the local MCP client. Stdout is reserved for MCP frames.
const path = require("node:path");
const { StdioServerTransport } = require("@modelcontextprotocol/server/stdio");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/client");
const { getRuntimeCredentials } = require("./config.cjs");
const { inspectJsonAgent } = require("./json-agent-registration.cjs");

async function main() {
  const [, , kernel, config] = process.argv;
  if (!path.isAbsolute(kernel) || !path.isAbsolute(config)) throw Error("Invalid configuration path");
  process.env.DASHBEAR_KERNEL_CONFIG = kernel;
  const agent = { format: "stdio", command: process.execPath, config };
  // Only config.cjs selects the caller and validates the loopback endpoint.
  const { endpoint, token } = await getRuntimeCredentials({ agentOnly: true });
  const http = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: "Bearer " + token }, redirect: "error" },
  });
  const stdio = new StdioServerTransport();
  const close = () => void stdio.close();
  stdio.onclose = () => void http.close();
  stdio.onerror = close;
  const reply = message => stdio.send(message).catch(close);
  let initializeId;
  http.onmessage = message => {
    if (initializeId !== undefined && message.id === initializeId && message.result?.protocolVersion) {
      http.setProtocolVersion(message.result.protocolVersion);
      initializeId = undefined;
    }
    void reply(message);
  };
  stdio.onmessage = async message => {
    try {
      // A client may keep the process alive after the switch is turned off.
      if (!(await inspectJsonAgent(agent)).registered) return close();
      if (message.method === "initialize") initializeId = message.id;
      await http.send(message);
    } catch {
      if (message.id !== undefined) await reply({
        jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "DashBear 本机 MCP 服务不可用，请检查内核和连接设置。" },
      });
    }
  };
  await http.start();
  await stdio.start();
}

main().catch(() => {
  console.error("无法启动 DashBear 本机 MCP 转接程序，请检查连接设置。");
  process.exitCode = 1;
});
