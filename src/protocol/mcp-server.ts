import { McpServer } from "@modelcontextprotocol/server";
import { AgentRegistry } from "./core-registry.js";
import { registerOperations, type KernelOperations } from "./kernel-operations.js";

export function createMcpServer(options: KernelOperations & { coreOnly?: boolean }): McpServer {
  const server = new McpServer(
    { name: "dashbear-research-kernel", version: "0.2.0" },
    { maxToolInputElements: 10_000 },
  );

  const registry = new AgentRegistry(server, "mcp");
  registerOperations(registry, options);
  if (!options.coreOnly) options.pluginHost?.registerMcpTools(server, options.caller);
  return server;
}
