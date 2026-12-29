import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectTestClient, structuredContent, startTestKernel, TOKEN_UI, type TestKernel } from "./helpers.js";

const execFileAsync = promisify(execFile);

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

const noTrace = {
  traceId: "workflow-test",
  step() {},
};

function caller(k: TestKernel) {
  return {
    id: "agent-a",
    kind: "external-agent" as const,
  };
}

interface ReadmeInfo {
  path: string;
  scope: "workspace" | "project-config" | "run-type" | "run" | "run-directory";
  requiredForApply: boolean;
  requiredSections: string[];
  assets: Array<{ name: string; type: "file" | "directory"; linkPaths: string[] }>;
  missingAssets: string[];
  status: string;
}

async function completeReadmes(readmes: ReadmeInfo[]): Promise<void> {
  for (const readme of readmes) {
    const assetRows = readme.assets.length === 0
      ? "当前无一级资产。"
      : [
          "| 资产 | 用途 |",
          "|---|---|",
          ...readme.assets.map(asset =>
            `| [${asset.name}](${encodeURI(asset.linkPaths[0]!)}) | 已根据实际内容登记。 |`),
        ].join("\n");
    const content = readme.scope === "run"
      ? [
          "# Run 说明",
          "",
          "## 目标",
          "",
          "完成受保护源码与最高保护文件的正式修改。",
          "",
          "## 范围",
          "",
          "包含源码修改、新文件、测试和归档材料。",
          "",
          "## 结果",
          "",
          "实现已经完成并通过自动化测试，patch 可以正式应用。",
          "",
          "## 一级资产",
          "",
          assetRows,
          "",
        ].join("\n")
      : [
          `# ${readme.scope}`,
          "",
          "## 内容",
          "",
          "本目录内容已经由 Agent 根据当前 Run 的实际资产补充说明。",
          "",
          "## 一级资产",
          "",
          assetRows,
          "",
        ].join("\n");
    await fs.writeFile(readme.path, content, "utf8");
  }
}

async function createTopic(k: TestKernel): Promise<string> {
  const topic = (await k.service.createTopic(caller(k), {
    title: "Run 工作流测试",
    goal: "验证 Run 和 Patch 工作流",
    workspaceRoot: k.workspaceA,
    preferences: {},
    idempotencyKey: `topic-${Date.now()}-${Math.random()}`,
  }, noTrace)).topic;
  return topic.id;
}

async function initializeGitWorkspace(root: string): Promise<string> {
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.mkdir(path.join(root, "secrets"), { recursive: true });
  await fs.writeFile(path.join(root, ".gitignore"), "runs/**/tmp/\n", "utf8");
  await fs.writeFile(path.join(root, "README.md"), "# Test workspace\n", "utf8");
  await fs.writeFile(path.join(root, "src", "example.txt"), "before\n", "utf8");
  await fs.writeFile(path.join(root, "secrets", "release.txt"), "sealed-before\n", "utf8");
  await execFileAsync("git", ["init"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "user.name", "DashBear Test"], { cwd: root, windowsHide: true });
  await execFileAsync("git", [
    "add",
    "--",
    ".gitignore",
    "README.md",
    "src/example.txt",
    "secrets/release.txt",
  ], {
    cwd: root,
    windowsHide: true,
  });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: root, windowsHide: true });
  const head = await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: root, windowsHide: true });
  return head.stdout.trim();
}

describe("Run and patch workflow", { timeout: 30000 }, () => {
  it("reuses one daily bucket and keeps the directory stable on promotion", async () => {
    kernel = await startTestKernel();
    const topicId = await createTopic(kernel);
    const first = structuredContent<{
      run: {
        id: string;
        runType: string;
        version: number;
        directoryPath: string;
        relativeDirectory: string;
      };
      reused: boolean;
      readmes: ReadmeInfo[];
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId,
        runType: "daily",
        title: "今天的整理",
        goal: "整理项目",
        workspaceMode: "none",
        idempotencyKey: "daily-create-0001",
        acceptance: ["当日整理记录完整"],
      },
    }));
    expect(first.reused).toBe(false);
    expect(first.run.relativeDirectory).toMatch(/^runs\/daily\//);
    expect(await fs.stat(first.run.directoryPath)).toBeTruthy();
    for (const file of ["README.md", "run.json", "contract.json"]) {
      expect(await fs.stat(path.join(first.run.directoryPath, file))).toBeTruthy();
    }
    for (const directory of [
      "docs",
      "inputs",
      "evidence",
      "artifacts",
      "patches",
      "tmp",
    ]) {
      await expect(fs.stat(path.join(first.run.directoryPath, directory)))
        .rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(first.readmes.find(readme => readme.scope === "run")?.status).toBe("pending");
    expect(first.readmes.some(readme => readme.scope === "run-directory")).toBe(false);

    const second = structuredContent<{ run: { id: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId,
          runType: "daily",
          title: "今天的另一项整理",
          goal: "继续整理",
          workspaceMode: "none",
          idempotencyKey: "daily-create-0002",
          acceptance: ["继续使用当日 daily Run"],
        },
      }),
    );
    expect(second.reused).toBe(true);
    expect(second.run.id).toBe(first.run.id);

    const fetched = structuredContent<{
      run: { id: string };
      patches: unknown[];
      allowedActions: string[];
      cliActions: string[];
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: first.run.id },
    }));
    expect(fetched.run.id).toBe(first.run.id);
    expect(fetched.patches).toEqual([]);
    expect(fetched.cliActions).toContain("run update");

    const evidenceDirectory = path.join(first.run.directoryPath, "evidence");
    await fs.mkdir(evidenceDirectory, { recursive: true });
    const lazyEvidence = structuredContent<{ readmes: ReadmeInfo[] }>(
      await kernel.client.invoke({
        name: "research_get_run",
        arguments: { runId: first.run.id },
      }),
    );
    // 自由叙事汇报模式下，子目录由统一文件树直接展示，不再要求或标记 run-directory README。
    const evidenceReadme = lazyEvidence.readmes.find(readme =>
      readme.path === path.join(evidenceDirectory, "README.md"));
    expect(evidenceReadme).toBeUndefined();
    expect(lazyEvidence.readmes.some(readme => readme.scope === "run-directory")).toBe(false);

    const listed = structuredContent<{
      items: Array<{ run: { id: string }; allowedActions: string[] }>;
      total: number;
      stats: { total: number; recent: number };
    }>(
      await kernel.client.invoke({
        name: "research_list_runs",
        arguments: { topicId, runType: "daily", limit: 10 },
      }),
    );
    expect(listed.items.map(item => item.run.id)).toContain(first.run.id);
    expect(listed.items[0]?.allowedActions).toContain("research_update_run");
    expect(listed.total).toBe(1);
    expect(listed.stats).toMatchObject({ total: 1, recent: 1 });

    const directWorkspace = structuredContent<{
      runVersion: number;
      mode: string;
      candidateStatus: string;
    }>(await kernel.client.invoke({
      name: "research_prepare_run_workspace",
      arguments: {
        runId: first.run.id,
        expectedVersion: first.run.version,
        mode: "direct",
      },
    }));
    expect(directWorkspace.mode).toBe("direct");
    expect(directWorkspace.candidateStatus).toBe("direct");

    const promoted = structuredContent<{
      receipt: { version: number; status: string };
    }>(await kernel.client.invoke({
      name: "research_update_run",
      arguments: {
        runId: first.run.id,
        expectedVersion: directWorkspace.runVersion,
        patch: { runType: "change" },
      },
    }));
    expect(promoted.receipt.version).toBeGreaterThan(directWorkspace.runVersion);
    // 回执只给精简事实；类型与目录由 research_get_run 复核。
    const promotedDetail = structuredContent<{
      run: { runType: string; relativeDirectory: string };
    }>(await kernel.client.invoke({ name: "research_get_run", arguments: { runId: first.run.id } }));
    expect(promotedDetail.run.runType).toBe("change");
    expect(promotedDetail.run.relativeDirectory).toBe(first.run.relativeDirectory);
  });

  it("runs a direct change in the official workspace without a worktree or patch", async () => {
    kernel = await startTestKernel();
    await initializeGitWorkspace(kernel.workspaceA);
    const topicId = await createTopic(kernel);
    const created = structuredContent<{
      run: {
        id: string;
        directoryPath: string;
        candidateStatus: string;
      };
      workspace: {
        mode: string;
        workspacePath: string;
        candidateStatus: string;
      };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId,
        runType: "change",
        title: "整理研究资料",
        goal: "直接移动文档和数据，不创建候选 worktree",
        workspaceMode: "direct",
        idempotencyKey: "direct-reorganization-0001",
        deliveryKey: "direct-reorganization",
        acceptance: ["直接工作区变更可验证"],
      },
    }));

    expect(created.workspace.mode).toBe("direct");
    expect(created.workspace.candidateStatus).toBe("direct");
    expect(created.workspace.workspacePath).toBe(await fs.realpath(kernel.workspaceA));
    expect(created.run.candidateStatus).toBe("direct");
    await expect(fs.stat(path.join(created.run.directoryPath, "tmp")))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(path.join(
      created.run.directoryPath,
      "tmp",
      "candidate-worktree",
    ))).rejects.toMatchObject({ code: "ENOENT" });

    const detail = structuredContent<{
      run: { candidateStatus: string };
      patches: unknown[];
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(detail.run.candidateStatus).toBe("direct");
    expect(detail.patches).toEqual([]);
  });

  it("creates an isolated worktree, applies a new-file patch, reverses it and releases the workspace", async () => {
    kernel = await startTestKernel();
    const baseCommit = await initializeGitWorkspace(kernel.workspaceA);
    const topicId = await createTopic(kernel);
    const created = structuredContent<{
      run: { id: string; version: number; directoryPath: string; baseCommit: string };
      readmes: ReadmeInfo[];
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId,
        runType: "change",
        title: "修改示例源码",
        goal: "验证新文件 patch",
        idempotencyKey: "change-create-0001",
        deliveryKey: "change-create",
        acceptance: ["新文件 patch 可验证、应用、撤销并归档"],
      },
    }));
    // Run 默认在正式工作区工作；独享 worktree 需要显式准备，patch 从候选工作区提取。
    const prepared = structuredContent<{
      runVersion: number;
      workspacePath: string;
      baseCommit: string;
      candidateStatus: string;
    }>(await kernel.client.invoke({
      name: "research_prepare_run_workspace",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.run.version,
        mode: "isolated",
      },
    }));
    expect(prepared.baseCommit).toBe(baseCommit);
    expect(prepared.workspacePath).toContain("candidate-worktree");
    expect(prepared.candidateStatus).toBe("prepared");
    expect(created.readmes.find(readme => readme.scope === "run")?.status).toBe("pending");
    expect(await fs.stat(path.join(created.run.directoryPath, "tmp", "README.md"))).toBeTruthy();
    for (const directory of ["docs", "inputs", "evidence", "artifacts", "patches"]) {
      await expect(fs.stat(path.join(created.run.directoryPath, directory)))
        .rejects.toMatchObject({ code: "ENOENT" });
    }
    await fs.writeFile(path.join(prepared.workspacePath, "src", "example.txt"), "after\n", "utf8");
    await fs.writeFile(path.join(prepared.workspacePath, "src", "new.txt"), "new file\n", "utf8");
    await fs.writeFile(
      path.join(prepared.workspacePath, "secrets", "release.txt"),
      "sealed-after\n",
      "utf8",
    );

    const patched = structuredContent<{
      patch: { id: string; status: string; affectedPaths: string[]; patchPath: string };
      validation: { valid: boolean };
    }>(await kernel.client.invoke({
      name: "research_create_patch",
      arguments: {
        runId: created.run.id,
        expectedVersion: prepared.runVersion,
        title: "示例源码修改",
        slug: "example-patch",
        source: "candidate",
        includePaths: ["src", "secrets"],
        validateAfterCreate: true,
        // 保留候选 worktree，让下面的显式释放仍然有事可做；
        // 新模型下默认是生成 patch 之后立刻即用即删。
        releaseWorkspaceAfterCreate: false,
      },
    }));
    expect(patched.validation.valid).toBe(true);
    expect(patched.patch.status).toBe("validated");
    expect(patched.patch.affectedPaths).toEqual(expect.arrayContaining([
      "src/example.txt",
      "src/new.txt",
      "secrets/release.txt",
    ]));
    expect(await fs.readFile(patched.patch.patchPath, "utf8")).toContain("new file mode");

    const pendingDetail = structuredContent<{
      readmes: ReadmeInfo[];
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(pendingDetail.readmes.some(readme => readme.status !== "complete")).toBe(true);
    // 应用 patch 前不再要求 Run README 完整；README 完整性只作为收口与归档的体检事实。
    const earlyApply = structuredContent<{ patch: { status: string } }>(
      await kernel.client.invoke({
        name: "research_apply_patch",
        arguments: { runId: created.run.id, patchId: patched.patch.id },
      }),
    );
    expect(earlyApply.patch.status).toBe("applied");

    const appliedDetail = structuredContent<{
      readmes: ReadmeInfo[];
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    await completeReadmes(appliedDetail.readmes);
    const completedRun = structuredContent<{
      readmes: ReadmeInfo[];
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(completedRun.readmes.every(readme => readme.status === "complete")).toBe(true);

    expect((await fs.readFile(path.join(kernel.workspaceA, "src", "example.txt"), "utf8")).trim()).toBe("after");
    expect((await fs.readFile(path.join(kernel.workspaceA, "src", "new.txt"), "utf8")).trim()).toBe("new file");
    const sealedApplied = path.join(kernel.workspaceA, "secrets", "release.txt");
    expect((await fs.readFile(sealedApplied, "utf8")).trim()).toBe("sealed-after");

    const reversed = structuredContent<{ patch: { status: string } }>(
      await kernel.client.invoke({
        name: "research_reverse_patch",
        arguments: { runId: created.run.id, patchId: patched.patch.id },
      }),
    );
    expect(reversed.patch.status).toBe("reversed");
    expect((await fs.readFile(path.join(kernel.workspaceA, "src", "example.txt"), "utf8")).trim()).toBe("before");
    expect((await fs.readFile(sealedApplied, "utf8")).trim()).toBe("sealed-before");
    await expect(fs.stat(path.join(kernel.workspaceA, "src", "new.txt"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
    const reapplied = structuredContent<{ patch: { status: string } }>(
      await ui.invoke({
        name: "research_apply_patch",
        arguments: { runId: created.run.id, patchId: patched.patch.id },
      }),
    );
    // 已回退的 patch 计入未落地，可以再次应用；管理台身份同样能操作 patch。
    expect(reapplied.patch.status).toBe("applied");
    const beforeUpdate = structuredContent<{ run: { version: number } }>(
      await ui.invoke({ name: "research_get_run", arguments: { runId: created.run.id } }),
    );

    const released = structuredContent<{
      run: { version: number; candidateStatus: string };
      release: { affectedPaths: string[]; manifestPath: string };
    }>(await ui.invoke({
      name: "research_release_run_workspace",
      arguments: {
        runId: created.run.id,
        expectedVersion: beforeUpdate.run.version,
        reason: "释放候选工作区并保存完整快照",
      },
    }));
    expect(released.run.candidateStatus).toBe("none");
    expect(released.release.affectedPaths).toEqual(expect.arrayContaining([
      "src/example.txt",
      "src/new.txt",
      "secrets/release.txt",
    ]));
    expect(await fs.stat(released.release.manifestPath)).toBeTruthy();
    // 释放后候选 worktree 不再存在：不留下无人清理的工作区。
    await expect(fs.stat(prepared.workspacePath)).rejects.toMatchObject({ code: "ENOENT" });

    const detail = structuredContent<{ run: { directoryPath: string }; patches: unknown[] }>(
      await ui.invoke({ name: "research_get_run", arguments: { runId: created.run.id } }));
    expect(detail.run.directoryPath).toBe(created.run.directoryPath);
    expect(detail.patches).toHaveLength(1);
    expect(detail.run).not.toHaveProperty("status");
    } finally {
      await ui.close();
    }
  });

  it("can recover a patch from changes already made in the official workspace", async () => {
    kernel = await startTestKernel();
    await initializeGitWorkspace(kernel.workspaceA);
    const topicId = await createTopic(kernel);
    const run = structuredContent<{ run: { id: string; version: number } }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId,
          runType: "change",
          title: "补提取已有修改",
          goal: "验证 official-dirty 恢复路径",
          workspaceMode: "none",
          idempotencyKey: "change-official-dirty-0001",
          deliveryKey: "change-official-dirty",
          acceptance: ["正式工作区已有修改可提取为 patch"],
        },
      }),
    );
    await fs.writeFile(path.join(kernel.workspaceA, "src", "example.txt"), "dirty-after\n", "utf8");
    await fs.writeFile(path.join(kernel.workspaceA, "src", "recovered.txt"), "recovered\n", "utf8");

    const recovered = structuredContent<{
      patch: { status: string; affectedPaths: string[] };
      validation: { valid: boolean };
    }>(await kernel.client.invoke({
      name: "research_create_patch",
      arguments: {
        runId: run.run.id,
        expectedVersion: run.run.version,
        title: "恢复直接修改",
        slug: "recovered-direct-change",
        source: "official-dirty",
        includePaths: ["src"],
        validateAfterCreate: true,
      },
    }));
    expect(recovered.patch.status).toBe("validated");
    expect(recovered.validation.valid).toBe(true);
    expect(recovered.patch.affectedPaths).toEqual(expect.arrayContaining([
      "src/example.txt",
      "src/recovered.txt",
    ]));
  });

  it("preserves Unicode paths when Git quotes non-ASCII file names", async () => {
    kernel = await startTestKernel();
    await initializeGitWorkspace(kernel.workspaceA);
    const topicId = await createTopic(kernel);
    const run = structuredContent<{ run: { id: string; version: number } }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId,
          runType: "change",
          title: "提取中文路径 patch",
          goal: "验证 Git 默认路径引用不会污染 affectedPaths",
          workspaceMode: "none",
          idempotencyKey: "change-unicode-path-0001",
          deliveryKey: "change-unicode-path",
          acceptance: ["中文路径不被 Git 转义污染"],
        },
      }),
    );
    await fs.mkdir(path.join(kernel.workspaceA, "docs"), { recursive: true });
    await fs.writeFile(
      path.join(kernel.workspaceA, "docs", "管理台.md"),
      "# 管理台\n",
      "utf8",
    );

    const patched = structuredContent<{
      patch: { status: string; affectedPaths: string[]; patchPath: string };
      validation: { valid: boolean };
    }>(await kernel.client.invoke({
      name: "research_create_patch",
      arguments: {
        runId: run.run.id,
        expectedVersion: run.run.version,
        title: "中文路径变更",
        slug: "unicode-path",
        source: "official-dirty",
        includePaths: ["docs"],
        validateAfterCreate: true,
      },
    }));

    expect(patched.patch.status).toBe("validated");
    expect(patched.validation.valid).toBe(true);
    expect(patched.patch.affectedPaths).toEqual(["docs/管理台.md"]);
    expect(await fs.readFile(patched.patch.patchPath, "utf8")).toContain("+# 管理台");
  });

  it("rolls back the patch file and database record when validation fails", async () => {
    kernel = await startTestKernel();
    await initializeGitWorkspace(kernel.workspaceA);
    const topicId = await createTopic(kernel);
    const created = structuredContent<{
      run: { id: string; version: number; directoryPath: string };
      workspace: { workspacePath: string };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId,
        runType: "change",
        title: "验证 patch 创建回滚",
        goal: "校验失败时不留下文件或数据库记录",
        workspaceMode: "isolated",
        idempotencyKey: "change-patch-rollback-0001",
        deliveryKey: "change-patch-rollback",
        acceptance: ["patch 创建失败不留下文件或登记"],
      },
    }));
    await fs.writeFile(
      path.join(created.workspace.workspacePath, "src", "example.txt"),
      "validation-will-fail\n",
      "utf8",
    );

    const validate = vi.spyOn(
      kernel.patchService as unknown as {
        validate: (...args: unknown[]) => Promise<never>;
      },
      "validate",
    ).mockRejectedValueOnce(new Error("forced validation failure"));
    try {
      await expect(kernel.patchService.create(caller(kernel), {
        runId: created.run.id,
        expectedVersion: created.run.version,
        title: "失败后回滚",
        slug: "failed-rollback",
        source: "candidate",
        includePaths: ["src"],
        excludePaths: [],
        validateAfterCreate: true,
      }, noTrace)).rejects.toThrow("forced validation failure");
    } finally {
      validate.mockRestore();
    }

    const detail = structuredContent<{ patches: unknown[] }>(
      await kernel.client.invoke({
        name: "research_get_run",
        arguments: { runId: created.run.id },
      }),
    );
    expect(detail.patches).toEqual([]);
    expect((await fs.readdir(path.join(created.run.directoryPath, "patches"))).sort())
      .toEqual(["README.md"]);
  });
});
