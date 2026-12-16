import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  withOperations, startTestKernel,
  structuredContent,
  TOKEN_A,
} from "../helpers.js";

interface WireRecord {
  sequence: number;
  at: string;
  method: string;
  url: string;
  requestBody: string;
  status: number;
  responseBody: string;
}

interface TopicView {
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  status: "active" | "archived";
  version: number;
  preferences: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  traceId: string;
}

const evidenceDir = process.env.DASHBEAR_ACCEPTANCE_EVIDENCE_DIR
  ? path.resolve(process.env.DASHBEAR_ACCEPTANCE_EVIDENCE_DIR)
  : path.join(os.tmpdir(), "dashbear-topic-mcp-acceptance");
await fs.mkdir(evidenceDir, { recursive: true });

const kernel = await startTestKernel();
const wireRecords: WireRecord[] = [];
let sequence = 0;

function bodyText(body: BodyInit | null | undefined): string {
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return new TextDecoder().decode(body);
  return body === null || body === undefined ? "" : "[streamed body]";
}

const wireFetch = async (
  input: URL | Request | string,
  init?: RequestInit,
): Promise<Response> => {
  const response = await fetch(input, init);
  const clone = response.clone();
  const record: WireRecord = {
    sequence: ++sequence,
    at: new Date().toISOString(),
    method: init?.method ?? (input instanceof Request ? input.method : "GET"),
    url: String(input instanceof Request ? input.url : input),
    requestBody: bodyText(init?.body),
    status: response.status,
    responseBody: await clone.text(),
  };
  wireRecords.push(record);
  return response;
};

const sdkClient = new Client(
  { name: "dashbear-topic-acceptance", version: "0.2.0" },
  { versionNegotiation: { mode: { pin: "2026-07-28" } } },
);
const transport = new StreamableHTTPClientTransport(new URL(kernel.running.endpoint), {
  authProvider: { token: async () => TOKEN_A },
  fetch: wireFetch,
});
await sdkClient.connect(transport);
const acceptanceClient = withOperations(sdkClient, kernel.running.endpoint, TOKEN_A);

try {
  const listedTools = await acceptanceClient.listTools();
  const createArguments = {
    title: "MCP 课题验收",
    goal: "验证课题创建、读取、列表和更新",
    workspaceRoot: kernel.workspaceA,
    preferences: { language: "zh-CN", output: "markdown" },
    idempotencyKey: "acceptance-create-0001",
  };
  const created = structuredContent<{ topic: TopicView }>(
    await acceptanceClient.invoke({
      name: "research_create_topic",
      arguments: createArguments,
    }),
  );
  const replayed = structuredContent<{ topic: TopicView }>(
    await acceptanceClient.invoke({
      name: "research_create_topic",
      arguments: createArguments,
    }),
  );
  const fetched = structuredContent<{ topic: TopicView; allowedActions: string[] }>(
    await acceptanceClient.invoke({
      name: "research_get_topic",
      arguments: { topicId: created.topic.id },
    }),
  );
  const listed = structuredContent<{ items: TopicView[] }>(
    await acceptanceClient.invoke({
      name: "research_list_topics",
      arguments: { limit: 20, status: "active" },
    }),
  );
  const updated = structuredContent<{ topic: TopicView }>(
    await acceptanceClient.invoke({
      name: "research_update_topic",
      arguments: {
        topicId: created.topic.id,
        expectedVersion: 1,
        patch: { title: "MCP 课题验收（已更新）" },
      },
    }),
  );
  const stale = await acceptanceClient.invoke({
    name: "research_update_topic",
    arguments: {
      topicId: created.topic.id,
      expectedVersion: 1,
      patch: { goal: "不应覆盖" },
    },
  });

  const assertions = [
    ["发现课题工具", listedTools.tools.some(tool => tool.name === "research_get_topic")],
    ["发现主干 MCP 工具集", listedTools.tools.length === 15],
    ["幂等重放返回同一课题", created.topic.id === replayed.topic.id],
    ["读取返回同一课题", fetched.topic.id === created.topic.id],
    ["列表包含新课题", listed.items.some(topic => topic.id === created.topic.id)],
    ["更新版本从 1 变为 2", created.topic.version === 1 && updated.topic.version === 2],
    ["旧版本更新被拒绝", stale.isError === true],
    ["调用轨迹包含内部步骤", kernel.traceSink.records.every(record => record.steps.length > 0)],
  ] as const;

  await fs.writeFile(
    path.join(evidenceDir, "mcp-wire.ndjson"),
    `${wireRecords.map(record => JSON.stringify(record)).join("\n")}\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(evidenceDir, "application-trace.ndjson"),
    `${kernel.traceSink.records.map(record => JSON.stringify(record)).join("\n")}\n`,
    "utf8",
  );
  await fs.writeFile(
    path.join(evidenceDir, "acceptance-summary.md"),
    [
      "# 课题 MCP 验收结果",
      "",
      `执行时间：${new Date().toISOString()}`,
      "",
      "## 断言",
      "",
      ...assertions.map(([name, result]) => `- ${name}：${String(result)}`),
      "",
      "## 调用轨迹",
      "",
      `- MCP wire 记录：${wireRecords.length} 条`,
      `- 工具应用轨迹：${kernel.traceSink.records.length} 条`,
      "",
      "## 说明",
      "",
      "wire 记录捕获客户端与服务端之间的 JSON-RPC HTTP 交换；application trace 记录工具内部鉴权、幂等、路径检查、事务和审计步骤。",
      "",
    ].join("\n"),
    "utf8",
  );

  console.log(JSON.stringify({ listedTools, assertions }, null, 2));
  if (assertions.some(([, result]) => result !== true) || listedTools.tools.length !== 15) {
    process.exitCode = 1;
  }
} finally {
  await acceptanceClient.close().catch(() => undefined);
  await kernel.close();
}
