import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { git } from "../src/infrastructure/git.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

interface RunView {
  id: string;
  version: number;
  status: string;
  candidateStatus: string;
  directoryPath: string;
}

interface ArchiveResult {
  archivePath: string;
  warnings: string[];
  unlandedPatches?: Array<{ id: string; title: string; status: string }>;
  driftedPatches?: string[];
}

interface Manifest {
  patches: Array<{ id: string; status: string; landed: boolean; drifted: boolean }>;
  unlandedPatches: Array<{ id: string; status: string }>;
  driftedPatches: string[];
}

const ORIGINAL = "one\ntwo\nthree\n";

async function setup() {
  const k = await startTestKernel();
  kernel = k;
  await fs.mkdir(path.join(k.workspaceA, "src"), { recursive: true });
  await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), ORIGINAL, "utf8");
  await git(k.workspaceA, ["init", "-b", "main"]);
  await git(k.workspaceA, ["config", "user.name", "Test"]);
  await git(k.workspaceA, ["config", "user.email", "test@localhost"]);
  await git(k.workspaceA, ["add", "src/a.txt"]);
  await git(k.workspaceA, ["commit", "-m", "seed"]);
  const topic = structuredContent<{ topic: { id: string } }>(await k.client.invoke({
    name: "research_create_topic",
    arguments: {
      title: "归档纯迁移测试",
      goal: "验证归档不交付、不提交，未落地与漂移如实记录",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `archive-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
  const created = structuredContent<{ run: RunView }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId: topic.id,
      runType: "change",
      title: "归档纯迁移",
      goal: "验证归档是纯迁移",
      idempotencyKey: `archive-run-${Date.now()}-${Math.random()}`,
    },
  }));
  return { k, topic, run: created.run };
}

async function currentRun(k: TestKernel, runId: string): Promise<RunView> {
  return structuredContent<{ run: RunView }>(await k.client.invoke({
    name: "research_get_run",
    arguments: { runId },
  })).run;
}

async function prepareIsolated(k: TestKernel, runId: string) {
  const run = await currentRun(k, runId);
  return structuredContent<{ workspacePath: string; candidateStatus: string }>(await k.client.invoke({
    name: "research_prepare_run_workspace",
    arguments: { runId, expectedVersion: run.version, mode: "isolated" },
  }));
}

async function archive(k: TestKernel, runId: string, extra: Record<string, unknown> = {}) {
  return structuredContent<ArchiveResult>(await k.client.invoke({
    name: "research_archive_run",
    arguments: { runId, category: "adopted", summary: "归档纯迁移测试", ...extra },
  }));
}

async function readManifest(archivePath: string): Promise<Manifest> {
  return JSON.parse(await fs.readFile(path.join(archivePath, "manifest.json"), "utf8")) as Manifest;
}

describe("归档是纯迁移", { timeout: 60000 }, () => {
  it("归档不做交付：候选 worktree 的改动不进正式工作区，worktree 先保全再释放", async () => {
    const { k, run } = await setup();
    const prepared = await prepareIsolated(k, run.id);
    await fs.writeFile(path.join(prepared.workspacePath, "src/a.txt"), "one\nchanged\nthree\n", "utf8");

    const archived = await archive(k, run.id);

    // 正式工作区保持原样：归档不再把候选改动应用进主干。
    expect(await fs.readFile(path.join(k.workspaceA, "src/a.txt"), "utf8")).toBe(ORIGINAL);
    // 候选 worktree 不留下无人清理的目录。
    await expect(fs.stat(prepared.workspacePath)).rejects.toThrow();
    // 释放前保存了完整保全快照，净变化不会随 worktree 一起消失。
    const releases = await fs.readdir(path.join(archived.archivePath, "releases"));
    expect(releases.some(name => name.endsWith(".patch"))).toBe(true);
    expect(releases.some(name => name.endsWith(".json"))).toBe(true);

    const detail = await currentRun(k, run.id);
    expect(detail.status).toBe("archived");
    expect(detail.candidateStatus).toBe("none");
    // 没有生成 patch 就没有未落地记录，不凭空制造事实。
    expect(archived.unlandedPatches ?? []).toEqual([]);
  });

  it("未落地的 patch 不阻塞归档，并如实写进返回体与 manifest", async () => {
    const { k, run } = await setup();
    const prepared = await prepareIsolated(k, run.id);
    await fs.writeFile(path.join(prepared.workspacePath, "src/a.txt"), "one\npatched\nthree\n", "utf8");

    const before = await currentRun(k, run.id);
    const created = structuredContent<{ patch: { id: string; status: string }; workspaceReleased?: boolean }>(
      await k.client.invoke({
        name: "research_create_patch",
        arguments: {
          runId: run.id,
          expectedVersion: before.version,
          title: "未落地补丁",
          source: "candidate",
        },
      }),
    );
    expect(created.patch.status).not.toBe("applied");
    // worktree 即用即删：生成 patch 之后默认立刻释放。
    expect(created.workspaceReleased).toBe(true);
    await expect(fs.stat(prepared.workspacePath)).rejects.toThrow();

    const archived = await archive(k, run.id);

    expect(archived.unlandedPatches?.map(patch => patch.id)).toEqual([created.patch.id]);
    expect(await fs.readFile(path.join(k.workspaceA, "src/a.txt"), "utf8")).toBe(ORIGINAL);

    const manifest = await readManifest(archived.archivePath);
    expect(manifest.patches).toHaveLength(1);
    expect(manifest.patches[0]!.landed).toBe(false);
    expect(manifest.unlandedPatches.map(patch => patch.id)).toEqual([created.patch.id]);
  });

  it("候选改动与主干冲突时不再拒绝归档", async () => {
    const { k, run } = await setup();
    const prepared = await prepareIsolated(k, run.id);
    await fs.writeFile(path.join(prepared.workspacePath, "src/a.txt"), "one\nfrom-worktree\nthree\n", "utf8");
    // 主干在同一处前进：旧模型下这会触发 ARCHIVE_DELIVERY_BLOCKED。
    await fs.writeFile(path.join(k.workspaceA, "src/a.txt"), "one\nfrom-main\nthree\n", "utf8");

    const result = await k.client.invoke({
      name: "research_archive_run",
      arguments: { runId: run.id, category: "adopted", summary: "冲突不阻塞归档" },
    });

    expect(result.isError).not.toBe(true);
    const detail = await currentRun(k, run.id);
    expect(detail.status).toBe("archived");
    expect(await fs.readFile(path.join(k.workspaceA, "src/a.txt"), "utf8")).toBe("one\nfrom-main\nthree\n");
  });

  it("已落地 patch 的后像漂移如实记录，不改变落地状态", async () => {
    const { k, run } = await setup();
    const now = new Date().toISOString();
    const patchId = `pat_${randomUUID()}`;
    new RunRepository(k.database.connection).insertPatch({
      id: patchId,
      runId: run.id,
      title: "已落地补丁",
      slug: "landed",
      source: "candidate",
      baseCommit: "0".repeat(40),
      patchPath: path.join(run.directoryPath, "patches", "0001-landed.patch"),
      manifestPath: path.join(run.directoryPath, "patches", "0001-landed.json"),
      sha256: "0".repeat(64),
      status: "applied",
      affectedPaths: ["src/a.txt"],
      // 后像声明的 oid 与当前文件不符：落地后被后续修改覆盖。
      validation: { contentContract: { after: { "src/a.txt": { oid: "0".repeat(40), mode: "100644" } } } },
      createdAt: now,
      updatedAt: now,
      appliedAt: now,
    });

    const archived = await archive(k, run.id);

    expect(archived.driftedPatches).toEqual([patchId]);
    expect(archived.unlandedPatches ?? []).toEqual([]);
    const manifest = await readManifest(archived.archivePath);
    expect(manifest.patches[0]!.landed).toBe(true);
    expect(manifest.patches[0]!.drifted).toBe(true);
    expect(manifest.driftedPatches).toEqual([patchId]);
  });
});
