import { McpServer } from "@modelcontextprotocol/server";
import { McpRegistry } from "./core-registry.js";
import { registerOperations, type KernelOperations } from "./kernel-operations.js";

export function createMcpServer(options: KernelOperations): McpServer {
  const server = new McpServer(
    { name: "dashbear-research-kernel", version: "0.2.0" },
    { maxToolInputElements: 10_000 },
  );

  const registry = new McpRegistry(server);
  registerOperations(registry, options);
  options.pluginHost?.registerMcpTools(server, options.caller);
  return server;
}
