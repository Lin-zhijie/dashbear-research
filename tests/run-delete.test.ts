import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { connectTestClient, structuredContent, startTestKernel, TOKEN_UI, type TestKernel } from "./helpers.js";

const execFileAsync = promisify(execFile);
let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

async function initializeGitWorkspace(root: string): Promise<void> {
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.writeFile(path.join(root, ".gitignore"), "runs/**/tmp/\n", "utf8");
  await fs.writeFile(path.join(root, "README.md"), "# Test workspace\n", "utf8");
  await fs.writeFile(path.join(root, "src", "example.txt"), "before\n", "utf8");
  await execFileAsync("git", ["init"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["config", "user.name", "DashBear Test"], { cwd: root, windowsHide: true });
  await execFileAsync("git", ["add", "--", ".gitignore", "README.md", "src/example.txt"], {
    cwd: root,
    windowsHide: true,
  });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: root, windowsHide: true });
}

describe("Run deletion", () => {
  // This integration test starts a kernel, initializes Git, exercises two MCP
  // clients and verifies deletion tombstones; Windows SYSTEM runs need more
  // headroom than Vitest's 5s default without indicating a product hang.
  it("deletes the Run and patch metadata while preserving task files", async () => {
    kernel = await startTestKernel();
    await initializeGitWorkspace(kernel.workspaceA);
    const topic = structuredContent<{ topic: { id: string } }>(
      await kernel.client.invoke({
        name: "research_create_topic",
        arguments: {
          title: "任务删除测试",
          goal: "验证删除只移除内核登记",
          workspaceRoot: kernel.workspaceA,
          preferences: {},
          idempotencyKey: "delete-run-topic-0001",
        },
      }),
    );
    const created = structuredContent<{
      run: { id: string; version: number; directoryPath: string; title: string };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.topic.id,
        runType: "change",
        title: "可删除任务",
        goal: "验证删除只移除内核登记",
        workspaceMode: "none",
        idempotencyKey: "delete-run-change-0001",
        deliveryKey: "delete-run-change",
        acceptance: ["删除登记后目录和文件仍保留"],
      },
    }));
    await fs.writeFile(path.join(kernel.workspaceA, "src", "example.txt"), "patch-before-delete\n", "utf8");
    const patch = structuredContent<{ patch: { id: string } }>(
      await kernel.client.invoke({
        name: "research_create_patch",
        arguments: {
          runId: created.run.id,
          expectedVersion: created.run.version,
          title: "删除前 patch",
          slug: "before-delete",
          source: "official-dirty",
          includePaths: ["src"],
          validateAfterCreate: true,
        },
      }),
    );
    const preserved = path.join(created.run.directoryPath, "evidence", "keep.txt");
    await fs.mkdir(path.dirname(preserved), { recursive: true });
    await fs.writeFile(preserved, "preserve me\n", "utf8");

    // 删除登记不再要求 user-ui：外部 Agent 也能执行。
    const deleted = structuredContent<{
      runId: string;
      title: string;
      directoryPath: string;
      workspaceFilesPreserved: boolean;
      tombstoneId: string;
    }>(await kernel.client.invoke({
      name: "research_delete_run",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.run.version,
        confirmRunId: created.run.id,
        reason: "清理测试任务登记",
      },
    }));

    expect(deleted.runId).toBe(created.run.id);
    expect(deleted.title).toBe("可删除任务");
    expect(deleted.directoryPath).toBe(created.run.directoryPath);
    expect(deleted.workspaceFilesPreserved).toBe(true);
    expect(deleted.tombstoneId).toMatch(/^tomb_/);
    expect((await fs.readFile(preserved, "utf8")).trim()).toBe("preserve me");
    expect((await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    })).isError).toBe(true);
    expect(kernel.database.connection.prepare(
      "SELECT COUNT(*) AS count FROM patches WHERE id = ?",
    ).get(patch.patch.id)).toEqual({ count: 0 });
    expect(kernel.database.connection.prepare(
      "SELECT COUNT(*) AS count FROM run_tombstones WHERE id = ?",
    ).get(deleted.tombstoneId)).toEqual({ count: 1 });

    // 管理台同样可以删除登记，两者都写 tombstone 并保留磁盘文件。
    const second = structuredContent<{ run: { id: string; version: number; directoryPath: string } }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.topic.id,
          runType: "change",
          title: "可删除任务二",
          goal: "验证管理台也能删除登记",
          workspaceMode: "none",
          idempotencyKey: "delete-run-change-0002",
          deliveryKey: "delete-run-change-2",
          acceptance: ["删除登记后目录和文件仍保留"],
        },
      }),
    );
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    let uiDeleted: { runId: string; tombstoneId: string };
    try {
      uiDeleted = structuredContent(await ui.invoke({
        name: "research_delete_run",
        arguments: {
          runId: second.run.id,
          expectedVersion: second.run.version,
          confirmRunId: second.run.id,
          reason: "清理测试任务登记",
        },
      }));
    } finally {
      await ui.close();
    }
    expect(uiDeleted.runId).toBe(second.run.id);
    expect(uiDeleted.tombstoneId).toMatch(/^tomb_/);
    expect(kernel.database.connection.prepare(
      "SELECT COUNT(*) AS count FROM run_tombstones WHERE id = ?",
    ).get(uiDeleted.tombstoneId)).toEqual({ count: 1 });
    expect(await fs.stat(path.join(second.run.directoryPath, "run.json"))).toBeTruthy();
  }, 30_000);
});
