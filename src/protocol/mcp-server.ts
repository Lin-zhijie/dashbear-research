import { McpServer } from "@modelcontextprotocol/server";
import { AgentRegistry } from "./core-registry.js";
import { registerOperations, type KernelOperations } from "./kernel-operations.js";

export function createMcpServer(options: KernelOperations): McpServer {
  const server = new McpServer(
    { name: "dashbear-research-kernel", version: "0.2.0" },
    { maxToolInputElements: 10_000 },
  );

  const registry = new AgentRegistry(server, "mcp");
  registerOperations(registry, options);
  options.pluginHost?.registerMcpTools(server, options.caller);
  return server;
}
