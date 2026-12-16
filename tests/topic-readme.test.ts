import { promises as fs } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

interface TopicReadmeState {
  workspaceRoot: string;
  targetPath: string;
  exists: boolean;
  content: string;
  hash: string | null;
  size: number;
  modifiedAt: string | null;
  maxContentChars: number;
}

interface TopicReadmeModule {
  MAX_CONTENT_CHARS: number;
  readTopicReadme(workspaceRoot: string): Promise<TopicReadmeState>;
  topicReadmePath(workspaceRoot: string): string;
  writeTopicReadme(
    workspaceRoot: string,
    input: { content?: string; expectedHash: string | null },
  ): Promise<TopicReadmeState>;
}

const require = createRequire(import.meta.url);
const topicReadme = require("../desktop/lib/topic-readme.cjs") as TopicReadmeModule;
let tempRoot: string | undefined;

afterEach(async () => {
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  tempRoot = undefined;
});

async function workspace(): Promise<string> {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-topic-readme-"));
  return tempRoot;
}

describe("topic README.md", () => {
  it("读取不存在的 README.md，不创建文件", async () => {
    const root = await workspace();
    const canonicalRoot = await fs.realpath(root);
    const state = await topicReadme.readTopicReadme(root);
    expect(state.exists).toBe(false);
    expect(state.content).toBe("");
    expect(state.hash).toBeNull();
    expect(state.workspaceRoot).toBe(canonicalRoot);
    expect(state.targetPath).toBe(path.join(canonicalRoot, "README.md"));
    await expect(fs.readFile(path.join(root, "README.md"), "utf8")).rejects.toThrow();
  });

  it("读取已存在的 README.md 并给出内容哈希", async () => {
    const root = await workspace();
    await fs.writeFile(path.join(root, "README.md"), "# 课题\n\n说明\n", "utf8");
    const state = await topicReadme.readTopicReadme(root);
    expect(state.exists).toBe(true);
    expect(state.content).toBe("# 课题\n\n说明\n");
    expect(state.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(state.size).toBeGreaterThan(0);
  });

  it("文件不存在时保存即创建", async () => {
    const root = await workspace();
    const created = await topicReadme.writeTopicReadme(root, {
      content: "# 新建课题\n",
      expectedHash: null,
    });
    expect(created.exists).toBe(true);
    expect(created.content).toBe("# 新建课题\n");
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("# 新建课题\n");
  });

  it("基线哈希匹配时覆盖写入，哈希随之更新", async () => {
    const root = await workspace();
    const first = await topicReadme.writeTopicReadme(root, { content: "v1\n", expectedHash: null });
    const second = await topicReadme.writeTopicReadme(root, {
      content: "v2\n",
      expectedHash: first.hash,
    });
    expect(second.content).toBe("v2\n");
    expect(second.hash).not.toBe(first.hash);
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("v2\n");
  });

  it("文件被外部修改后保存被拒绝，磁盘内容保持不变", async () => {
    const root = await workspace();
    const first = await topicReadme.writeTopicReadme(root, { content: "v1\n", expectedHash: null });
    await fs.writeFile(path.join(root, "README.md"), "外部改动\n", "utf8");
    await expect(
      topicReadme.writeTopicReadme(root, { content: "v2\n", expectedHash: first.hash }),
    ).rejects.toThrow(/已在其他位置修改/);
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("外部改动\n");
  });

  it("已存在文件却用 null 基线保存会被拒绝", async () => {
    const root = await workspace();
    await fs.writeFile(path.join(root, "README.md"), "已有内容\n", "utf8");
    await expect(
      topicReadme.writeTopicReadme(root, { content: "覆盖\n", expectedHash: null }),
    ).rejects.toThrow(/已在其他位置修改/);
  });

  it("内容相同不重写文件，参数与上限校验生效", async () => {
    const root = await workspace();
    const first = await topicReadme.writeTopicReadme(root, { content: "same\n", expectedHash: null });
    const before = await fs.stat(path.join(root, "README.md"));
    const again = await topicReadme.writeTopicReadme(root, {
      content: "same\n",
      expectedHash: first.hash,
    });
    const after = await fs.stat(path.join(root, "README.md"));
    expect(again.hash).toBe(first.hash);
    expect(after.mtimeMs).toBe(before.mtimeMs);

    await expect(
      topicReadme.writeTopicReadme(root, { expectedHash: first.hash } as never),
    ).rejects.toThrow(/内容必须是字符串/);
    await expect(
      topicReadme.writeTopicReadme(root, { content: "x".repeat(topicReadme.MAX_CONTENT_CHARS + 1), expectedHash: first.hash }),
    ).rejects.toThrow(/不能超过/);
  });

  it("拒绝符号链接、目录与非绝对路径工作区", async () => {
    const root = await workspace();
    await fs.writeFile(path.join(root, "real.md"), "real\n", "utf8");
    let linked = true;
    try {
      await fs.symlink(path.join(root, "real.md"), path.join(root, "README.md"));
    } catch {
      // Windows 未授予符号链接权限时跳过该断言
      linked = false;
    }
    if (linked) {
      await expect(topicReadme.readTopicReadme(root)).rejects.toThrow(/符号链接/);
      await fs.rm(path.join(root, "README.md"), { force: true });
    }

    const dirRoot = await workspace();
    await fs.mkdir(path.join(dirRoot, "README.md"));
    await expect(topicReadme.readTopicReadme(dirRoot)).rejects.toThrow(/必须是普通文件/);

    await expect(topicReadme.readTopicReadme("relative/path")).rejects.toThrow(/绝对路径/);
  });
});
