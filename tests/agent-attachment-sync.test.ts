import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syncTopicAgentsBlock } from "../src/application/agent-attachment-sync.js";
import type { TopicRecord } from "../src/domain/types.js";

let tempRoot: string | undefined;

afterEach(async () => {
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

async function workspace(): Promise<string> {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-agents-sync-"));
  return tempRoot;
}

function topic(root: string): TopicRecord {
  return {
    id: "top_00000000-0000-4000-8000-000000000000",
    title: "同步测试",
    goal: "验证受管区块不再注入提交约定",
    workspaceRoot: root,
    status: "active",
    version: 1,
    owner: { id: "local-agent", kind: "external-agent" },
    preferences: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    workspaceKey: "test",
  } as unknown as TopicRecord;
}

async function readBlock(root: string): Promise<string> {
  return fs.readFile(path.join(root, "AGENTS.md"), "utf8");
}

describe("受管区块不再注入提交约定", () => {
  it("同步后受管区块不含提交约定小节并附带当前课题 topicId 的 bootstrap 调用", async () => {
    const root = await workspace();
    const record = topic(root);
    await syncTopicAgentsBlock(record);
    const block = await readBlock(root);
    expect(block).toContain("<!-- DASHBEAR:AGENTS:BEGIN version=1 -->");
    expect(block).toContain(`research_get_guidance(category="bootstrap", topicId="${record.id}")`);
    expect(block).not.toContain("{{BOOTSTRAP_CALL}}");
    expect(block).not.toContain("自动提交：");
    expect(block).not.toContain("当前课题的提交约定");
  });

  it("重复同步保持幂等", async () => {
    const root = await workspace();
    const record = topic(root);
    await syncTopicAgentsBlock(record);
    const again = await syncTopicAgentsBlock(record);
    expect(again.changed).toBe(false);
  });
});
