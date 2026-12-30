import { createServer, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  createMcpHandler,
  type AuthInfo,
} from "@modelcontextprotocol/server";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import type { RunCleanup } from "../application/run-cleanup.js";
import type { RunSettings } from "../application/run-settings.js";
import type { GuidanceService } from "../application/guidance-service.js";
import type { PatchService } from "../application/patch-service.js";
import type { PluginHost } from "../application/plugin-host.js";
import type { RunProgressService } from "../application/run-progress-service.js";
import type { RunGovernanceService } from "../application/run-governance-service.js";
import type { RunService } from "../application/run-service.js";
import type { TopicHandoffService } from "../application/topic-handoff-service.js";
import type { TopicService } from "../application/topic-service.js";
import type { WorkspaceService } from "../application/workspace-service.js";
import type { TraceSink } from "../audit/trace.js";
import type { TopicRecord } from "../domain/types.js";
import { JsonlWireSink } from "../audit/wire-trace.js";
import type { KernelConfig } from "../config.js";
import { normalizeResearchError } from "../errors/research-error.js";
import {
  authenticateRequest,
  callerFromAuthInfo,
  type AuthenticatedRequest,
} from "../policy/auth.js";
import { handleCommand, desktopRuns } from "./command-http.js";
import { guidanceWrites } from "./core-commands.js";
import { createMcpServer } from "./mcp-server.js";

export interface RunningKernelServer {
  server: Server;
  endpoint: string;
  port: number;
  close(): Promise<void>;
}

function jsonError(response: ServerResponse, status: number, code: string, message: string): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "www-authenticate": "Bearer",
  });
  response.end(JSON.stringify({ error: { code, message } }));
}

export async function startKernelServer(options: {
  config: KernelConfig;
  topicService: TopicService;
  workspaceService: WorkspaceService;
  runService: RunService;
  guidanceService: GuidanceService;
  topicHandoffService: TopicHandoffService;
  runProgressService: RunProgressService;
  runGovernanceService: RunGovernanceService;
  patchService: PatchService;
  cleanup?: RunCleanup;
  loadSettings?: () => Promise<RunSettings>;
  pluginHost?: PluginHost;
  l1?: import("../application/agent-attachment-sync.js").L1Service;
  /** 每个 MCP 请求装配工具面前调用一次（插件路径热拔插）；返回 true 表示工具面已变化，需要通知订阅方。 */
  beforeMcpRequest?: () => Promise<boolean>;
  traceSink: TraceSink;
  onTopicCreated?: (topic: TopicRecord) => void | Promise<void>;
}): Promise<RunningKernelServer> {
  const {
    config,
    topicService,
    workspaceService,
    runService,
    guidanceService,
    topicHandoffService,
    runProgressService,
    runGovernanceService,
    patchService,
    pluginHost,
    beforeMcpRequest,
    traceSink,
    onTopicCreated,
  } = options;
  // 工具面变化通知：handler 创建完成后才能发布，先用占位函数承接工厂里的调用。
  let notifyToolsChanged: () => void = () => undefined;
  const handler = createMcpHandler(
    async ({ authInfo }) => {
      if (beforeMcpRequest) {
        try {
          // 插件路径热拔插：先按最新配置装配工具面，再为本次请求注册工具。
          if (await beforeMcpRequest()) notifyToolsChanged();
        } catch (error) {
          // 热拔插失败只记录，当前请求继续使用已装配的工具面。
          console.error("Failed to refresh plugin surface before MCP request", error);
        }
      }
      return createMcpServer({
        caller: callerFromAuthInfo(authInfo),
        topicService,
        workspaceService,
        runService,
        guidanceService,
        topicHandoffService,
        runProgressService,
        runGovernanceService,
        patchService,
        ...(options.cleanup && { cleanup: options.cleanup }),
        ...(options.loadSettings && { loadSettings: options.loadSettings }),
        ...(pluginHost ? { pluginHost, coreOnly: !!authInfo?.extra?.coreOnly } : {}),
        traceSink,
        ...(onTopicCreated ? { onTopicCreated } : {}),
      });
    },
    {
      // 分发给不同 Agent 时保留 SDK 的旧协议适配；新旧请求共用身份和工具工厂。
      // 不固定客户端版本，由 SDK 协商其实际实现的版本，未知版本仍遵循协议校验。
      legacy: "stateless",
      responseMode: "auto",
      maxRequestBodySize: 1_048_576,
    },
  );
  // 工具面变化后向打开 subscriptions/listen 的客户端广播 notifications/tools/list_changed；没有订阅时是空操作。
  notifyToolsChanged = () => {
    handler.notify.toolsChanged();
  };

  const adapt = (target: typeof handler) => toNodeHandler(target, {
    maxRequestBodySize: 1_048_576,
    onerror: error => console.error("MCP HTTP adapter error", error),
  });
  const nodeHandler = adapt(handler);
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();
  const wireSink = new JsonlWireSink(config.wireLogPath);

  const server = createServer((request, response) => {
    if (!validateHost(request, response) || !validateOrigin(request, response)) return;
    if (request.url !== "/mcp" && request.url !== "/cli" && request.url !== "/desktop/agent" && request.url !== "/desktop/operation" && !desktopRuns.has(request.url ?? "") && !guidanceWrites.has(request.url ?? "")) {
      jsonError(response, 404, "NOT_FOUND", "Unknown endpoint");
      return;
    }

    let authInfo: AuthInfo;
    try {
      authInfo = authenticateRequest(request, config);
    } catch (error) {
      const normalized = normalizeResearchError(error);
      jsonError(response, 401, normalized.code, normalized.message);
      return;
    }

    // The SDK adapter treats this pass-through field as verified authInfo.
    // 工作台 Bot 只缩小本次请求的工具集合。凭证、调用身份与外部默认工具面保持不变。
    if (request.url === "/mcp" && request.headers["x-dashbear-tools"] === "core") {
      authInfo.extra = { ...authInfo.extra, coreOnly: true };
      response.setHeader("x-dashbear-tools", "core");
    }
    (request as AuthenticatedRequest).auth = authInfo;
    const startedAt = Date.now();
    // L1 管理请求可能包含课题专属约定，不将正文复制进传输日志。
    const privateDocument = desktopRuns.has(request.url ?? "") || request.url === "/desktop/guidance/l1" || request.url === "/desktop/agent" || request.url === "/desktop/operation";
    const requestChunks: Buffer[] = [];
    let requestBytes = 0;
    request.on("data", chunk => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      requestBytes += buffer.byteLength;
      if (!privateDocument && requestBytes <= 1_048_576) requestChunks.push(buffer);
    });
    const responseChunks: Buffer[] = [];
    let responseBytes = 0;
    let statusCode = response.statusCode;
    const originalWriteHead = response.writeHead;
    const originalWrite = response.write;
    const originalEnd = response.end;
    response.writeHead = function (this: ServerResponse, ...args: any[]) {
      const first = args[0];
      if (typeof first === "number") statusCode = first;
      return originalWriteHead.apply(this, args as [number]) as ServerResponse;
    } as typeof response.writeHead;
    response.write = function (this: ServerResponse, ...args: any[]) {
      const chunk = args[0];
      const buffer = typeof chunk === "string"
        ? Buffer.from(chunk, typeof args[1] === "string" ? args[1] as BufferEncoding : "utf8")
        : Buffer.from(chunk);
      responseBytes += buffer.byteLength;
      if (!privateDocument && responseBytes <= 1_048_576) responseChunks.push(buffer);
      return (originalWrite as (...writeArgs: any[]) => boolean).apply(this, args);
    } as typeof response.write;
    response.end = function (this: ServerResponse, ...args: any[]) {
      const chunk = args[0];
      if (chunk !== undefined && typeof chunk !== "function") {
        const buffer = typeof chunk === "string"
          ? Buffer.from(chunk, typeof args[1] === "string" ? args[1] as BufferEncoding : "utf8")
          : Buffer.from(chunk);
        responseBytes += buffer.byteLength;
        if (!privateDocument && responseBytes <= 1_048_576) responseChunks.push(buffer);
      }
      return (originalEnd as (...endArgs: any[]) => ServerResponse).apply(this, args);
    } as typeof response.end;
    response.once("finish", () => {
      void wireSink.write({
        wireId: randomUUID(),
        at: new Date().toISOString(),
        method: request.method ?? "UNKNOWN",
        url: request.url ?? "/mcp",
        status: statusCode,
        durationMs: Date.now() - startedAt,
        requestBody: Buffer.concat(requestChunks).toString("utf8"),
        responseBody: Buffer.concat(responseChunks).toString("utf8"),
      }).catch(error => console.error("Failed to write MCP wire trace", error));
    });
    if (request.url !== "/mcp") {
      void handleCommand(request, response, { ...options, caller: callerFromAuthInfo(authInfo) }).catch(error => {
        console.error("Kernel command failed", error);
        if (!response.headersSent) jsonError(response, 500, "COMMAND_FAILED", "无法确认操作结果");
      });
      return;
    }
    void nodeHandler(
      request as unknown as Parameters<typeof nodeHandler>[0],
      response as unknown as Parameters<typeof nodeHandler>[1],
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await handler.close();
    throw new Error("Kernel server did not bind to a TCP port");
  }

  return {
    server,
    endpoint: `http://${config.host}:${address.port}/mcp`,
    port: address.port,
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close(error => (error === undefined ? resolve() : reject(error)));
      });
      await handler.close();
      try {
        await wireSink.flush();
      } catch (error) {
        // 最后一次轨迹写入失败应被观察，但不能阻止内核进程完成关闭。
        console.error("Failed to flush MCP wire trace during shutdown", error);
      }
    },
  };
}
