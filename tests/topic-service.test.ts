import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  JSONL_RETENTION_LIMIT,
  appendJsonLine,
  compactJsonLines,
} from "../src/audit/jsonl-retention.js";
import { ensureTopicAuthFile } from "../src/application/topic-auth-service.js";
import { startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

function caller(k: TestKernel) {
  return {
    id: "agent-a",
    kind: "external-agent" as const,
  };
}

const noTrace = {
  traceId: "test-trace",
  step() {},
};

describe("TopicService", () => {
  it("creates idempotently and persists the topic", async () => {
    kernel = await startTestKernel();
    const command = {
      title: "  测试课题  ",
      goal: "  验证课题服务  ",
      workspaceRoot: kernel.workspaceA,
      preferences: { language: "zh-CN" },
      idempotencyKey: "create-key-0001",
    };
    const first = (await kernel.service.createTopic(caller(kernel), command, noTrace)).topic;
    const second = (await kernel.service.createTopic(caller(kernel), command, noTrace)).topic;

    expect(second.id).toBe(first.id);
    expect(second.title).toBe("测试课题");
    expect(second.goal).toBe("验证课题服务");
    expect(second.workspaceRoot).toBe(await fs.realpath(kernel.workspaceA));
    expect(second.version).toBe(1);
  });

  it("rejects duplicate workspace and invalid idempotency reuse", async () => {
    kernel = await startTestKernel();
    await kernel.service.createTopic(caller(kernel), {
      title: "课题一",
      goal: "目标一",
      workspaceRoot: kernel.workspaceA,
      preferences: {},
      idempotencyKey: "create-key-0001",
    }, noTrace);

    await expect(kernel.service.createTopic(caller(kernel), {
      title: "课题二",
      goal: "目标二",
      workspaceRoot: kernel.workspaceA,
      preferences: {},
      idempotencyKey: "create-key-0002",
    }, noTrace)).rejects.toMatchObject({ code: "TOPIC_WORKSPACE_CONFLICT" });

    await expect(kernel.service.createTopic(caller(kernel), {
      title: "不同输入",
      goal: "目标一",
      workspaceRoot: kernel.workspaceA,
      preferences: {},
      idempotencyKey: "create-key-0001",
    }, noTrace)).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });

    await expect(kernel.service.createTopic(caller(kernel), {
      title: "相对路径课题",
      goal: "不应创建",
      workspaceRoot: "workspace-a",
      preferences: {},
      idempotencyKey: "create-key-0004",
    }, noTrace)).rejects.toMatchObject({ code: "TOPIC_WORKSPACE_INVALID" });
  });

  it("registers an existing directory anywhere and shares it with every authenticated caller", async () => {
    kernel = await startTestKernel();
    const actor = caller(kernel);
    const input = {
      title: "", goal: "", workspaceRoot: kernel.workspaceB, preferences: {}, idempotencyKey: "create-outside-0001",
    };
    const { topic } = await kernel.service.createTopic(actor, input, noTrace);
    expect(topic.workspaceRoot).toBe(await fs.realpath(kernel.workspaceB));
    expect((await kernel.service.createTopic(actor, input, noTrace)).reused).toBe(true);
    expect(kernel.service.listTopics({ ...actor, id: "peer" }, { limit: 20 }, noTrace).items[0]?.id).toBe(topic.id);
    const other = { ...actor, id: "other" };
    expect(kernel.service.listTopics(other, { limit: 20 }, noTrace).items).toEqual([topic]);
    await expect(kernel.service.createTopic(other, { ...input, reuseExisting: true }, noTrace))
      .resolves.toMatchObject({ reused: true, topic: { id: topic.id } });
    await expect(kernel.service.createTopic(actor, { ...input, workspaceRoot: path.join(kernel.workspaceB, "missing") }, noTrace))
      .rejects.toMatchObject({ code: "TOPIC_WORKSPACE_INVALID" });
  });

  it("updates with optimistic version and lists registered topics", async () => {
    kernel = await startTestKernel();
    const created = (await kernel.service.createTopic(caller(kernel), {
      title: "初始标题",
      goal: "初始目标",
      workspaceRoot: kernel.workspaceA,
      preferences: {},
      idempotencyKey: "create-key-0001",
    }, noTrace)).topic;

    const updated = kernel.service.updateTopic(caller(kernel), {
      topicId: created.id,
      expectedVersion: created.version,
      title: "更新标题",
      preferences: { language: "en" },
    }, noTrace);
    expect(updated.version).toBe(2);
    expect(updated.title).toBe("更新标题");

    try {
      kernel.service.updateTopic(caller(kernel), {
        topicId: created.id,
        expectedVersion: created.version,
        goal: "冲突目标",
      }, noTrace);
      throw new Error("expected a version conflict");
    } catch (error) {
      expect(error).toMatchObject({ code: "TOPIC_VERSION_CONFLICT" });
    }

    const visible = kernel.service.listTopics(caller(kernel), { limit: 20 }, noTrace);
    expect(visible.items.map(item => item.id)).toEqual([created.id]);
  });

  it("deletes a topic registration while preserving the workspace directory", async () => {
    kernel = await startTestKernel();
    const created = (await kernel.service.createTopic(caller(kernel), {
      title: "删除课题登记", goal: "删除登记不影响工作区", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "delete-topic-registration-001",
    }, noTrace)).topic;
    const result = kernel.service.deleteTopic(caller(kernel), {
      topicId: created.id, confirmTopicId: created.id, expectedVersion: created.version, reason: "临时验收结束",
    }, noTrace);
    expect(result.topicId).toBe(created.id);
    expect((await fs.stat(kernel.workspaceA)).isDirectory()).toBe(true);
  });

  it("uses the workspace folder name when the title is blank", async () => {
    kernel = await startTestKernel();
    const created = (await kernel.service.createTopic(caller(kernel), {
      title: "   ", goal: "", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "blank-title-0001",
    }, noTrace)).topic;
    expect(created.title).toBe(path.basename(await fs.realpath(kernel.workspaceA)));
    expect(created.goal).toBe("");
  });

  it("re-registers a deleted topic workspace by rewriting the revoked auth record", async () => {
    kernel = await startTestKernel();
    const first = (await kernel.service.createTopic(caller(kernel), {
      title: "旧课题", goal: "", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "re-register-0001",
    }, noTrace)).topic;
    kernel.service.deleteTopic(caller(kernel), {
      topicId: first.id, confirmTopicId: first.id, expectedVersion: first.version, reason: "重新登记验收",
    }, noTrace);
    const authPath = path.join(kernel.workspaceA, ".dashbear", "topic-auth.json");
    expect(JSON.parse(await fs.readFile(authPath, "utf8"))).toMatchObject({ topicId: first.id, status: "revoked" });

    const second = (await kernel.service.createTopic(caller(kernel), {
      title: "重新登记", goal: "", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "re-register-0002",
    }, noTrace)).topic;
    expect(second.id).not.toBe(first.id);
    expect(JSON.parse(await fs.readFile(authPath, "utf8"))).toMatchObject({
      topicId: second.id, workspaceRoot: await fs.realpath(kernel.workspaceA), status: "active",
    });
  });

  it("rolls back the binding and key when the auth record cannot be written", async () => {
    kernel = await startTestKernel();
    const target = path.join(kernel.workspaceA, ".dashbear", "topic-auth.json");
    await fs.mkdir(target, { recursive: true });
    const command = {
      title: "", goal: "", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "auth-write-failure",
    };
    await expect(kernel.service.createTopic(caller(kernel), command, noTrace)).rejects.toThrow();
    expect(kernel.service.listTopics(caller(kernel), { limit: 10 }, noTrace).items).toEqual([]);
    await fs.rmdir(target);
    const result = await kernel.service.createTopic(caller(kernel), command, noTrace);
    expect(result.reused).toBe(false);
    expect(JSON.parse(await fs.readFile(target, "utf8"))).toMatchObject({ topicId: result.topic.id, status: "active" });
  });

  it("never re-signs a deleted topic when an old request is replayed", async () => {
    kernel = await startTestKernel();
    const command = {
      title: "", goal: "", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "deleted-topic-key", reuseExisting: true,
    };
    const { topic } = await kernel.service.createTopic(caller(kernel), command, noTrace);
    kernel.service.deleteTopic(caller(kernel), {
      topicId: topic.id, confirmTopicId: topic.id, expectedVersion: topic.version, reason: "重新登记验收",
    }, noTrace);
    const current = await kernel.service.createTopic(caller(kernel), {
      ...command, idempotencyKey: "replacement-topic-key",
    }, noTrace);
    await expect(kernel.service.createTopic(caller(kernel), command, noTrace))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const auth = JSON.parse(await fs.readFile(path.join(kernel.workspaceA, ".dashbear", "topic-auth.json"), "utf8"));
    expect(auth).toMatchObject({ topicId: current.topic.id, status: "active" });
  });

  it("repairs stale auth records instead of rejecting the topic", async () => {
    kernel = await startTestKernel();
    const created = (await kernel.service.createTopic(caller(kernel), {
      title: "认证文件修复", goal: "", workspaceRoot: kernel.workspaceA,
      preferences: {}, idempotencyKey: "repair-auth-0001",
    }, noTrace)).topic;
    const authPath = path.join(kernel.workspaceA, ".dashbear", "topic-auth.json");
    const issued = JSON.parse(await fs.readFile(authPath, "utf8")) as Record<string, unknown>;
    const stale: Array<{ label: string; value: unknown }> = [
      { label: "revoked", value: { ...issued, status: "revoked", revokedAt: "2026-01-01T00:00:00.000Z" } },
      { label: "other topic", value: { ...issued, topicId: "top_00000000-0000-0000-0000-000000000000" } },
      { label: "other workspace", value: { ...issued, workspaceRoot: path.join(kernel.workspaceA, "elsewhere") } },
    ];
    for (const entry of stale) {
      await fs.writeFile(authPath, JSON.stringify(entry.value), "utf8");
      const repaired = await ensureTopicAuthFile(created);
      expect(repaired).toMatchObject({
        topicId: created.id, workspaceRoot: await fs.realpath(kernel.workspaceA), status: "active",
      });
    }

    await fs.writeFile(authPath, "{ 不是合法 JSON", "utf8");
    const recovered = await ensureTopicAuthFile(created);
    expect(recovered.status).toBe("active");

    const kept = await ensureTopicAuthFile(created);
    expect(kept.nonce).toBe(recovered.nonce);
  });

  it("keeps only the newest 100 JSONL interaction records", async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-jsonl-retention-"));
    const logPath = path.join(tempRoot, "history.ndjson");
    try {
      await fs.writeFile(
        logPath,
        `${Array.from({ length: 130 }, (_, index) => JSON.stringify({ index })).join("\n")}\n`,
        "utf8",
      );
      await compactJsonLines(logPath);
      const compacted = (await fs.readFile(logPath, "utf8")).trim().split("\n");
      expect(compacted).toHaveLength(JSONL_RETENTION_LIMIT);
      expect(JSON.parse(compacted[0]!)).toEqual({ index: 30 });
      expect(JSON.parse(compacted.at(-1)!)).toEqual({ index: 129 });

      await appendJsonLine(logPath, JSON.stringify({ index: 130 }));
      const appended = (await fs.readFile(logPath, "utf8")).trim().split("\n");
      expect(appended).toHaveLength(JSONL_RETENTION_LIMIT);
      expect(JSON.parse(appended[0]!)).toEqual({ index: 31 });
      expect(JSON.parse(appended.at(-1)!)).toEqual({ index: 130 });
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });
});
