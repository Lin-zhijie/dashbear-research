import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

async function completeReadmes(readmes: ReadmeInfo[]): Promise<void> {
  for (const readme of readmes) {
    const rows = readme.assets.length === 0
      ? "当前无一级资产。"
      : [
          "| 资产 | 用途 |",
          "|---|---|",
          ...readme.assets.map(asset =>
            `| [${asset.name}](${encodeURI(asset.linkPaths[0]!)}) | 已根据实际内容登记。 |`),
        ].join("\n");
    const content = readme.scope === "run"
      ? [
          "# 归档门禁测试 Run",
          "",
          "## 目标",
          "",
          "验证归档门禁放宽。",
          "",
          "## 范围",
          "",
          "仅用于自动化测试。",
          "",
          "## 结果",
          "",
          "处置与 patch 门禁、manifest 记录均已经通过自动化验证。",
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
      title: "归档门禁测试",
      goal: "验证处置与未落地 patch 不再阻塞归档",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `archive-gate-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

async function createRun(k: TestKernel, topicId: string, slug: string) {
  return structuredContent<{
    run: { id: string; version: number; directoryPath: string };
    readmes: ReadmeInfo[];
  }>(await k.client.invoke({
    name: "research_create_run",
    arguments: {
      topicId,
      runType: "change",
      title: `归档门禁 ${slug}`,
      goal: "验证归档门禁放宽",
      workspaceMode: "none",
      idempotencyKey: `archive-gate-${slug}`,
      deliveryKey: `archive-gate-${slug}`,
      acceptance: ["归档门禁可验证"],
    },
  }));
}

describe("archive gate relaxation", { timeout: 30000 }, () => {
  it("archives an undecided Run and lets the category decide the disposition", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const created = await createRun(kernel, topic.id, "undecided");
      await completeReadmes(created.readmes);

      const detail = structuredContent<{
        summary: { checklist: Array<{ id: string; status: string }>; allowedActions?: string[] };
      }>(await kernel.client.invoke({
        name: "research_get_run",
        arguments: { runId: created.run.id },
      }));
      const dispositionItem = detail.summary.checklist.find(item => item.id === "disposition");
      expect(dispositionItem?.status).not.toBe("fail");

      await ui.invoke({
        name: "research_archive_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: created.run.version,
          category: "lessons",
          summary: "归档时确定处置",
        },
      });

      const after = structuredContent<{ run: { status: string; disposition: string } }>(
        await kernel.client.invoke({
          name: "research_get_run",
          arguments: { runId: created.run.id },
        }),
      );
      expect(after.run).toMatchObject({ status: "archived", disposition: "lessons" });
    } finally {
      await ui.close();
    }
  });

  it("archives even when the category contradicts a decided disposition and records the category as the disposition", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const created = await createRun(kernel, topic.id, "decided");
      await completeReadmes(created.readmes);
      const updated = structuredContent<{ receipt: { version: number } }>(await ui.invoke({
        name: "research_update_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: created.run.version,
          patch: { disposition: "daily" },
        },
      }));
      // 归档不再要求处置与类别一致：体检清单不阻塞归档。
      const archived = structuredContent<{ archivePath: string; category: string }>(await ui.invoke({
        name: "research_archive_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: updated.receipt.version,
          category: "adopted",
          summary: "类别与处置不一致也允许归档",
        },
      }));
      expect(archived.category).toBe("adopted");
      expect(archived.archivePath).toContain(path.join("runs", "archive", "adopted"));
      const after = structuredContent<{ run: { status: string; disposition: string } }>(
        await kernel.client.invoke({
          name: "research_get_run",
          arguments: { runId: created.run.id },
        }),
      );
      expect(after.run).toMatchObject({ status: "archived", disposition: "adopted" });
    } finally {
      await ui.close();
    }
  });

  it("keeps unlanded patches from blocking archive and records their status in the manifest", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const created = await createRun(kernel, topic.id, "unapplied-patch");
      await completeReadmes(created.readmes);

      const now = new Date().toISOString();
      const patchId = `pat_${randomUUID()}`;
      new RunRepository(kernel.database.connection).insertPatch({
        id: patchId,
        runId: created.run.id,
        title: "未落地的候选",
        slug: "unapplied-candidate",
        source: "candidate",
        baseCommit: "0".repeat(40),
        patchPath: path.join(created.run.directoryPath, "patches", "0001-unapplied-candidate.patch"),
        manifestPath: path.join(created.run.directoryPath, "patches", "0001-unapplied-candidate.json"),
        sha256: "0".repeat(64),
        status: "validated",
        affectedPaths: ["src/a.txt"],
        validation: {},
        createdAt: now,
        updatedAt: now,
      });

      const updated = structuredContent<{ receipt: { version: number } }>(await ui.invoke({
        name: "research_update_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: created.run.version,
          patch: { disposition: "daily" },
        },
      }));

      const detail = structuredContent<{
        summary: { checklist: Array<{ id: string; status: string; detail: string }> };
      }>(await kernel.client.invoke({
        name: "research_get_run",
        arguments: { runId: created.run.id },
      }));
      const patchItem = detail.summary.checklist.find(item => item.id === "patches");
      expect(patchItem?.status).toBe("warning");
      expect(patchItem?.detail).toContain("尚未落地");

      const archived = structuredContent<{
        archivePath: string;
        unlandedPatches?: Array<{ id: string; title: string; status: string }>;
        driftedPatches?: string[];
      }>(await ui.invoke({
        name: "research_archive_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: updated.receipt.version,
          category: "daily",
          summary: "未落地 patch 不阻塞归档",
        },
      }));
      // 未落地的事实如实进入返回体：归档不拒绝，也不假装 patch 已经落地。
      expect(archived.unlandedPatches).toEqual([
        expect.objectContaining({ id: patchId, status: "validated" }),
      ]);
      expect(archived.driftedPatches).toEqual([]);

      const manifest = JSON.parse(await fs.readFile(path.join(archived.archivePath, "manifest.json"), "utf8")) as {
        patches?: Array<{ slug: string; status: string; landed: boolean; drifted: boolean }>;
        unlandedPatches?: Array<{ id: string; title: string; status: string }>;
        driftedPatches?: string[];
      };
      expect(manifest.patches).toEqual([
        expect.objectContaining({ slug: "unapplied-candidate", status: "validated", landed: false, drifted: false }),
      ]);
      expect(manifest.unlandedPatches).toEqual([
        expect.objectContaining({ id: patchId, status: "validated" }),
      ]);
      expect(manifest.driftedPatches).toEqual([]);
    } finally {
      await ui.close();
    }
  });
});
