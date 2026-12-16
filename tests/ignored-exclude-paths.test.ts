import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startTestKernel, type TestKernel } from "./helpers.js";
import { git } from "../src/infrastructure/git.js";
import { workingTreeHash } from "../src/infrastructure/repository-state.js";

let k: TestKernel;
const trace = { traceId: "ignored-exclude-paths-test", step() {} };
const actor = () => ({ id: "agent-a", kind: "external-agent" as const });
afterEach(async () => { await k?.close(); });

async function setup() {
  k = await startTestKernel();
  await fs.mkdir(path.join(k.workspaceA, "src"));
  await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\n");
  await fs.writeFile(path.join(k.workspaceA, ".gitignore"), "node_modules/\n.dashbear/\n");
  await git(k.workspaceA, ["init", "-b", "main"]);
  await git(k.workspaceA, ["config", "user.name", "Test"]);
  await git(k.workspaceA, ["config", "user.email", "test@localhost"]);
  await git(k.workspaceA, ["add", ".gitignore", "src/a.txt"]);
  await git(k.workspaceA, ["commit", "-m", "base"]);
  const topic = (await k.service.createTopic(actor(), { title: "排除被忽略路径", goal: "验证 patch 与快照生成", workspaceRoot: k.workspaceA, preferences: {}, idempotencyKey: "ignored-exclude-topic" }, trace)).topic;
  const result = await k.runService.create(actor(), { topicId: topic.id, runType: "change", title: "独立变更", goal: "验证排除被忽略路径", categories: [], tags: [], workspaceMode: "none", idempotencyKey: "ignored-exclude-run", deliveryKey: "ignored-exclude-run", acceptance: ["patch 可生成"], nonGoals: [] }, trace);
  return { topic, run: result.run };
}

describe("排除被忽略路径时仍能生成 patch 与树哈希", { timeout: 60000 }, () => {
  it("被忽略的 .dashbear 存在时仍能计算工作区树哈希", async () => {
    await setup();
    await fs.mkdir(path.join(k.workspaceA, ".dashbear"), { recursive: true });
    await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "changed\n");

    const hash = await workingTreeHash(k.workspaceA);

    expect(hash).toMatch(/^[0-9a-f]{40}$/);
  });

  it("候选 worktree 联接被忽略的依赖目录时仍能生成 patch，且不含联接内容", async () => {
    const { run } = await setup();
    const workspace = await k.workspaceService.prepare(actor(), { runId: run.id, expectedVersion: run.version, mode: "isolated", baselineMode: "head", refresh: false }, trace);
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "dashbear-deps-"));
    await fs.writeFile(path.join(outside, "dep.txt"), "dep\n");
    await fs.symlink(outside, path.join(workspace.workspacePath, "node_modules"), "junction");
    await fs.writeFile(path.join(workspace.workspacePath, "src/a.txt"), "one\nchanged\n");

    await k.patchService.create(actor(), { runId: run.id, expectedVersion: workspace.runVersion, title: "变更源码", source: "candidate", includePaths: [], excludePaths: [], validateAfterCreate: true }, trace);

    const patchDirectory = path.join(run.directoryPath, "patches");
    const patchName = (await fs.readdir(patchDirectory)).find(name => name.endsWith(".patch"));
    expect(patchName).toBeDefined();
    const patchText = await fs.readFile(path.join(patchDirectory, patchName!), "utf8");
    expect(patchText).toContain("src/a.txt");
    expect(patchText).not.toContain("node_modules");
    await fs.rm(outside, { recursive: true, force: true });
  });
});
