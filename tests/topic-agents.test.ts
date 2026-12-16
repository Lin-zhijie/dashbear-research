import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

interface TopicAgentsState {
  workspaceRoot: string;
  targetPath: string;
  exists: boolean;
  content: string;
  hash: string | null;
  size: number;
  modifiedAt: string | null;
  managedBlock: string;
  managedBlockInstalled: boolean;
  userContent: string;
}

interface TopicAgentsModule {
  MAX_CONTENT_CHARS: number;
  readTopicAgents(workspaceRoot: string): Promise<TopicAgentsState>;
  topicAgentsPath(workspaceRoot: string): string;
  writeTopicAgents(
    workspaceRoot: string,
    input: { userContent?: string; content?: string; expectedHash: string | null },
  ): Promise<TopicAgentsState>;
}

const require = createRequire(import.meta.url);
const topicAgents = require("../desktop/lib/topic-agents.cjs") as TopicAgentsModule;
const attachments = require("../shared/agent-attachments.cjs") as { BEGIN: string; END: string };
let tempRoot: string | undefined;

afterEach(async () => {
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

async function workspace(): Promise<string> {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-topic-agents-"));
  return tempRoot;
}

describe("topic AGENTS.md", () => {
  it("reads a missing root AGENTS.md", async () => {
    const root = await workspace();
    const canonicalRoot = await fs.realpath(root);
    const state = await topicAgents.readTopicAgents(root);
    expect(state.exists).toBe(false);
    expect(state.content).toBe("");
    expect(state.hash).toBeNull();
    expect(state.userContent).toBe("");
    expect(state.managedBlockInstalled).toBe(false);
    expect(state.managedBlock).toContain(attachments.BEGIN);
    expect(state.workspaceRoot).toBe(canonicalRoot);
    expect(state.targetPath).toBe(path.join(canonicalRoot, "AGENTS.md"));
  });

  it("writes only the user part and composes the kernel managed block", async () => {
    const root = await workspace();
    const firstContent = "# 项目规则\n\n- 使用中文\n";
    const created = await topicAgents.writeTopicAgents(root, {
      userContent: firstContent,
      expectedHash: null,
    });
    expect(created.exists).toBe(true);
    expect(created.userContent).toBe(firstContent);
    expect(created.managedBlockInstalled).toBe(true);
    expect(created.managedBlock.startsWith(attachments.BEGIN)).toBe(true);
    expect(created.managedBlock.endsWith(attachments.END)).toBe(true);
    const onDisk = await fs.readFile(path.join(root, "AGENTS.md"), "utf8");
    expect(onDisk).toBe(created.content);
    expect(onDisk).toContain(firstContent.trimEnd());
    expect(onDisk).toContain(attachments.BEGIN);

    const secondContent = "# 项目规则\n\n- 使用中文\n- 保存前运行测试\n";
    const updated = await topicAgents.writeTopicAgents(root, {
      userContent: secondContent,
      expectedHash: created.hash,
    });
    expect(updated.userContent).toBe(secondContent);
    expect(updated.managedBlock).toBe(created.managedBlock);
    expect(await fs.readFile(path.join(root, "AGENTS.md.dashbear-backup"), "utf8"))
      .toBe(created.content);
  });

  it("rejects a stale hash instead of overwriting external edits", async () => {
    const root = await workspace();
    const created = await topicAgents.writeTopicAgents(root, {
      userContent: "# 初始内容\n",
      expectedHash: null,
    });
    await fs.writeFile(path.join(root, "AGENTS.md"), "# 外部修改\n", "utf8");

    await expect(topicAgents.writeTopicAgents(root, {
      userContent: "# 管理台覆盖\n",
      expectedHash: created.hash,
    })).rejects.toThrow("已在其他位置修改");
    expect(await fs.readFile(path.join(root, "AGENTS.md"), "utf8")).toBe("# 外部修改\n");
  });

  it("rejects oversized content", async () => {
    const root = await workspace();
    await expect(topicAgents.writeTopicAgents(root, {
      userContent: "x".repeat(topicAgents.MAX_CONTENT_CHARS + 1),
      expectedHash: null,
    })).rejects.toThrow("不能超过");
  });

  it("refuses full-file writes and user content carrying managed markers", async () => {
    const root = await workspace();
    await expect(topicAgents.writeTopicAgents(root, {
      content: "# 整份文件\n",
      expectedHash: null,
    })).rejects.toThrow("只接受 userContent");
    await expect(topicAgents.writeTopicAgents(root, {
      userContent: `# 伪造\n\n${attachments.BEGIN}\n伪造区块\n${attachments.END}\n`,
      expectedHash: null,
    })).rejects.toThrow("受管标记");
    expect(await topicAgents.readTopicAgents(root)).toMatchObject({ exists: false });
  });

  it("rewrites a stale managed block from the current template", async () => {
    const root = await workspace();
    const created = await topicAgents.writeTopicAgents(root, {
      userContent: "# 用户部分\n",
      expectedHash: null,
    });
    const stale = `# 用户部分\n\n${attachments.BEGIN}\n旧区块\n${attachments.END}\n`;
    await fs.writeFile(path.join(root, "AGENTS.md"), stale, "utf8");

    const state = await topicAgents.readTopicAgents(root);
    expect(state.managedBlockInstalled).toBe(true);
    expect(state.userContent).toBe("# 用户部分\n");
    expect(state.managedBlock).toContain("旧区块");

    const updated = await topicAgents.writeTopicAgents(root, {
      userContent: "# 用户部分\n\n- 新增一条\n",
      expectedHash: state.hash,
    });
    expect(updated.managedBlock).not.toContain("旧区块");
    expect(updated.managedBlock).toBe(created.managedBlock);
    expect(updated.userContent).toBe("# 用户部分\n\n- 新增一条\n");
  });
});
