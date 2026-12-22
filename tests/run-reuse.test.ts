import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunRepository } from "../src/storage/run-repository.js";
import { connectTestClient, structuredContent, startTestKernel, TOKEN_UI, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

interface ReadmeInfo {
  path: string;
  scope: string;
  assets: Array<{ name: string; linkPaths: string[] }>;
}

interface RunView {
  id: string;
  version: number;
  status: string;
  directoryPath: string;
  relativeDirectory: string;
  archiveCategory?: string;
  archivedAt?: string;
  assigneeId?: string;
}

interface CreateOutput {
  run: RunView;
  readmes: ReadmeInfo[];
  warnings: string[];
  reuseCandidates: Array<{
    runId: string;
    reason: string;
    resume: { tool: string; arguments: { runId: string; note: string } };
  }>;
  backlog: { active: number; archived: number; total: number };
}

interface ResumeOutput {
  run: RunView;
  progress: { status: string; completed: string[]; decisions: string[]; inProgress: string[] };
  reopened: boolean;
  restoredFromArchive: boolean;
  claimed: boolean;
  allowedActions: string[];
  summary: { archive: { status: string } };
}

async function completeReadmes(readmes: ReadmeInfo[]): Promise<void> {
  for (const readme of readmes) {
    const rows = readme.assets.length === 0
      ? "当前无一级资产。"
      : [
          "| 资产 | 用途 |",
          "|---|---|",
          ...readme.assets.map(asset =>
            `| [${asset.name}](${encodeURI(asset.linkPaths[0]!)}) | 已根据实际内容登记。 |`,
          ),
        ].join("\n");
    const content = readme.scope === "run"
      ? [
          "# 复用测试 Run",
          "",
          "## 目标",
          "",
          "验证 Run 复用与归档可逆。",
          "",
          "## 范围",
          "",
          "仅用于自动化测试。",
          "",
          "## 结果",
          "",
          "复用、拉起与归档回退均已经通过自动化验证。",
          "",
          "## 一级资产",
          "",
          rows,
          "",
        ].join("\n")
      : [
          `# ${readme.scope}`,
          "",
          "## 内容",
          "",
          "本目录内容已经根据实际资产补充说明。",
          "",
          "## 一级资产",
          "",
          rows,
          "",
        ].join("\n");
    await fs.writeFile(readme.path, content, "utf8");
  }
}

async function createTopic(k: TestKernel) {
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "Run 复用测试",
      goal: "验证减少新建、复用旧 Run 与归档可逆",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `reuse-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

async function createRun(k: TestKernel, topicId: string, slug: string, goal = `验证 Run 复用与归档可逆 ${slug}`): Promise<CreateOutput> {
  return structuredContent<CreateOutput>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `复用测试 ${slug}`,
      goal,
      workspaceMode: "none",
      idempotencyKey: `reuse-${slug}`,
      acceptance: ["复用与归档可验证"],
    },
  }));
}

async function archiveRun(k: TestKernel, runId: string, category = "lessons") {
  return structuredContent<{ archivePath: string; category: string }>(
    await k.client.invoke({
      name: "research_archive_run",
      arguments: { runId, category, summary: "归档测试" },
    }),
  );
}

async function exists(target: string): Promise<boolean> {
  return fs.stat(target).then(() => true, () => false);
}

describe("run reuse and reversible archive", { timeout: 60000 }, () => {
  it("create_run 返回可照抄的复用候选，并可直接照抄调用拉起旧 Run", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const first = await createRun(kernel, topic.id, "first");
    expect(first.reuseCandidates).toEqual([]);
    const second = await createRun(kernel, topic.id, "second", "验证 Run 复用与归档可逆 first。");
    expect(second.reuseCandidates.map(candidate => candidate.runId)).toContain(first.run.id);
    const candidate = second.reuseCandidates.find(entry => entry.runId === first.run.id)!;
    expect(candidate.resume.tool).toBe("research_resume_run");
    expect(candidate.resume.arguments.runId).toBe(first.run.id);
    expect(second.backlog).toMatchObject({ active: 2, archived: 0, total: 2 });
    // 只提醒同目标工作，已创建的事实不会被误报为预检。
    expect(second.warnings.some(warning => warning.includes("相同目标"))).toBe(true);

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: candidate.resume.tool,
      arguments: candidate.resume.arguments,
    }));
    expect(resumed.run).toMatchObject({ id: first.run.id, status: "active" });
    expect(resumed.reopened).toBe(false);
    expect(resumed.restoredFromArchive).toBe(false);
    expect(resumed.claimed).toBe(true);
    expect(resumed.progress.decisions.some(decision => decision.includes(candidate.resume.arguments.note))).toBe(true);
  });

  it("同父同标签允许正交实验，归档交付键不返回冻结任务", async () => {
    kernel = await startTestKernel();
    const topic = await createTopic(kernel);
    const parent = await createRun(kernel, topic.id, "parent");
    const child = async (name: string, goal: string) => structuredContent<CreateOutput>(await kernel!.client.invoke({
      name: "research_create_run", arguments: {
        topicId: topic.id, title: name, goal, deliveryKey: "shared-experiment", parentRunId: parent.run.id,
        tags: ["共享数据"], runType: "explore", workspaceMode: "none", idempotencyKey: "parallel-" + name,
      },
    }));
    const a = await child("控制组", "测量 128 条规则");
    const b = await child("实验组", "测量 256 条规则");
    expect(b.reuseCandidates).toEqual([]);
    expect(b.warnings).toEqual([]);
    await archiveRun(kernel, a.run.id);
    const next = await child("独立复测", "测量 128 条规则");
    expect(next.run.id).not.toBe(a.run.id);
    expect(next.reuseCandidates).toEqual([]);
  });

  it("已归档 Run 不再作为复用候选，但可以用 research_resume_run 显式拉起", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const created = await createRun(kernel, topic.id, "archived-candidate");
    await completeReadmes(created.readmes);
    await archiveRun(kernel, created.run.id);

    const afterArchive = await createRun(kernel, topic.id, "after-archive");
    // 复用候选只来自活跃池：已归档的 Run 只有用户显式指定时才拉起。
    expect(afterArchive.reuseCandidates.map(candidate => candidate.runId)).not.toContain(created.run.id);
    expect(afterArchive.backlog).toMatchObject({ active: 1, archived: 1, total: 2 });

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "显式拉起已归档 Run" },
    }));
    expect(resumed.restoredFromArchive).toBe(true);
    expect(resumed.run.status).toBe("active");
  });

  it("resume 接手活跃 Run 并追加 note，不覆盖既有进展", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const created = await createRun(kernel, topic.id, "active-resume");
    await completeReadmes(created.readmes);
    const currentProgress = structuredContent<{ progress: { version: number } }>(await kernel.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: currentProgress.progress.version,
        status: "active",
        summary: "第一阶段已完成。",
        completed: ["完成第一阶段"],
        inProgress: [],
        nextSteps: ["补充第二阶段"],
          decisions: ["先完成第一阶段"],
        evidence: [],
        artifacts: [],
      },
    });

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "接着做第二阶段" },
    }));
    expect(resumed.run.status).toBe("active");
    expect(resumed.reopened).toBe(false);
    expect(resumed.restoredFromArchive).toBe(false);
    expect(resumed.progress.completed).toEqual(["完成第一阶段"]);
    // 修复旧 bug：resume 不再把 note 或 nextSteps[0] 塞进 inProgress
    expect(resumed.progress.inProgress).toEqual([]);
    expect(resumed.progress.decisions.some(decision => decision.includes("接着做第二阶段"))).toBe(true);
    expect(resumed.allowedActions).toContain("research_resume_run");

    // 当 progress.inProgress 已有真实进行中事项时，resume 与 archive->reopen 都原样保留
    const nextProgress = structuredContent<{ progress: { version: number } }>(await kernel.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: nextProgress.progress.version,
        summary: "正在执行第二阶段",
        completed: ["完成第一阶段"],
        inProgress: ["实现核心模块"],
        nextSteps: ["补充第三阶段"],
        decisions: ["先完成第一阶段"],
        evidence: [],
        artifacts: [],
      },
    });
    const resumedWithActiveWork = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "再次接手" },
    }));
    expect(resumedWithActiveWork.progress.inProgress).toEqual(["实现核心模块"]);
  });

  it("resume 拉起已归档 Run：目录移回工作区、manifest 退役、索引重建", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const created = await createRun(kernel, topic.id, "archived");
    await completeReadmes(created.readmes);
    const archived = await archiveRun(kernel, created.run.id);
    expect(archived.archivePath).toContain(path.join("runs", "archive", "lessons"));
    expect(await exists(path.join(archived.archivePath, "manifest.json"))).toBe(true);
    const baseName = path.basename(archived.archivePath);

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id, note: "归档后继续" },
    }));
    expect(resumed.restoredFromArchive).toBe(true);
    expect(resumed.run.status).toBe("active");
    expect(resumed.run.archiveCategory).toBeUndefined();
    expect(resumed.run.archivedAt).toBeUndefined();
    // 塞回时换成本日期的新编号，避免后续改动继续落在很久以前的那条记录里。
    const record = new RunRepository(kernel.database.connection).findById(created.run.id)!;
    const restoredName = path.basename(resumed.run.directoryPath);
    expect(restoredName).toBe(`${record.runDate}-${String(record.sequenceNumber).padStart(2, "0")}-${record.slug}`);
    expect(restoredName).not.toBe(baseName);
    expect(resumed.run.relativeDirectory).toBe(path.posix.join("runs", "change", restoredName));
    expect(await exists(resumed.run.directoryPath)).toBe(true);
    expect(await exists(path.join(resumed.run.directoryPath, "manifest.json"))).toBe(false);
    const history = await fs.readdir(path.join(resumed.run.directoryPath, "manifest-history"));
    expect(history.some(name => name.endsWith("-restored-manifest.json"))).toBe(true);
    expect(await exists(path.join(kernel.workspaceA, "runs", "archive", "lessons", baseName))).toBe(false);
    const changeIndex = await fs.readFile(path.join(kernel.workspaceA, "runs", "change", "README.md"), "utf8");
    expect(changeIndex).toContain(restoredName);
    const archiveIndex = await fs.readFile(path.join(kernel.workspaceA, "runs", "archive", "lessons", "README.md"), "utf8");
    expect(archiveIndex).not.toContain(baseName);
    expect(resumed.summary).not.toHaveProperty("archive");
  });

  it("archive_run 省略版本号直接归档 active Run，过期版本号不再阻塞归档", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const first = await createRun(kernel, topic.id, "no-version");
    const second = await createRun(kernel, topic.id, "stale-version");
    await completeReadmes(first.readmes);
    await completeReadmes(second.readmes);

    const archived = await archiveRun(kernel, first.run.id, "daily");
    expect(archived.category).toBe("daily");
    const detail = structuredContent<{ run: RunView; summary: { archive: { status: string } } }>(
      await kernel.client.invoke({
        name: "research_get_run",
        arguments: { runId: first.run.id },
      }),
    );
    expect(detail.run.status).toBe("archived");
    expect(detail.summary).not.toHaveProperty("archive");

    // 过期版本号不再阻塞归档：按当前版本执行，并在 warnings 与返回体中如实记录。
    const stale = structuredContent<{
      archivePath: string;
      warnings: string[];
      ignoredExpectedVersion?: { expectedVersion: number; currentVersion: number };
    }>(await kernel.client.invoke({
      name: "research_archive_run",
      arguments: {
        runId: second.run.id,
        expectedVersion: 999,
        category: "daily",
        summary: "过期版本号不再阻塞归档",
      },
    }));
    expect(stale.archivePath).toContain(path.join("runs", "archive", "daily"));
    expect(stale.ignoredExpectedVersion?.expectedVersion).toBe(999);
    expect(stale.warnings.join("\n")).toContain("expectedVersion");
  });

  it("update_run 重新打开已归档 Run 时同样把目录移回工作区，且不把旧 nextSteps 塞进 inProgress", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const created = await createRun(kernel, topic.id, "update-reopen");
    await fs.writeFile(
      path.join(created.run.directoryPath, "README.md"),
      "# 自由叙事测试\n\n本次任务验证从归档恢复时不注入多余的一级资产表，并保留空的 inProgress 状态。\n",
      "utf8",
    );
    await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: 1,
        summary: "准备归档，尚有后续规划",
        completed: ["首轮完成"],
        inProgress: [],
        nextSteps: ["以后可能扩展的功能"],
        decisions: [],
        evidence: [],
        artifacts: [],
      },
    });
    const archived = await archiveRun(kernel, created.run.id);
    const baseName = path.basename(archived.archivePath);

    const reopened = structuredContent<{ receipt: { version: number; status: string } }>(await kernel.client.invoke({
      name: "research_update_run",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.run.version + 1,
        patch: { status: "active" },
      },
    }));
    expect(reopened.receipt.status).toBe("active");
    const progressAfterReopen = structuredContent<{ progress: { inProgress: string[]; nextSteps: string[] } }>(
      await kernel.client.invoke({ name: "research_get_run_progress", arguments: { runId: created.run.id } }),
    );
    expect(progressAfterReopen.progress.inProgress).toEqual([]);
    expect(progressAfterReopen.progress.nextSteps).toEqual(["以后可能扩展的功能"]);
    // 回执不含目录与归档类别，用 research_get_run 复核。
    const reopenedDetail = structuredContent<{ run: RunView }>(
      await kernel.client.invoke({ name: "research_get_run", arguments: { runId: created.run.id } }),
    );
    expect(reopenedDetail.run.archiveCategory).toBeUndefined();
    const record = new RunRepository(kernel.database.connection).findById(created.run.id)!;
    const restoredName = path.basename(reopenedDetail.run.directoryPath);
    expect(restoredName).toBe(`${record.runDate}-${String(record.sequenceNumber).padStart(2, "0")}-${record.slug}`);
    expect(restoredName).not.toBe(baseName);
    expect(reopenedDetail.run.relativeDirectory).toBe(path.posix.join("runs", "change", restoredName));
    expect(await exists(path.join(reopenedDetail.run.directoryPath, "manifest.json"))).toBe(false);
    expect(await exists(path.join(kernel.workspaceA, "runs", "archive", "lessons", baseName))).toBe(false);
  });

  it("归档回退后已登记的 patch 路径重新指向新目录", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const created = await createRun(kernel, topic.id, "patch-rebase");
    const patchesDirectory = path.join(created.run.directoryPath, "patches");
    await fs.mkdir(patchesDirectory, { recursive: true });
    const patchPath = path.join(patchesDirectory, "0001-demo.patch");
    const manifestPath = path.join(patchesDirectory, "0001-demo.json");
    await fs.writeFile(patchPath, "diff --git a/a.txt b/a.txt\n", "utf8");
    await fs.writeFile(manifestPath, "{}\n", "utf8");
    const now = new Date().toISOString();
    const patchId = `pat_${randomUUID()}`;
    new RunRepository(kernel.database.connection).insertPatch({
      id: patchId,
      runId: created.run.id,
      title: "回退路径测试",
      slug: "demo",
      source: "candidate",
      baseCommit: "0".repeat(40),
      patchPath,
      manifestPath,
      sha256: "0".repeat(64),
      status: "validated",
      affectedPaths: ["src/a.txt"],
      validation: {},
      createdAt: now,
      updatedAt: now,
    });
    const detail = structuredContent<{ readmes: ReadmeInfo[] }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    await completeReadmes(detail.readmes);
    await archiveRun(kernel, created.run.id);

    const resumed = structuredContent<ResumeOutput>(await kernel.client.invoke({
      name: "research_resume_run",
      arguments: { runId: created.run.id },
    }));
    const patch = new RunRepository(kernel.database.connection).findPatchById(patchId)!;
    expect(patch.patchPath).toBe(path.join(resumed.run.directoryPath, "patches", "0001-demo.patch"));
    expect(patch.manifestPath).toBe(path.join(resumed.run.directoryPath, "patches", "0001-demo.json"));
    expect(await exists(patch.patchPath)).toBe(true);
  });

  it("新建、归档与拉起都会写入内核运行日志", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const created = await createRun(kernel, topic.id, "kernel-log");
      await completeReadmes(created.readmes);
      await archiveRun(kernel, created.run.id);
      await kernel.client.invoke({
        name: "research_resume_run",
        arguments: { runId: created.run.id },
      });
      const lines = spy.mock.calls.map(call => call.map(value => String(value)).join(" "));
      expect(lines.some(line => line.includes("run.created"))).toBe(true);
      expect(lines.some(line => line.includes("run.archived"))).toBe(true);
      expect(lines.some(line => line.includes("run.resumed"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
