import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { startTestKernel, TOKEN_A, TOKEN_OUTSIDE, type TestKernel } from "./helpers.js";

const require = createRequire(import.meta.url);
const { probeMcpReadiness } = require("../desktop/lib/mcp-readiness.cjs");
const manager = require("../desktop/lib/mcp-client.cjs");
let kernel: TestKernel | undefined;
let proxy: Server | undefined;
let nextId = 0;

afterEach(async () => {
  if (proxy) {
    proxy.closeAllConnections();
    await new Promise<void>(resolve => proxy!.close(() => resolve()));
    proxy = undefined;
  }
  await kernel?.close();
  kernel = undefined;
});

// 直接构造旧版报文；不使用服务端同版 SDK，防止客户端自动升级掩盖兼容缺陷。
async function rpc(method: string, params?: unknown, options: {
  version?: string; token?: string; notification?: boolean; headers?: Record<string, string>;
} = {}) {
  const id = ++nextId;
  const response = await fetch(kernel!.running.endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.token ?? TOKEN_A}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(options.version ? { "MCP-Protocol-Version": options.version } : {}),
      ...options.headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", ...(!options.notification ? { id } : {}), method, params }),
    signal: AbortSignal.timeout(3_000),
  });
  const text = await response.text();
  const messages = text.startsWith("{") ? [JSON.parse(text)]
    : text.split(/\r?\n/).filter(line => line.startsWith("data:") && line.slice(5).trim())
      .map(line => JSON.parse(line.slice(5)));
  return { status: response.status, headers: response.headers, message: messages.find(item => item.id === id), text };
}

function initialize(version: string) {
  return rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "raw-compatibility-test", version: "1" } });
}

describe("MCP distribution compatibility", () => {
  it.each(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"])(
    "serves independent %s handshake, discovery and bootstrap calls", async version => {
      kernel = await startTestKernel();
      const initialized = await initialize(version);
      expect(initialized.status).toBe(200);
      expect(initialized.message.result.protocolVersion).toBe(version);
      expect(initialized.headers.get("mcp-session-id")).toBeNull();
      const notified = await rpc("notifications/initialized", undefined, { version, notification: true });
      expect(notified.status).toBe(202);
      const listed = await rpc("tools/list", {}, { version });
      expect(listed.status).toBe(200);
      expect(listed.message.result.tools).toHaveLength(15);
      const called = await rpc("tools/call", { name: "research_get_guidance", arguments: { category: "bootstrap" } }, { version });
      expect(called.status).toBe(200);
      expect(called.message.result.isError).not.toBe(true);
      expect(called.message.result.content.some((block: { type: string; text?: string }) =>
        block.type === "text" && block.text?.includes("philosophy"))).toBe(true);
    },
  );

  it.each(["2025-01-01", "2099-01-01"])("negotiates unrecognized initialize version %s instead of rejecting by equality", async requestedVersion => {
    kernel = await startTestKernel();
    const result = await initialize(requestedVersion);
    expect(result.status).toBe(200);
    expect(result.message.result.protocolVersion).toBe("2025-11-25");
    // 协商后必须使用实际返回的版本；不能声称任意未知报文都已实现。
    const invalid = await rpc("tools/list", {}, { version: requestedVersion });
    expect(invalid.status).toBe(400);
    const valid = await rpc("tools/list", {}, { version: result.message.result.protocolVersion });
    expect(valid.status).toBe(200);
  });

  it("supports missing legacy version header and keeps stateless session operations explicit", async () => {
    kernel = await startTestKernel();
    expect((await rpc("tools/list", {})).message.result.tools).toHaveLength(15);
    for (const method of ["GET", "DELETE"]) {
      const response = await fetch(kernel.running.endpoint, {
        method, headers: { Authorization: `Bearer ${TOKEN_A}`, Accept: "text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
      });
      expect(response.status).toBe(405);
      await response.text();
    }
  });

  it("preserves authentication, origin, shared topics and admin-only access on the legacy path", async () => {
    kernel = await startTestKernel();
    expect((await rpc("tools/list", {}, { token: "invalid-token", version: "2025-06-18" })).status).toBe(401);
    expect((await rpc("tools/list", {}, { headers: { Origin: "https://untrusted.example" } })).status).toBe(403);
    const result = await kernel.client.invoke({ name: "research_create_topic", arguments: {
      title: "旧协议隔离验证", goal: "验证调用者权限", workspaceRoot: kernel.workspaceA,
      idempotencyKey: "legacy-scope-test",
    } });
    expect(result.isError).not.toBe(true);
    const topicId = (result.structuredContent as any).topic.id;
    const outside = await rpc("tools/call", { name: "research_get_topic", arguments: { topicId } },
      { version: "2025-06-18", token: TOKEN_OUTSIDE });
    expect(outside.message.result.structuredContent.topic.id).toBe(topicId);
    const admin = await rpc("tools/call", { name: "research_get_guidance", arguments: { category: "admin" } }, { version: "2025-06-18" });
    expect(admin.message.result.isError).toBe(true);
    const malformed = await rpc("tools/call", { name: "research_get_topic", arguments: {} }, { version: "2025-06-18" });
    expect(Boolean(malformed.message.error || malformed.message.result?.isError)).toBe(true);
  });

  it("retains modern discovery/calls and manager automatic negotiation", async () => {
    kernel = await startTestKernel();
    expect((await kernel.client.listTools()).tools).toHaveLength(15);
    expect((await kernel.client.callTool({ name: "research_get_guidance", arguments: { category: "bootstrap" } })).isError).not.toBe(true);
    expect(await manager.listTools(kernel.running.endpoint, TOKEN_A)).toHaveLength(15);
    expect((await manager.callTool(kernel.running.endpoint, TOKEN_A, "research_get_guidance", { category: "bootstrap" })).philosophy).toBeDefined();
  });

  it("lets the manager fall back when an older server does not support modern discovery", async () => {
    kernel = await startTestKernel();
    const methods: string[] = [];
    proxy = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString();
      const message = body ? JSON.parse(body) : {};
      methods.push(message.method);
      if (message.method === "server/discover") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } }));
        return;
      }
      const upstream = await fetch(kernel!.running.endpoint, {
        method: request.method ?? "POST",
        headers: { Authorization: `Bearer ${TOKEN_A}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        ...(request.method === "POST" ? { body } : {}),
      });
      response.writeHead(upstream.status, { "Content-Type": upstream.headers.get("content-type") ?? "application/json" });
      response.end(await upstream.text());
    });
    await new Promise<void>(resolve => proxy!.listen(0, "127.0.0.1", resolve));
    const port = (proxy.address() as { port: number }).port;
    const endpoint = `http://127.0.0.1:${port}/mcp`;
    expect(await manager.listTools(endpoint, TOKEN_A)).toHaveLength(15);
    expect((await manager.callTool(endpoint, TOKEN_A, "research_get_guidance", { category: "bootstrap" })).philosophy).toBeDefined();
    expect(methods).toEqual(expect.arrayContaining(["server/discover", "initialize", "tools/list", "tools/call"]));
  });

  it("checks legacy handshake, tool discovery and an actual call for readiness", async () => {
    kernel = await startTestKernel();
    expect(await probeMcpReadiness(kernel.running.endpoint, TOKEN_A)).toMatchObject({
      ready: true, protocolVersion: "2025-06-18", toolCount: 15, stage: "complete",
    });
    expect(await probeMcpReadiness(kernel.running.endpoint, "invalid-token")).toMatchObject({ ready: false, stage: "initialize" });
  });

  it("reports the failure stage and bounds a stalled readiness probe", async () => {
    proxy = createServer(async (request, response) => {
      for await (const _chunk of request) { /* 读取请求后保留连接，模拟端口存活但协议无响应。 */ }
      void response;
    });
    await new Promise<void>(resolve => proxy!.listen(0, "127.0.0.1", resolve));
    const port = (proxy.address() as { port: number }).port;
    const started = Date.now();
    expect(await probeMcpReadiness(`http://127.0.0.1:${port}/mcp`, TOKEN_A, { timeoutMs: 100 })).toMatchObject({
      ready: false, stage: "initialize", message: "探测超时",
    });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.each(["initialize", "tools/list", "tools/call"])("does not report ready when %s fails", async failedStage => {
    proxy = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const message = JSON.parse(Buffer.concat(chunks).toString());
      if (message.method === "notifications/initialized") {
        response.writeHead(202); response.end(); return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id,
        ...(message.method === failedStage
          ? { error: { code: -32603, message: "simulated failure" } }
          : { result: message.method === "initialize"
            ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fixture", version: "1" } }
            : { tools: [{ name: "research_get_guidance" }] } }),
      }));
    });
    await new Promise<void>(resolve => proxy!.listen(0, "127.0.0.1", resolve));
    const port = (proxy.address() as { port: number }).port;
    expect(await probeMcpReadiness(`http://127.0.0.1:${port}/mcp`, TOKEN_A)).toMatchObject({ ready: false, stage: failedStage });
  });
});
