import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

const req = createRequire(import.meta.url);
const { Host } = req("../desktop/lib/chat/host.cjs");
const { creatorContextBlock, validateCreateTopicArgs } = req("../desktop/lib/chat/topic-creator.cjs");

describe("AI 建课题会话绑定的创建方式与位置", () => {
  let dir: string;
  let folderPath: string;
  let host: any;
  const create = vi.fn(async ({ title, workspaceRoot }: { title: string; workspaceRoot: string }) => ({
    topic: { id: "top_test", title, workspaceRoot },
  }));

  beforeEach(() => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), "creator-target-")));
    folderPath = join(dir, "projects");
    mkdirSync(folderPath);
    create.mockClear();
    host = new Host(dir, undefined, undefined, undefined, undefined, create);
    clearTimeout(host.warmTimer);
    host.listProvidersCached = vi.fn().mockResolvedValue([{ provider: "codex", available: true }]);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  async function open(folderMode = "child", subfolderName = "") {
    const inspection = { exists: true, sampleEntries: [{ name: "private.txt" }] };
    const creatorContext = { folderPath, folderMode, subfolderName, inspection };
    const draft = await host.call("openTopicCreator", { creatorContext }, folderPath);
    return host.j.session(draft);
  }

  function update(s: any, patch: object, cwd?: string) {
    const creatorContext = { ...s.creatorContext, ...patch };
    return host.call("updateTopicCreatorContext", { topicId: s.topicId, sessionId: s.sessionId, creatorContext }, cwd);
  }

  function execute(s: any, workspaceRoot: string, createDirectory = true) {
    return host.executeCreateTopic(s, validateCreateTopicArgs({ title: "测试", workspaceRoot, createDirectory }));
  }

  it("从零开始不展示同级项目，打开、修改名字、退出都不创建目录", async () => {
    const s = await open();
    expect(s.cwd).toBe(folderPath);
    expect(s.creatorContext.inspection).toBeUndefined();
    const block = creatorContextBlock(s.creatorContext);
    expect(block).not.toContain("private.txt");
    expect(block).toContain("不得浏览同级项目");
    expect(block).toContain("手工创建文件夹");
    await update(s, { subfolderName: "draft" }, folderPath);
    expect(readdirSync(folderPath)).toEqual([]);
    await host.call("discardTopicCreator", s);
    await expect(execute(s, join(folderPath, "draft"))).rejects.toThrow(/已结束/);
    expect(readdirSync(folderPath)).toEqual([]);
    expect(existsSync(join(dir, "topic-creator"))).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("目录失效时打开、更新与创建都不能回退或重建", async () => {
    const s = await open();
    rmSync(folderPath, { recursive: true });
    await expect(open()).rejects.toThrow();
    await expect(host.call("openTopicCreator", { creatorContext: s.creatorContext })).rejects.toThrow();
    await expect(update(s, { subfolderName: "new" })).rejects.toThrow();
    await expect(execute(s, join(folderPath, "new"))).rejects.toThrow();
    expect(s.creatorContext.subfolderName).toBe("");
    expect(existsSync(folderPath)).toBe(false);
    expect(existsSync(join(dir, "topic-creator"))).toBe(false);
    expect(create).not.toHaveBeenCalled();
  });

  it("已有项目保留体检信息，只能登记所选目录本身", async () => {
    const s = await open("current");
    expect(creatorContextBlock(s.creatorContext)).toContain("private.txt");
    await expect(execute(s, folderPath)).rejects.toThrow();
    await expect(execute(s, join(folderPath, "nested"), false)).rejects.toThrow();
    await expect(execute(s, dir, false)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    await execute(s, folderPath + sep, false);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      selectedFolder: folderPath, workspaceRoot: folderPath, createDirectory: false,
    }));
  });

  it("只允许更新子目录名，严格按更新后的名字在父目录下新建一级", async () => {
    const s = await open("child", "old");
    await expect(update(s, { folderMode: "current" }, folderPath)).rejects.toThrow();
    await expect(update(s, { folderMode: "unset" })).rejects.toThrow();
    await expect(update(s, { folderPath: dir }, dir)).rejects.toThrow();
    await expect(update(s, { folderPath: dir }, folderPath)).rejects.toThrow();
    await expect(update(s, { subfolderName: "../outside" }, folderPath)).rejects.toThrow();
    await update(s, { subfolderName: "new" }, folderPath);
    const target = join(folderPath, "new");
    await expect(execute(s, target, false)).rejects.toThrow();
    for (const wrong of [folderPath, join(dir, "new"), join(folderPath, "old"), join(target, "new")]) {
      await expect(execute(s, wrong)).rejects.toThrow();
    }
    expect(create).not.toHaveBeenCalled();
    await execute(s, target + sep);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      selectedFolder: folderPath, workspaceRoot: target, createDirectory: true,
    }));
  });

  it("失败后可重试，执行中与晋升后都不能重复创建，退出不删除已晋升会话", async () => {
    const s = await open();
    const target = join(folderPath, "ai-name");
    create.mockRejectedValueOnce(Error("已存在"));
    await expect(execute(s, target)).rejects.toThrow("已存在");
    const pending = execute(s, target);
    const duplicate = execute(s, target);
    const discard = host.call("discardTopicCreator", { topicId: s.topicId, sessionId: s.sessionId });
    await expect(duplicate).rejects.toThrow(/正在创建/);
    await Promise.all([pending, discard]);
    await expect(execute(s, target)).rejects.toThrow(/已结束/);
    expect(host.j.session({ topicId: "top_test", sessionId: s.sessionId })).toBe(s);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("兼容未选择模式的旧会话，不附加内部目录字段", async () => {
    const s = await open("unset");
    expect(() => validateCreateTopicArgs({ title: "测试", workspaceRoot: dir, selectedFolder: dir })).toThrow();
    await execute(s, join(dir, "legacy"));
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("selectedFolder");
  });
});
