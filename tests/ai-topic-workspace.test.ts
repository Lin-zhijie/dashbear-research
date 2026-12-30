import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TopicService } from "../src/application/topic-service.js";
import { KernelDatabase } from "../src/storage/database.js";

const { registerAiWorkspace } = createRequire(import.meta.url)("../desktop/lib/ai-topic-workspace.cjs");

describe("AI 课题文件夹的实际创建时机", () => {
  let parent: string;
  let workspaceRoot: string;
  beforeEach(async () => {
    parent = await realpath(await mkdtemp(join(tmpdir(), "new-topic-")));
    workspaceRoot = join(parent, "project");
  });
  afterEach(() => rm(parent, { recursive: true, force: true }));

  const scratch = () => ({ workspaceRoot, selectedFolder: parent, createDirectory: true, title: "测试" });

  it("只在内核登记时创建一层空目录，成功后再初始化说明文件", async () => {
    const db = await KernelDatabase.open(":memory:");
    db.initialize();
    const topics = new TopicService(db);
    const register = vi.fn(async (root: string) => {
      expect(root).toBe(workspaceRoot);
      expect(await readdir(root)).toEqual([]);
      return topics.createTopic(
        { id: "creator-test", kind: "user-ui" },
        { title: "测试", goal: "", workspaceRoot: root, preferences: {}, idempotencyKey: "test-creator" },
        { traceId: "creator-test", step() {} },
      );
    });
    try {
      expect(await readdir(parent)).toEqual([]);
      const created = await registerAiWorkspace(scratch(), parent, register);
      expect(created).toMatchObject({ createdDirectory: true, createdReadme: true });
      const auth = JSON.parse(await readFile(join(workspaceRoot, ".dashbear", "topic-auth.json"), "utf8"));
      expect(auth.topicId).toBe(created.topic.id);
      expect(await readFile(join(workspaceRoot, "README.md"), "utf8")).toContain("# 测试");
      await expect(registerAiWorkspace(scratch(), parent, register)).rejects.toThrow(/占用/);
      expect(register).toHaveBeenCalledOnce();
    } finally {
      db.close();
    }
  });

  it("重名即停止，不把已有项目接管为新课题，也不留下 README", async () => {
    const register = vi.fn();
    await mkdir(workspaceRoot);
    await expect(registerAiWorkspace(scratch(), null, register)).rejects.toThrow(/占用/);
    expect(register).not.toHaveBeenCalled();
    expect(await readdir(workspaceRoot)).toEqual([]);
  });

  it("登记失败只回收本次创建的空目录，保留并行写入的文件", async () => {
    await expect(registerAiWorkspace(scratch(), null, async () => { throw Error("登记失败"); })).rejects.toThrow("登记失败");
    expect(await readdir(parent)).toEqual([]);
    await expect(registerAiWorkspace(scratch(), null, async (root: string) => {
      await writeFile(join(root, "notes.md"), "保留");
      throw Error("超时");
    })).rejects.toThrow("超时");
    expect(await readdir(workspaceRoot)).toEqual(["notes.md"]);
  });

  it("已有项目直接登记，不覆盖文件，也不在失败时移除原目录", async () => {
    await mkdir(workspaceRoot);
    const existing = { workspaceRoot, selectedFolder: workspaceRoot, createDirectory: false };
    await expect(registerAiWorkspace(existing, null, async () => { throw Error("失败"); })).rejects.toThrow();
    const readme = join(workspaceRoot, "README.md");
    await writeFile(readme, "原来的内容");
    const result = await registerAiWorkspace(existing, null, async () => ({ topic: { id: "top_2" } }));
    expect(result).toMatchObject({ createdDirectory: false, createdReadme: false });
    expect(await readFile(readme, "utf8")).toBe("原来的内容");
    expect(await readdir(workspaceRoot)).toEqual(["README.md"]);
  });

  it("存放位置失效、错绑或开发版越界时不创建目录", async () => {
    const register = vi.fn();
    await expect(registerAiWorkspace({ ...scratch(), workspaceRoot: join(workspaceRoot, "sub") }, null, register)).rejects.toThrow();
    await expect(registerAiWorkspace({ ...scratch(), selectedFolder: tmpdir() }, null, register)).rejects.toThrow();
    await expect(registerAiWorkspace(scratch(), join(parent, "dev"), register)).rejects.toThrow();
    expect(register).not.toHaveBeenCalled();
    expect(await readdir(parent)).toEqual([]);
  });
});
