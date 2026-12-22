import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { ArchiveService } from "../src/application/archive-service.js";
import { AutoArchiveService } from "../src/application/auto-archive-service.js";
import { GuidanceService } from "../src/application/guidance-service.js";
import { PatchService } from "../src/application/patch-service.js";
import { RunGovernanceService } from "../src/application/run-governance-service.js";
import { RunProgressService } from "../src/application/run-progress-service.js";
import { RunService } from "../src/application/run-service.js";
import { SuspendService } from "../src/application/suspend-service.js";
import { TopicHandoffService } from "../src/application/topic-handoff-service.js";
import { TopicService } from "../src/application/topic-service.js";
import { WorkspaceService } from "../src/application/workspace-service.js";
import { MemoryTraceSink } from "../src/audit/trace.js";
import { resolveKernelConfig } from "../src/config.js";
import { startKernelServer, type RunningKernelServer } from "../src/protocol/http-server.js";
import { KernelDatabase } from "../src/storage/database.js";
import { connectTestClient, structuredContent, TOKEN_A } from "./helpers.js";

const execFileAsync = promisify(execFile);

interface StandaloneKernel {
  tempRoot: string;
  database: KernelDatabase;
  runGovernanceService: RunGovernanceService;
  running: RunningKernelServer;
  client: Awaited<ReturnType<typeof connectTestClient>>;
  close(): Promise<void>;
}

const activeKernels: StandaloneKernel[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (activeKernels.length > 0) {
    await activeKernels.pop()!.close();
  }
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function startStandaloneKernel(): Promise<StandaloneKernel> {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-sync-kernel-"));
  const config = await resolveKernelConfig({
    host: "127.0.0.1",
    port: 37621,
    databasePath: path.join(tempRoot, "kernel.sqlite3"),
    traceLogPath: path.join(tempRoot, "trace.ndjson"),
    callers: [
      {
        token: TOKEN_A,
        callerId: "sync-agent",
        kind: "external-agent",
      },
    ],
  }, tempRoot);
  const testConfig = { ...config, port: 0 };
  const database = await KernelDatabase.open(testConfig.databasePath);
  database.initialize();
  const topicService = new TopicService(database);
  const traceSink = new MemoryTraceSink();
  const workspaceService = new WorkspaceService(database);
  const runGovernanceService = new RunGovernanceService(database);
  const suspendService = new SuspendService(database, runGovernanceService);
  const patchService = new PatchService(database);
  const archiveService = new ArchiveService(database, workspaceService, runGovernanceService);
  const autoArchiveService = new AutoArchiveService(database, archiveService);
  const runService = new RunService(
    database,
    workspaceService,
    runGovernanceService,
    suspendService,
    "Asia/Shanghai",
    autoArchiveService,
  );
  const guidanceService = new GuidanceService(database);
  await guidanceService.initialize();
  const topicHandoffService = new TopicHandoffService(database);
  const runProgressService = new RunProgressService(database, runGovernanceService.sync);
  const running = await startKernelServer({
    config: testConfig,
    topicService,
    workspaceService,
    runService,
    guidanceService,
    topicHandoffService,
    runProgressService,
    runGovernanceService,
    patchService,
    archiveService,
    traceSink,
    onTopicCreated: async topic => {
      await runGovernanceService.sync.syncTopic(topic);
    },
  });
  const client = await connectTestClient(running.endpoint, TOKEN_A);
  let closed = false;
  const instance: StandaloneKernel = {
    tempRoot,
    database,
    runGovernanceService,
    running,
    client,
    async close() {
      if (closed) return;
      closed = true;
      await client.close().catch(() => undefined);
      await running.close();
      database.close();
      await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    },
  };
  activeKernels.push(instance);
  return instance;
}

async function initGitRepo(root: string): Promise<void> {
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.writeFile(path.join(root, ".gitignore"), "runs/**/tmp/\n.dashbear/topic-auth.json\n", "utf8");
  await fs.writeFile(path.join(root, "README.md"), "# Sync Repo\n", "utf8");
  await fs.writeFile(path.join(root, "src", "main.ts"), "export const v = 1;\n", "utf8");
  await execFileAsync("git", ["init"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "user.email", "sync@example.com"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "user.name", "DashBear Sync"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "core.autocrlf", "false"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["add", "-A"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: root, windowsHide: true });
}

async function gitStatusPorcelain(root: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: root, windowsHide: true });
  return stdout.trim();
}

async function commitAll(root: string, message: string): Promise<void> {
  await execFileAsync("git", ["add", "-A"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["commit", "-m", message], { cwd: root, windowsHide: true });
}

async function writeCompleteRunReadme(runDir: string, title: string, extraRows: string[] = []): Promise<void> {
  await fs.writeFile(path.join(runDir, "README.md"), [
    `# ${title}`,
    "",
    "## 目标",
    "",
    "验证跨端自动发现与工作区只读同步。",
    "",
    "## 范围",
    "",
    "- 跨端同步测试目录。",
    "",
    "## 结果",
    "",
    "已经完成跨端同步测试资产准备与归档完整性验证。",
    "",
    "## 一级资产",
    "",
    "| 资产 | 用途 |",
    "|---|---|",
    "| [contract.json](contract.json) | 契约文件。 |",
    "| [run.json](run.json) | 元数据镜像。 |",
    ...extraRows,
    "",
  ].join("\n"), "utf8");
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("Run 跨端自动发现与工作区只读同步", () => {
  it("注册课题后自动发现全部历史归档与活跃 Run（含旧版无 progress.json），且工作区零改动", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-sync-shared-"));
    tempDirs.push(root);
    const repoA = path.join(root, "machine-a");
    const repoB = path.join(root, "machine-b");
    await fs.mkdir(repoA, { recursive: true });
    await initGitRepo(repoA);

    const kernelA = await startStandaloneKernel();
    const topicA = structuredContent<{ topic: { id: string } }>(await kernelA.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "协作课题 A",
        goal: "验证跨端自动发现",
        workspaceRoot: repoA,
        preferences: {},
        idempotencyKey: `sync-topic-a-${randomUUID()}`,
      },
    })).topic;

    // 1) 在机器 A 创建并归档一个 Run（含 progress.json 与 manifest.json）
    const runArchived = structuredContent<{ run: { id: string; directoryPath: string; version: number } }>(
      await kernelA.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicA.id,
          runType: "explore",
          title: "已归档探索任务",
          goal: "验证跨端可见已归档 Run",
          workspaceMode: "none",
          idempotencyKey: `sync-run-arch-${randomUUID()}`,
          acceptance: ["归档后另一台机器直接可见且完整性 verified"],
        },
      }),
    ).run;
    await writeCompleteRunReadme(runArchived.directoryPath, "已归档探索任务");
    await kernelA.client.invoke({
      name: "research_archive_run",
      arguments: {
        runId: runArchived.id,
        category: "adopted",
        summary: "探索完成并采纳",
        dryRun: false,
      },
    });

    // 2) 在机器 A 创建一个活跃 Run，写入阻塞进展并创建一个未落地 patch（阻塞事实不产生队列状态）
    const runActive = structuredContent<{ run: { id: string; directoryPath: string; version: number } }>(
      await kernelA.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicA.id,
          runType: "change",
          title: "进行中变更任务",
          goal: "验证 progress.json 与 patches 跨端同步",
          workspaceMode: "none",
          idempotencyKey: `sync-run-active-${randomUUID()}`,
          acceptance: ["进展与 patch 在机器 B 完整还原"],
        },
      }),
    ).run;
    await kernelA.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: runActive.id,
        expectedVersion: 1,
        summary: "等待协作者确认接口字段命名",
        completed: ["完成初稿"],
        inProgress: [],
        nextSteps: ["确认后落地 patch"],
        decisions: ["同步只读工作区"],
        evidence: [],
        artifacts: [],
      },
    });
    await fs.writeFile(path.join(repoA, "src", "main.ts"), "export const v = 2;\n", "utf8");
    const createdPatch = structuredContent<{ patch: { id: string; patchPath: string } }>(
      await kernelA.client.invoke({
        name: "research_create_patch",
        arguments: {
          runId: runActive.id,
          expectedVersion: runActive.version,
          title: "更新版本号",
          slug: "bump-v2",
          source: "official-dirty",
          includePaths: ["src/main.ts"],
          validateAfterCreate: true,
        },
      }),
    ).patch;
    // 恢复 src/main.ts 使 patch 保持未落地状态，准备提交 runs/
    await fs.writeFile(path.join(repoA, "src", "main.ts"), "export const v = 1;\n", "utf8");

    // 3) 模拟一个历史旧版归档 Run（v1 run.json 无 runDate/sequenceNumber、无 progress.json）
    const legacyId = `run_${randomUUID()}`;
    const legacyDir = path.join(repoA, "runs", "archive", "adopted", "2026-12-03-01-legacy-archived");
    await fs.mkdir(legacyDir, { recursive: true });
    const legacyRunJson = JSON.stringify({
      id: legacyId,
      topicId: "top_00000000-0000-4000-8000-000000000001",
      runType: "explore",
      status: "archived",
      title: "历史旧版归档",
      goal: "验证兼容无 progress.json 的旧版归档",
      slug: "legacy-archived",
      categories: [],
      tags: [],
      directoryPath: "Z:\\foreign-machine\\old-repo\\runs\\archive\\adopted\\2026-12-03-01-legacy-archived",
      relativeDirectory: "runs/archive/adopted/2026-12-03-01-legacy-archived",
      version: 3,
      owner: { id: "alice", kind: "external-agent" },
      policyVersion: 1,
      policyDigest: "abc",
      candidateStatus: "none",
      archiveCategory: "adopted",
      disposition: "adopted",
      acceptance: [],
      nonGoals: [],
      lastActivityAt: "2026-12-03T10:00:00.000Z",
      legacy: true,
      createdAt: "2026-12-03T09:00:00.000Z",
      updatedAt: "2026-12-03T10:00:00.000Z",
      completedAt: "2026-12-03T10:00:00.000Z",
      archivedAt: "2026-12-03T10:00:00.000Z",
    }, null, 2);
    await fs.writeFile(path.join(legacyDir, "run.json"), legacyRunJson, "utf8");
    const legacyReadme = "# 历史旧版归档\n\n## 目标\n\n旧版归档目标说明。\n\n## 范围\n\n- 旧版范围。\n\n## 结果\n\n已经归档并通过历史验证的成果记录。\n\n## 一级资产\n\n| 资产 | 用途 |\n|---|---|\n| [run.json](run.json) | 元数据 |\n";
    await fs.writeFile(path.join(legacyDir, "README.md"), legacyReadme, "utf8");
    await fs.writeFile(path.join(legacyDir, "manifest.json"), JSON.stringify({
      runId: legacyId,
      topicId: "top_00000000-0000-4000-8000-000000000001",
      category: "adopted",
      summary: "旧版 manifest 摘要",
      inventory: [
        { path: "README.md", size: Buffer.byteLength(legacyReadme, "utf8"), sha256: sha256(legacyReadme) },
        { path: "run.json", size: Buffer.byteLength(legacyRunJson, "utf8"), sha256: sha256(legacyRunJson) },
      ],
    }, null, 2), "utf8");

    await commitAll(repoA, "commit runs from machine A");
    // 克隆到不同路径 repoB，模拟另一台电脑
    await execFileAsync("git", ["clone", "-c", "core.autocrlf=false", repoA, repoB], { windowsHide: true });
    expect(await gitStatusPorcelain(repoB)).toBe("");

    // 启动全新独立数据库 B，把 repoB 注册成课题
    const kernelB = await startStandaloneKernel();
    const topicB = structuredContent<{ topic: { id: string } }>(await kernelB.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "协作课题 B",
        goal: "验证注册后立即可见历史 Run",
        workspaceRoot: repoB,
        preferences: {},
        idempotencyKey: `sync-topic-b-${randomUUID()}`,
      },
    })).topic;

    // 注册课题后无需任何额外操作，list_runs 直接返回全部 3 条 Run
    const listedB = structuredContent<{
      total: number;
      items: Array<{
        run: { id: string; topicId: string; status: string; directoryPath: string };
        queue: string;
        syncOrigin: string;
        archive: { status: string };
        patches: { total: number; unlanded: number };
        progress: { summary: string; nextSteps: number };
      }>;
      queueCounts: Record<string, number>;
    }>(await kernelB.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topicB.id, includeArchived: true },
    }));

    expect(listedB.total).toBe(3);
    expect(listedB.queueCounts.archived).toBe(2);
    expect(listedB.queueCounts.unlanded).toBe(1);

    const archItem = listedB.items.find(item => item.run.id === runArchived.id)!;
    expect(archItem.run.topicId).toBe(topicB.id);
    expect(archItem.queue).toBe("archived");
    expect(archItem).not.toHaveProperty("archive");
    expect(archItem.syncOrigin).toBe("imported");

    const legacyItem = listedB.items.find(item => item.run.id === legacyId)!;
    expect(legacyItem.queue).toBe("archived");
    expect(legacyItem).not.toHaveProperty("archive");
    expect(legacyItem.progress.summary).toBe("旧版 manifest 摘要");
    expect(legacyItem.run.directoryPath.toLowerCase()).toContain(repoB.toLowerCase());

    const activeItem = listedB.items.find(item => item.run.id === runActive.id)!;
    expect(activeItem.queue).toBe("unlanded");
    expect(activeItem.progress.summary).toBe("等待协作者确认接口字段命名");
    expect(activeItem.patches.total).toBe(1);
    expect(activeItem.patches.unlanded).toBe(1);

    // 验证机器 B 的 patchPath 已重算到 repoB 本机路径
    const detailB = structuredContent<{ patches: Array<{ id: string; patchPath: string }> }>(
      await kernelB.client.invoke({
        name: "research_get_run",
        arguments: { runId: runActive.id },
      }),
    );
    expect(detailB.patches[0]?.id).toBe(createdPatch.id);
    expect(detailB.patches[0]?.patchPath.toLowerCase()).toContain(repoB.toLowerCase());

    // 关键保护：只读同步后，repoB 的 runs/ 没有任何文件被改写（除 createTopic 写入的 .dashbear/ 元数据）
    const statusAfterSync = (await gitStatusPorcelain(repoB))
      .split("\n")
      .filter(line => line.trim().length > 0 && !line.includes(".dashbear/"));
    expect(statusAfterSync).toEqual([]);
  }, 30_000);

  it("持续演化同步：远端归档与拉起按 run.id 原地迁移，且多人同日同号无冲突共存", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-sync-evolve-"));
    tempDirs.push(root);
    const repoA = path.join(root, "repo-a");
    const repoB = path.join(root, "repo-b");
    await fs.mkdir(repoA, { recursive: true });
    await fs.mkdir(repoB, { recursive: true });
    await initGitRepo(repoA);
    await initGitRepo(repoB);

    const kernelA = await startStandaloneKernel();
    const kernelB = await startStandaloneKernel();
    const topicA = structuredContent<{ topic: { id: string } }>(await kernelA.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "演化测试 A",
        goal: "验证持续同步与同日并发",
        workspaceRoot: repoA,
        preferences: {},
        idempotencyKey: `evolve-topic-a-${randomUUID()}`,
      },
    })).topic;
    const topicB = structuredContent<{ topic: { id: string } }>(await kernelB.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "演化测试 B",
        goal: "验证持续同步与同日并发",
        workspaceRoot: repoB,
        preferences: {},
        idempotencyKey: `evolve-topic-b-${randomUUID()}`,
      },
    })).topic;

    // A 与 B 在同一天各自创建当天第 1 个 change Run 与第 1 个 daily Run（同序号 + 同 bucket）
    const runA = structuredContent<{ run: { id: string; directoryPath: string; relativeDirectory: string } }>(
      await kernelA.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicA.id,
          runType: "change",
          title: "机器A当日首任务",
          slug: "from-a",
          goal: "验证同日序号不冲突",
          workspaceMode: "none",
          idempotencyKey: `evolve-a-change-${randomUUID()}`,
        },
      }),
    ).run;
    const dailyA = structuredContent<{ run: { id: string } }>(
      await kernelA.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicA.id,
          runType: "daily",
          title: "机器A日常",
          slug: "daily-a",
          goal: "同日 daily A",
          workspaceMode: "none",
          idempotencyKey: `evolve-a-daily-${randomUUID()}`,
        },
      }),
    ).run;

    const runB = structuredContent<{ run: { id: string; directoryPath: string; relativeDirectory: string; version: number } }>(
      await kernelB.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicB.id,
          runType: "change",
          title: "机器B当日首任务",
          slug: "from-b",
          goal: "验证同日序号不冲突",
          workspaceMode: "none",
          idempotencyKey: `evolve-b-change-${randomUUID()}`,
        },
      }),
    ).run;
    const dailyB = structuredContent<{ run: { id: string; directoryPath: string; relativeDirectory: string } }>(
      await kernelB.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicB.id,
          runType: "daily",
          title: "机器B日常",
          slug: "daily-b",
          goal: "同日 daily B",
          workspaceMode: "none",
          idempotencyKey: `evolve-b-daily-${randomUUID()}`,
        },
      }),
    ).run;

    // 模拟 Git 合并：把 repoB 的两个同日 Run 目录复制到 repoA
    structuredContent(await kernelB.client.invoke({
      name: "research_update_run",
      arguments: { runId: runB.id, expectedVersion: runB.version, patch: { keepOpen: true } },
    }));
    await fs.cp(runB.directoryPath, path.join(repoA, runB.relativeDirectory), { recursive: true });
    await fs.cp(dailyB.directoryPath, path.join(repoA, dailyB.relativeDirectory), { recursive: true });

    // A 列出任务：4 个 Run 零报错全部共存
    const listedAfterMerge = structuredContent<{ total: number; items: Array<{ run: { id: string }; queue: string }> }>(
      await kernelA.client.invoke({
        name: "research_list_runs",
        arguments: { topicId: topicA.id, includeArchived: true },
      }),
    );
    expect(listedAfterMerge.total).toBe(4);
    expect(listedAfterMerge.items.find(item => item.run.id === runB.id)?.run).toMatchObject({ keepOpen: true });
    expect(listedAfterMerge.items.map(item => item.run.id).sort()).toEqual(
      [runA.id, dailyA.id, runB.id, dailyB.id].sort(),
    );

    // 模拟远端把 runB 归档并同步回 repoA：在 repoB 归档 runB，然后移除 repoA 的旧活跃目录、拷贝新归档目录
    await writeCompleteRunReadme(runB.directoryPath, "机器B当日首任务");
    const archivedB = structuredContent<{ archivePath: string }>(await kernelB.client.invoke({
      name: "research_archive_run",
      arguments: {
        runId: runB.id,
        category: "adopted",
        summary: "远端已归档",
        dryRun: false,
      },
    }));
    await fs.rm(path.join(repoA, runB.relativeDirectory), { recursive: true, force: true });
    const archivedRel = path.relative(repoB, archivedB.archivePath);
    await fs.cp(archivedB.archivePath, path.join(repoA, archivedRel), { recursive: true });

    // A 再次列表：同一个 runB.id 原地从 active 迁到 archived，总数仍是 4
    const listedAfterArchive = structuredContent<{
      total: number;
      items: Array<{ run: { id: string; status: string }; queue: string; archive: { status: string } }>;
    }>(await kernelA.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topicA.id, includeArchived: true },
    }));
    expect(listedAfterArchive.total).toBe(4);
    const migrated = listedAfterArchive.items.find(item => item.run.id === runB.id)!;
    expect(migrated.run.status).toBe("archived");
    expect(migrated.run).toMatchObject({ keepOpen: false });
    expect(migrated.queue).toBe("archived");
  }, 30_000);

  it("防误伤、tombstone 尊重、目录缺失保留与归档不再核对完整性全部成立", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-sync-guard-"));
    tempDirs.push(root);
    const repo = path.join(root, "shared-repo");
    await fs.mkdir(repo, { recursive: true });
    await initGitRepo(repo);

    const kernelA = await startStandaloneKernel();
    const topicA = structuredContent<{ topic: { id: string } }>(await kernelA.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "防误伤测试 A",
        goal: "准备超期活跃 Run 与归档 Run",
        workspaceRoot: repo,
        preferences: {},
        idempotencyKey: `guard-topic-a-${randomUUID()}`,
      },
    })).topic;

    // 1) 在 A 创建一个活跃 Run，并把其磁盘时间戳调到 48 小时前（超过 24h 自动归档阈值）
    const staleRun = structuredContent<{ run: { id: string; directoryPath: string } }>(
      await kernelA.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicA.id,
          runType: "change",
          title: "远端超期活跃任务",
          slug: "stale-remote",
          goal: "验证导入后不被只读浏览者自动归档",
          workspaceMode: "none",
          idempotencyKey: `guard-stale-${randomUUID()}`,
        },
      }),
    ).run;
    const oldIso = new Date(Date.now() - 48 * 3_600_000).toISOString();
    const runJsonPath = path.join(staleRun.directoryPath, "run.json");
    const runJsonObj = JSON.parse(await fs.readFile(runJsonPath, "utf8")) as Record<string, unknown>;
    runJsonObj.createdAt = oldIso;
    runJsonObj.updatedAt = oldIso;
    runJsonObj.lastActivityAt = oldIso;
    await fs.writeFile(runJsonPath, JSON.stringify(runJsonObj, null, 2), "utf8");
    const progJsonPath = path.join(staleRun.directoryPath, "progress.json");
    const progJsonObj = JSON.parse(await fs.readFile(progJsonPath, "utf8")) as Record<string, unknown>;
    progJsonObj.createdAt = oldIso;
    progJsonObj.updatedAt = oldIso;
    await fs.writeFile(progJsonPath, JSON.stringify(progJsonObj, null, 2), "utf8");

    // 2) 在 A 创建一个归档 Run，用于验证跨端同步后归档不再核对 manifest
    const crlfRun = structuredContent<{ run: { id: string; directoryPath: string } }>(
      await kernelA.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topicA.id,
          runType: "explore",
          title: "换行符诊断任务",
          slug: "crlf-check",
          goal: "验证 lineEndingOnly 诊断",
          workspaceMode: "none",
          idempotencyKey: `guard-crlf-${randomUUID()}`,
        },
      }),
    ).run;
    await writeCompleteRunReadme(crlfRun.directoryPath, "换行符诊断任务");
    const archivedCrlf = structuredContent<{ archivePath: string }>(await kernelA.client.invoke({
      name: "research_archive_run",
      arguments: {
        runId: crlfRun.id,
        category: "adopted",
        summary: "验证换行符漂移",
        dryRun: false,
      },
    }));

    // 3) 手工创建一个无 run.json 的普通草稿目录
    const manualDir = path.join(repo, "runs", "explore", "manual-draft");
    await fs.mkdir(manualDir, { recursive: true });
    await fs.writeFile(path.join(manualDir, "README.md"), "# Draft\n", "utf8");

    // 模拟重装系统/换机：提交并克隆到另一目录 repoB（无 .dashbear/topic-auth.json）
    await commitAll(repo, "prepare guard repo");
    const repoB = path.join(root, "machine-b-repo");
    await execFileAsync("git", ["clone", "-c", "core.autocrlf=false", repo, repoB], { windowsHide: true });
    const staleDirB = path.join(repoB, path.relative(repo, staleRun.directoryPath));
    const manualDirB = path.join(repoB, "runs", "explore", "manual-draft");
    const archivedCrlfDirB = path.join(repoB, path.relative(repo, archivedCrlf.archivePath));

    // 启动独立内核 B 指向 repoB
    const kernelB = await startStandaloneKernel();
    const topicB = structuredContent<{ topic: { id: string } }>(await kernelB.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "防误伤测试 B",
        goal: "验证同步边界与防误伤",
        workspaceRoot: repoB,
        preferences: {},
        idempotencyKey: `guard-topic-b-${randomUUID()}`,
      },
    })).topic;

    // 连续 list_runs：staleRun 虽然已 48h 未活动，但 syncOrigin=imported，绝对不被 B 自动归档！
    const list1 = structuredContent<{
      items: Array<{ run: { id: string; status: string; version: number }; syncOrigin: string; directoryMissing: boolean; attentionReasons: string[] }>;
    }>(await kernelB.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topicB.id, includeArchived: true },
    }));
    const importedStale = list1.items.find(item => item.run.id === staleRun.id)!;
    expect(importedStale.run.status).toBe("active");
    expect(importedStale.syncOrigin).toBe("imported");
    expect(await fs.stat(staleDirB)).toBeTruthy();

    // 手工目录未被导入为 Run，出现在 reconcile 的 unregistered 中
    const dryReconcile = structuredContent<{
      counts: { unregisteredDirectories: number; importableDirectories: number };
      unregistered: Array<{ relativeDirectory: string }>;
    }>(await kernelB.client.invoke({
      name: "research_reconcile_runs",
      arguments: { topicId: topicB.id, dryRun: true, reason: "检查手工目录" },
    }));
    expect(dryReconcile.counts.unregisteredDirectories).toBe(1);
    expect(dryReconcile.unregistered[0]?.relativeDirectory).toBe("runs/explore/manual-draft");

    // 在 B 删除 staleRun 登记（写 tombstone）：再次 list 不会复活，且 quarantineUnregistered 严禁隔离它！
    await kernelB.client.invoke({
      name: "research_delete_run",
      arguments: {
        runId: staleRun.id,
        expectedVersion: importedStale.run.version,
        confirmRunId: staleRun.id,
        reason: "测试 tombstone 尊重与防误隔离",
      },
    });
    const listAfterDelete = structuredContent<{ items: Array<{ run: { id: string } }> }>(
      await kernelB.client.invoke({
        name: "research_list_runs",
        arguments: { topicId: topicB.id, includeArchived: true },
      }),
    );
    expect(listAfterDelete.items.some(item => item.run.id === staleRun.id)).toBe(false);

    // 执行 quarantineUnregistered=true：手工目录被隔离，但带合法 run.json 的 staleRun 绝对留在原位并出现在 importable 中！
    const quarantineRes = structuredContent<{
      importable: Array<{ runId: string; tombstoned: boolean }>;
      applied: string[];
    }>(await kernelB.client.invoke({
      name: "research_reconcile_runs",
      arguments: {
        topicId: topicB.id,
        dryRun: false,
        quarantineUnregistered: true,
        reason: "验证不隔离合法 Run",
      },
    }));
    expect(quarantineRes.importable.some(item => item.runId === staleRun.id && item.tombstoned)).toBe(true);
    expect(await fs.stat(staleDirB)).toBeTruthy();
    await expect(fs.stat(manualDirB)).rejects.toMatchObject({ code: "ENOENT" });

    // 显式 syncFromDisk + includeTombstoned=true 可重新找回
    const restoreRes = structuredContent<{ syncSummary: { imported: number } }>(
      await kernelB.client.invoke({
        name: "research_reconcile_runs",
        arguments: {
          topicId: topicB.id,
          dryRun: false,
          syncFromDisk: true,
          includeTombstoned: true,
          reason: "显式重新导入 tombstoned Run",
        },
      }),
    );
    expect(restoreRes.syncSummary.imported).toBe(1);

    // B 显式 resume 接手后，syncOrigin 转为 local
    const resumed = structuredContent<{ summary: { syncOrigin: string } }>(await kernelB.client.invoke({
      name: "research_resume_run",
      arguments: { runId: staleRun.id, note: "本机接手继续推进" },
    }));
    expect(resumed.summary.syncOrigin).toBe("local");

    // 模拟切换 Git 分支导致目录暂时消失：DB 行不被删除，标记 directoryMissing + RUN_DIRECTORY_MISSING；切回后恢复
    const tempMoved = path.join(root, "branch-stash-dir");
    await fs.rename(staleDirB, tempMoved);
    const listMissing = structuredContent<{
      items: Array<{ run: { id: string }; directoryMissing: boolean; attentionReasons: string[] }>;
    }>(await kernelB.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topicB.id, includeArchived: true },
    }));
    const missingItem = listMissing.items.find(item => item.run.id === staleRun.id)!;
    expect(missingItem).toBeDefined();
    expect(missingItem.directoryMissing).toBe(true);
    expect(missingItem.attentionReasons).toContain("RUN_DIRECTORY_MISSING");

    await fs.rename(tempMoved, staleDirB);
    const listBack = structuredContent<{
      items: Array<{ run: { id: string }; directoryMissing: boolean; attentionReasons: string[] }>;
    }>(await kernelB.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topicB.id, includeArchived: true },
    }));
    const backItem = listBack.items.find(item => item.run.id === staleRun.id)!;
    expect(backItem.directoryMissing).toBe(false);
    expect(backItem.attentionReasons).not.toContain("RUN_DIRECTORY_MISSING");

    // 归档不再核对 manifest：把归档 README.md 的 LF 改成 CRLF 后仍然没有任何完整性状态
    const archivedReadmePath = path.join(archivedCrlfDirB, "README.md");
    const lfText = (await fs.readFile(archivedReadmePath, "utf8")).replaceAll("\r\n", "\n");
    await fs.writeFile(archivedReadmePath, lfText.replaceAll("\n", "\r\n"), "utf8");
    const crlfDetail = structuredContent<{ summary: { queue: string } & Record<string, unknown> }>(
      await kernelB.client.invoke({ name: "research_get_run", arguments: { runId: crlfRun.id } }),
    );
    expect(crlfDetail.summary).not.toHaveProperty("archive");
    expect(crlfDetail.summary.queue).toBe("archived");
  }, 30_000);
});
