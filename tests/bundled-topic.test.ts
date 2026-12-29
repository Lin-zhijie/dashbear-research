import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBundledTopic } from "../src/application/bundled-topic.js";
import { GitService } from "../src/application/git-service.js";
import { git } from "../src/infrastructure/git.js";
import { TopicService } from "../src/application/topic-service.js";
import { TopicRepository } from "../src/storage/topic-repository.js";
import { KernelDatabase } from "../src/storage/database.js";

describe("内置示例课题", () => {
  let db: KernelDatabase;
  let topics: TopicService;
  let repository: TopicRepository;
  let base: string;
  let root: string;
  const caller = { id: "example-test", kind: "user-ui" } as const;
  const trace = { traceId: randomUUID(), step() {} };
  const start = () => registerBundledTopic(topics, repository, base);

  beforeEach(async () => {
    db = await KernelDatabase.open(":memory:");
    db.initialize();
    topics = new TopicService(db);
    repository = new TopicRepository(db.connection);
    base = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-example-"));
    root = path.join(base, "examples", "seed-is-all-you-need");
  });
  afterEach(async () => {
    db.close();
    await fs.rm(base, { recursive: true, force: true });
  });

  async function install() {
    await fs.mkdir(path.join(root, "runs"), { recursive: true });
    await fs.writeFile(path.join(root, "README.md"), "原始报告");
    await fs.writeFile(path.join(root, "topic.json"), JSON.stringify({
      title: "示例", goal: "演示", workspaceRoot: base,
    }));
  }

  async function supplyBundle() {
    await fs.mkdir(root, { recursive: true });
    await fs.copyFile(path.resolve("examples/seed-is-all-you-need/history.bundle"), path.join(root, "history.bundle"));
  }

  it("安装版将内置课题恢复到用户目录，替换安装文件不会覆盖个人改动", async () => {
    await supplyBundle();
    await fs.mkdir(path.join(base, "runtime"));
    await fs.writeFile(path.join(base, "runtime/node.exe"), "");
    vi.stubEnv("DASHBEAR_HOME", path.join(base, "home", ".dashbear"));
    try {
      await start();
      const topic = repository.list({ limit: 2 })[0]!;
      const expected = path.join(base, "home", ".dashbear", "examples", "seed-is-all-you-need");
      expect(topic.workspaceRoot).toBe(expected);
      expect(await fs.readdir(root)).toEqual(["history.bundle"]);
      await fs.writeFile(path.join(expected, "README.md"), "我的研究");
      await start();
      expect(await fs.readFile(path.join(expected, "README.md"), "utf8")).toBe("我的研究");
    } finally { vi.unstubAllEnvs(); }
  });

  it("迁移后保留已登记的旧版示例，不在新目录建立同名空目录", async () => {
    await supplyBundle();
    await fs.mkdir(path.join(base, "runtime"));
    await fs.writeFile(path.join(base, "runtime/node.exe"), "");
    const local = path.join(base, "local");
    const old = path.join(local, "DashBear", "examples", "seed-is-all-you-need");
    const home = path.join(base, "home", ".dashbear");
    await fs.mkdir(old, { recursive: true });
    await topics.createTopic(caller, {
      title: "保留", goal: "", workspaceRoot: old, preferences: {}, idempotencyKey: "manual",
    }, trace);
    vi.stubEnv("LOCALAPPDATA", local);
    vi.stubEnv("DASHBEAR_HOME", home);
    try {
      await start();
      expect(repository.listIds()).toHaveLength(1);
      await expect(fs.stat(path.join(home, "examples"))).rejects.toMatchObject({ code: "ENOENT" });
    } finally { vi.unstubAllEnvs(); }
  });

  it("纯离线包在首次启动恢复六个版本，读回差异，不挂载远端", async () => {
    await supplyBundle();
    await start();
    const topic = repository.list({ limit: 2 })[0]!;
    expect(topic.title).toBe("Seed Is All You Need");
    const service = new GitService(db);
    const history = await service.listCommits(caller, { topicId: topic.id, limit: 10 }, trace);
    expect(history.topics[0]).toMatchObject({ branch: "main", commitCount: 6, uncommittedCount: 0 });
    expect(history.items.map(c => c.subject).reverse()).toEqual([
      "docs(protocol): 预设随机初始化实验的对照条件与选模规则",
      "docs(literature): 梳理随机种子搜索与实验复现的研究依据",
      "feat(training): 实现双月牙分类器与固定预算训练流程",
      "docs(validation): 记录 32 个种子的验证成绩与并列选模结果",
      "feat(evaluation): 核验留出集预测并定位模型分歧样本",
      "feat(replication): 实现跨样本配对重训并绘制复核流程",
    ]);
    const detail = await service.getCommit(caller, { topicId: topic.id, commit: history.items[0]!.commit }, trace);
    expect(detail.patch).toContain("experiment/transfer.mjs");
    expect((await git(root, ["remote"])).stdout).toBe("");
    await git(root, ["fsck", "--strict"]);
    expect((await git(root, ["status", "--porcelain"])).stdout).toBe("");

    await fs.writeFile(path.join(root, "README.md"), "本地修改");
    await fs.writeFile(path.join(root, "history.bundle"), "更新包不得替换已有仓库");
    await start();
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("本地修改");
    topics.deleteTopic(caller, {
      topicId: topic.id, confirmTopicId: topic.id, expectedVersion: topic.version, reason: "移除课题",
    }, trace);
    await start();
    expect(repository.listIds()).toEqual([]);
    expect((await git(root, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("6");
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("本地修改");
  }, 20000);

  it("为原先登记的课题补历史，保留已有文件、删除和本地配置", async () => {
    await install();
    await start();
    const ids = repository.listIds();
    await fs.writeFile(path.join(root, ".gitignore"), "local-only\n");
    await supplyBundle();
    await start();
    expect(repository.listIds()).toEqual(ids);
    expect((await git(root, ["rev-list", "--count", "HEAD"])).stdout.trim()).toBe("6");
    expect(await fs.readFile(path.join(root, ".gitignore"), "utf8")).toBe("local-only\n");
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("原始报告");
    await expect(fs.stat(path.join(root, "experiment"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 15000);

  it("包损坏时不登记，不留下半成品，换回完整文件可重试", async () => {
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, "history.bundle"), "incomplete");
    await expect(start()).rejects.toThrow("history.bundle");
    expect(repository.listIds()).toEqual([]);
    expect(await fs.readdir(root)).toEqual(["history.bundle"]);
    await supplyBundle();
    await start();
    expect(repository.listIds()).toHaveLength(1);
  }, 15000);

  it("已撤销的认证与外部 Git 指针都不能触发解包", async () => {
    await supplyBundle();
    await fs.writeFile(path.join(root, ".git"), "gitdir: ../external");
    await start();
    expect(repository.listIds()).toEqual([]);
    expect(await fs.readdir(root)).toHaveLength(2);
    await fs.unlink(path.join(root, ".git"));
    await fs.mkdir(path.join(root, ".dashbear"));
    await fs.writeFile(path.join(root, ".dashbear", "topic-auth.json"), '{"status":"revoked"}');
    await start();
    expect(repository.listIds()).toEqual([]);
    expect(await fs.readdir(root)).toHaveLength(2);
  });

  it("只登记实际存在的随附目录，保留修改，移除后不复活，仍可手工重新登记", async () => {
    await start();
    expect(repository.listIds()).toHaveLength(0);
    await install();
    await start();
    const topic = repository.list({ limit: 2 })[0]!;
    expect(topic.workspaceRoot).toBe(await fs.realpath(root));
    await fs.writeFile(path.join(root, "README.md"), "我的报告");
    await start();
    expect(repository.listIds()).toEqual([topic.id]);
    topics.deleteTopic(caller, {
      topicId: topic.id, confirmTopicId: topic.id, expectedVersion: topic.version, reason: "移除示例课题",
    }, trace);
    await start();
    expect(repository.listIds()).toHaveLength(0);
    expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("我的报告");
    // 即使重新解压了不含本机认证的资料包，原数据库也记得用户移除过该示例。
    await fs.rename(root, path.join(base, "saved"));
    await install();
    await start();
    expect(repository.listIds()).toHaveLength(0);
    await topics.createTopic(caller, {
      title: "重新添加", goal: "", workspaceRoot: root, preferences: {}, idempotencyKey: "manual",
    }, trace);
    await start();
    expect(repository.list({ limit: 2 }).map(t => t.title)).toEqual(["重新添加"]);
  });

  it("不接管其他内核已签发的工作区", async () => {
    await install();
    await fs.mkdir(path.join(root, ".dashbear"));
    const token = path.join(root, ".dashbear", "topic-auth.json");
    await fs.writeFile(token, "existing");
    await start();
    expect(repository.listIds()).toHaveLength(0);
    expect(await fs.readFile(token, "utf8")).toBe("existing");
  });

  it("不向外部目录联接写入授权", async () => {
    await install();
    const external = path.join(base, "outside");
    await fs.rename(root, external);
    await fs.symlink(external, root, "junction");
    await start();
    expect(repository.listIds()).toHaveLength(0);
    expect(await fs.readdir(external)).not.toContain(".dashbear");
  });

  it("遇到指向其他目录的研究资料时不向其中恢复内容", async () => {
    await supplyBundle();
    const external = path.join(base, "external");
    await fs.mkdir(external);
    await fs.symlink(external, path.join(root, "runs"), "junction");
    await start();
    expect(repository.listIds()).toEqual([]);
    expect(await fs.readdir(external)).toEqual([]);
    expect(await fs.readdir(root)).toHaveLength(2);
  });
});
