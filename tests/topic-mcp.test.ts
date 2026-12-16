import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  connectTestClient,
  structuredContent,
  startTestKernel,
  TOKEN_OUTSIDE,
  type TestKernel,
} from "./helpers.js";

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

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

describe("topic MCP tools", () => {
  it("rejects unauthenticated HTTP requests before MCP dispatch", async () => {
    kernel = await startTestKernel();
    expect(await fs.stat(path.join(kernel.tempRoot, "README.md"))).toBeTruthy();
    const response = await fetch(kernel.running.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
    expect(await response.text()).toContain("AUTH_REQUIRED");
  });

  it("records MCP wire request and response pairs", async () => {
    kernel = await startTestKernel();
    await kernel.client.listTools();
    const deadline = Date.now() + 2_000;
    let records: Array<{
      method: string;
      status: number;
      requestBody: string;
      responseBody: string;
    }> = [];
    while (Date.now() < deadline) {
      try {
        const text = await fs.readFile(kernel.config.wireLogPath, "utf8");
        records = text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
        if (records.some(record => record.requestBody.includes("tools/list"))) break;
      } catch {
        // The asynchronous wire sink may not have emitted yet.
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    expect(records.some(record =>
      record.method === "POST" &&
      record.status === 200 &&
      record.requestBody.includes("tools/list") &&
      record.responseBody.includes("research_get_topic"))).toBe(true);
  });

  it("advertises the topic and research workflow tools", async () => {
    kernel = await startTestKernel();
    const { tools } = await kernel.client.listTools();
    expect(tools).toHaveLength(15);
    expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining(["research_get_topic", "research_list_topics"]));
    expect(tools.map(tool => tool.name)).not.toContain("research_create_topic");
    const documented = (await fs.readdir(path.resolve("docs/MCP接口")))
      .filter(name => /^research_.*\.md$/.test(name))
      .map(name => path.basename(name, ".md"))
      .sort();
    expect(tools.map(tool => tool.name).sort()).toEqual(documented);
  });

  it("accepts a blank title and goal, defaulting the title to the workspace folder", async () => {
    kernel = await startTestKernel();
    const created = structuredContent<{ topic: TopicView }>(
      await kernel.client.invoke({
        name: "research_create_topic",
        arguments: {
          workspaceRoot: kernel.workspaceA,
          idempotencyKey: "mcp-create-blank-0001",
        },
      }),
    );
    expect(created.topic.title).toBe(path.basename(await fs.realpath(kernel.workspaceA)));
    expect(created.topic.goal).toBe("");
  });

  it("opens a partially registered workspace without overwriting it, and permits clearing its goal", async () => {
    kernel = await startTestKernel();
    const client = kernel.client;
    const workspaceRoot = kernel.workspaceA;
    const create = async (key: string, title: string, goal: string) =>
      structuredContent<{ topic: TopicView; reused: boolean }>(await client.invoke({
        name: "research_create_topic",
        arguments: { title, goal, workspaceRoot, idempotencyKey: key, reuseExisting: true },
      }));
    const first = await create("topic-initial-01", "原课题", "111");
    expect(first.reused).toBe(false);
    const auth = path.join(workspaceRoot, ".dashbear", "topic-auth.json");
    await fs.writeFile(auth, JSON.stringify({ status: "revoked", topicId: "old" }));
    const opened = await create("topic-retry-02", "", "");
    expect(opened.reused).toBe(true);
    expect(opened.topic).toEqual(first.topic);
    expect(JSON.parse(await fs.readFile(auth, "utf8"))).toMatchObject({ topicId: first.topic.id, status: "active" });
    const cleared = structuredContent<{ topic: TopicView }>(await client.invoke({
      name: "research_update_topic",
      arguments: { topicId: first.topic.id, expectedVersion: first.topic.version, patch: { goal: "" } },
    }));
    expect(cleared.topic).toMatchObject({ id: first.topic.id, goal: "", version: 2 });
    expect((await create("topic-initial-01", "原课题", "111")).topic).toEqual(cleared.topic);
  });

  it("runs the create/get/list/update flow and records traces", async () => {
    kernel = await startTestKernel();
    const created = structuredContent<{ topic: TopicView }>(
      await kernel.client.invoke({
        name: "research_create_topic",
        arguments: {
          title: "MCP 课题",
          goal: "验证课题 MCP 工具",
          workspaceRoot: kernel.workspaceA,
          preferences: { language: "zh-CN" },
          idempotencyKey: "mcp-create-0001",
        },
      }),
    );
    expect(created.topic.version).toBe(1);
    const authFile = JSON.parse(await fs.readFile(path.join(kernel.workspaceA, ".dashbear", "topic-auth.json"), "utf8")) as { protocol: string; topicId: string; workspaceRoot: string; status: string; managedBy: string };
    expect(authFile).toMatchObject({ protocol: "dashbear-topic-auth/v1", topicId: created.topic.id, workspaceRoot: await fs.realpath(kernel.workspaceA), status: "active", managedBy: "dashbear-research-kernel" });

    const fetched = structuredContent<{ topic: TopicView; cliActions: string[] }>(
      await kernel.client.invoke({
        name: "research_get_topic",
        arguments: { topicId: created.topic.id },
      }),
    );
    expect(fetched.topic.id).toBe(created.topic.id);
    expect(fetched.cliActions).toContain("topic update");

    const listed = structuredContent<{ items: TopicView[] }>(
      await kernel.client.invoke({
        name: "research_list_topics",
        arguments: { limit: 10 },
      }),
    );
    expect(listed.items).toHaveLength(1);

    const updated = structuredContent<{ topic: TopicView }>(
      await kernel.client.invoke({
        name: "research_update_topic",
        arguments: {
          topicId: created.topic.id,
          expectedVersion: 1,
          patch: { title: "MCP 课题（已更新）" },
        },
      }),
    );
    expect(updated.topic.version).toBe(2);
    expect(updated.topic.title).toBe("MCP 课题（已更新）");

    const stale = await kernel.client.invoke({
      name: "research_update_topic",
      arguments: {
        topicId: created.topic.id,
        expectedVersion: 1,
        patch: { goal: "冲突更新" },
      },
    });
    expect(stale.isError).toBe(true);

    expect(kernel.traceSink.records).toHaveLength(5);
    const createTrace = kernel.traceSink.records[0]!;
    expect(createTrace.tool).toBe("research_create_topic");
    expect(createTrace.status).toBe("ok");
    expect(createTrace.steps.map(step => step.name)).toContain("write_audit");
    expect(createTrace.output).toBeTruthy();
  });

  it("shares registered topics across authenticated callers", async () => {
    kernel = await startTestKernel();
    const created = structuredContent<{ topic: TopicView }>(
      await kernel.client.invoke({
        name: "research_create_topic",
        arguments: {
          title: "多客户端课题",
          goal: "验证跨客户端读取",
          workspaceRoot: kernel.workspaceA,
          preferences: {},
          idempotencyKey: "mcp-scope-0001",
        },
      }),
    );

    const outsider = await connectTestClient(kernel.running.endpoint, TOKEN_OUTSIDE);
    try {
      const result = await outsider.invoke({
        name: "research_get_topic",
        arguments: { topicId: created.topic.id },
      });
      expect(structuredContent<{ topic: TopicView }>(result).topic.id).toBe(created.topic.id);
    } finally {
      await outsider.close();
    }
  });

  it("deletes topic registration while preserving workspace files", async () => {
    kernel = await startTestKernel();
    const created = structuredContent<{ topic: TopicView }>(
      await kernel.client.invoke({
        name: "research_create_topic",
        arguments: {
          title: "待删除课题",
          goal: "验证管理台删除课题",
          workspaceRoot: kernel.workspaceA,
          preferences: {},
          idempotencyKey: "mcp-delete-topic-0001",
        },
      }),
    );
    await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: created.topic.id,
        runType: "daily",
        title: "删除课题前的 Run",
        goal: "验证 Run 元数据随课题登记清理",
        workspaceMode: "none",
        idempotencyKey: "delete-topic-run-0001",
        acceptance: ["Run 元数据随课题登记清理"],
      },
    });
    await fs.writeFile(path.join(kernel.workspaceA, "keep.txt"), "preserve\n", "utf8");
    const deleted = structuredContent<{
      topicId: string;
      workspaceFilesPreserved: boolean;
    }>(await kernel.client.invoke({
      name: "research_delete_topic",
      arguments: {
        topicId: created.topic.id,
        expectedVersion: created.topic.version,
        confirmTopicId: created.topic.id,
        reason: "管理台删除测试",
      },
    }));
    expect(deleted.topicId).toBe(created.topic.id);
    expect(deleted.workspaceFilesPreserved).toBe(true);
    expect(await fs.readFile(path.join(kernel.workspaceA, "keep.txt"), "utf8")).toBe("preserve\n");
    const missing = await kernel.client.invoke({
      name: "research_get_topic",
      arguments: { topicId: created.topic.id },
    });
    expect(missing.isError).toBe(true);
  });
});
