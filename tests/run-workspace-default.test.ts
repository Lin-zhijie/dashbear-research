import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });
}

async function createTopic(k: TestKernel) {
  return structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "Run 工作区测试",
      goal: "验证默认直接工作区、显式独享 worktree、依赖联接与 patch 排除",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `workspace-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

describe("Run 工作区模式", { timeout: 60000 }, () => {
  it("默认直接在正式工作区工作；显式准备才建独享 worktree，patch 生成后即用即删", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    await fs.mkdir(path.join(k.workspaceA, "src"), { recursive: true });
    await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\ntwo\nthree\n", "utf8");
    await fs.mkdir(path.join(k.workspaceA, "node_modules", "demo"), { recursive: true });
    await fs.writeFile(path.join(k.workspaceA, "node_modules", "demo", "index.js"), "module.exports = 1;\n", "utf8");
    git(k.workspaceA, ["init", "-b", "main"]);
    git(k.workspaceA, ["config", "user.name", "Test"]);
    git(k.workspaceA, ["config", "user.email", "test@localhost"]);
    git(k.workspaceA, ["add", "src/a.txt"]);
    git(k.workspaceA, ["commit", "-m", "test input"]);

    const topic = await createTopic(k);
    const created = structuredContent<{
      run: { id: string; version: number; candidateStatus: string; directoryPath: string };
      workspace: { mode: string; workspacePath: string; candidateStatus: string; linkedPaths?: string[] };
    }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "默认工作区",
        goal: "验证默认直接工作区与显式独享 worktree",
        idempotencyKey: `workspace-run-${Date.now()}-${Math.random()}`,
        acceptance: ["默认工作区模式可验证"],
      },
    }));

    // 默认：Run 直接在正式工作区工作，不再自动建独享 worktree。
    expect(created.workspace.mode).toBe("direct");
    expect(created.workspace.candidateStatus).toBe("direct");
    expect(created.run.candidateStatus).toBe("direct");
    expect(created.workspace.linkedPaths ?? []).toEqual([]);
    expect(created.workspace.workspacePath).toBe(await fs.realpath(k.workspaceA));
    await expect(fs.stat(path.join(created.run.directoryPath, "tmp", "candidate-worktree")))
      .rejects.toMatchObject({ code: "ENOENT" });

    // 显式准备独享 worktree：依赖目录以联接接入候选工作区。
    const prepared = structuredContent<{
      runVersion: number;
      mode: string;
      workspacePath: string;
      candidateStatus: string;
      linkedPaths?: string[];
    }>(await k.client.invoke({
      name: "research_prepare_run_workspace",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.run.version,
        mode: "isolated",
      },
    }));
    expect(prepared.mode).toBe("isolated");
    expect(prepared.candidateStatus).toBe("prepared");
    expect(prepared.linkedPaths ?? []).toContain("node_modules");

    const linkStat = await fs.lstat(path.join(prepared.workspacePath, "node_modules"));
    expect(linkStat.isSymbolicLink()).toBe(true);
    // 联接必须真的可读：候选 worktree 里的验证依赖它。
    const linked = await fs.readFile(
      path.join(prepared.workspacePath, "node_modules", "demo", "index.js"),
      "utf8",
    );
    expect(linked).toContain("module.exports");

    // patch 只含该 Run 的改动：依赖联接不得进入 patch。
    await fs.writeFile(path.join(prepared.workspacePath, "src/a.txt"), "one\nchanged\nthree\n", "utf8");
    const patch = structuredContent<{
      patch: { id: string; affectedPaths: string[] };
      workspaceReleased?: boolean;
    }>(await k.client.invoke({
      name: "research_create_patch",
      arguments: {
        runId: created.run.id,
        expectedVersion: prepared.runVersion,
        title: "独享工作区改动",
        source: "candidate",
        validateAfterCreate: false,
      },
    }));
    expect(patch.patch.affectedPaths).toContain("src/a.txt");
    expect(patch.patch.affectedPaths.some(entry => entry.startsWith("node_modules"))).toBe(false);
    // worktree 即用即删：生成 patch 之后内核立刻释放候选 worktree，不留无人清理的工作区。
    expect(patch.workspaceReleased).toBe(true);
    await expect(fs.stat(prepared.workspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("工作区不是 Git 仓库根时默认仍可用：Run 不回滚，也不建独享 worktree", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const created = structuredContent<{
      run: { id: string; candidateStatus: string };
      workspace?: { mode: string; candidateStatus: string };
    }>(await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "非 Git 工作区",
        goal: "验证退化路径",
        idempotencyKey: `workspace-nogit-${Date.now()}-${Math.random()}`,
        acceptance: ["退化路径可验证"],
      },
    }));

    // 默认模式不依赖 Git：Run 正常创建并在正式工作区工作，没有独享 worktree，也不回滚。
    expect(created.run.id).toBeDefined();
    expect(created.run.candidateStatus).toBe("direct");
    expect(created.workspace?.mode).toBe("direct");
    expect(created.workspace?.candidateStatus).toBe("direct");
  });

  it("显式要求独享 worktree 但工作区不是 Git 仓库根时如实报错，不静默降级", async () => {
    kernel = await startTestKernel();
    const k = kernel;
    const topic = await createTopic(k);
    const failed = await k.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "change",
        title: "非 Git 工作区显式独享",
        goal: "验证显式请求失败时如实报错",
        workspaceMode: "isolated",
        idempotencyKey: `workspace-nogit-isolated-${Date.now()}-${Math.random()}`,
        acceptance: ["显式请求失败时如实报错"],
      },
    });

    // 显式请求不再静默降级成“没有 worktree”：工作区不是 Git 仓库根就照实报错。
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed.content)).toContain("WORKSPACE");
  });
});
