import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KernelDatabase } from "../src/storage/database.js";
import { RunProgressRepository } from "../src/storage/run-progress-repository.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { structuredContent, startTestKernel, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;

afterEach(async () => {
  await kernel?.close();
  kernel = undefined;
});

describe("Run 状态二元简化（去除 completed / cancelled 历史中间状态）", { timeout: 30000 }, () => {
  it("拒绝通过工具写入历史 completed / cancelled，且活跃 Run 不再出现 status fail 或归档催促噪音", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "状态简化测试",
        goal: "验证 active/archived 二元模型与健康度",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `simplify-topic-${Date.now()}`,
      },
    })).topic;

    const created = structuredContent<{
      run: { id: string; version: number; status: string };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "explore",
        title: "活跃探索",
        goal: "验证不再有 status fail 体检噪音",
        workspaceMode: "none",
        idempotencyKey: `simplify-run-${Date.now()}`,
        acceptance: ["状态仅含 active 与 archived"],
      },
    }));
    expect(created.run.status).toBe("active");

    const badUpdate = await kernel.client.invoke({
      name: "research_update_run",
      arguments: {
        runId: created.run.id,
        expectedVersion: created.run.version,
        patch: { status: "completed" },
      },
    });
    expect(badUpdate.isError).toBe(true);

    const detail = structuredContent<{
      summary: {
        checklist: Array<{ id: string; status: string }>;
        attentionReasons: string[];
      };
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(detail.summary.checklist.some(item => item.id === "status")).toBe(false);
    expect(detail.summary.checklist.some(item => item.id === "open-items")).toBe(false);
    expect(detail.summary.attentionReasons).not.toContain("ACTION_DONE_NOT_ARCHIVED");
    expect(detail.summary.attentionReasons).not.toContain("ARCHIVE_DUE");
    expect(detail.summary.attentionReasons).not.toContain("ARCHIVE_OVERDUE_CRITICAL");
  });

  it("跨端只读同步兼容磁盘遗留的 completed / cancelled run.json 与 progress.json，且绝不改脏磁盘文件", async () => {
    kernel = await startTestKernel();
    const runId = "run_11111111-2222-4333-8444-555555555555";
    const runDir = path.join(kernel.workspaceA, "runs", "explore", "2026-12-10-01-legacy-completed");
    await fs.mkdir(runDir, { recursive: true });
    const legacyRunJson = `${JSON.stringify({
      schemaVersion: 2,
      id: runId,
      runType: "explore",
      status: "completed",
      title: "历史遗留已完成 Run",
      goal: "验证磁盘同步兼容历史 completed 状态",
      slug: "legacy-completed",
      categories: [],
      tags: [],
      relativeDirectory: "runs/explore/2026-12-10-01-legacy-completed",
      runDate: "2026-12-10",
      sequenceNumber: 1,
      version: 3,
      owner: { id: "legacy-agent", kind: "external-agent" },
      policyVersion: 1,
      policyDigest: "abc",
      candidateStatus: "none",
      disposition: "undecided",
      acceptance: ["同步兼容"],
      nonGoals: [],
      lastActivityAt: "2026-12-10T01:00:00.000Z",
      legacy: false,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T01:00:00.000Z",
      completedAt: "2026-12-10T01:00:00.000Z",
      closedAt: "2026-12-10T01:00:00.000Z",
    }, null, 2)}\n`;
    const legacyProgressJson = `${JSON.stringify({
      schemaVersion: 1,
      id: "rprog_11111111-2222-4333-8444-555555555555",
      runId,
      status: "completed",
      summary: "历史进展摘要",
      completed: ["已完成调研"],
      inProgress: [],
      nextSteps: [],
      blockers: [],
      decisions: [],
      evidence: [],
      artifacts: [],
      version: 2,
      createdBy: "legacy-agent",
      createdByKind: "external-agent",
      updatedBy: "legacy-agent",
      updatedByKind: "external-agent",
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-10T01:00:00.000Z",
    }, null, 2)}\n`;
    await fs.writeFile(path.join(runDir, "run.json"), legacyRunJson, "utf8");
    await fs.writeFile(path.join(runDir, "progress.json"), legacyProgressJson, "utf8");
    await fs.writeFile(path.join(runDir, "README.md"), "# 历史 Run\n", "utf8");

    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "磁盘兼容测试",
        goal: "验证只读同步折算历史 completed 状态",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `sync-legacy-${Date.now()}`,
      },
    })).topic;

    const listed = structuredContent<{
      items: Array<{ run: { id: string; status: string }; queue: string; progress: { status: string } }>;
    }>(await kernel.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topic.id },
    }));
    const imported = listed.items.find(item => item.run.id === runId);
    expect(imported).toBeDefined();
    expect(imported?.run.status).toBe("active");
    expect(imported?.queue).toBe("active");

    // 严格只读：绝不改写磁盘上的历史 run.json 与 progress.json。
    expect(await fs.readFile(path.join(runDir, "run.json"), "utf8")).toBe(legacyRunJson);
    expect(await fs.readFile(path.join(runDir, "progress.json"), "utf8")).toBe(legacyProgressJson);
  });

  it("SQLite 迁移 0019/0020/0025/0026 把历史状态收敛为 active，并删除进展的待决策与阻塞字段", async () => {
    const db = await KernelDatabase.open(":memory:");
    try {
      db.initialize();
      const now = new Date().toISOString();
      db.connection.prepare(`
        INSERT INTO topics(id, title, goal, workspace_root, workspace_realpath, workspace_key, status, version, owner_kind, owner_id, preferences_json, created_at, updated_at)
        VALUES ('top_00000000-0000-4000-8000-000000000001', '迁移测试', '目标', 'C:/w', 'C:/w', 'c:/w', 'active', 1, 'external-agent', 'a', '{}', ?, ?)
      `).run(now, now);
      db.connection.prepare(`
        INSERT INTO runs(
          id, topic_id, run_type, status, title, goal, slug, categories_json, tags_json,
          directory_path, relative_directory, sequence_number, run_date, version, owner_kind, owner_id,
          candidate_status, created_at, updated_at, last_activity_at
        ) VALUES (
          'run_00000000-0000-4000-8000-000000000002', 'top_00000000-0000-4000-8000-000000000001',
          'explore', 'cancelled', '旧取消 Run', '目标', 'old-cancelled', '[]', '[]',
          'C:/w/runs/explore/old', 'runs/explore/old', 1, '2026-12-10', 1, 'external-agent', 'a',
          'none', ?, ?, ?
        )
      `).run(now, now, now);
      // 模拟旧库 run_progress（未执行 0020 前的旧约束）包含 reviewing 与 blocked 两种行，验证 0020 重建收敛。
      db.connection.exec(`
        DROP TABLE run_progress;
        CREATE TABLE run_progress (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
          topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK (status IN ('not_started', 'in_progress', 'blocked', 'reviewing', 'completed', 'cancelled')),
          awaiting_kind TEXT,
          summary TEXT NOT NULL,
          completed_json TEXT NOT NULL,
          in_progress_json TEXT NOT NULL,
          next_steps_json TEXT NOT NULL,
          blockers_json TEXT NOT NULL,
          decisions_json TEXT NOT NULL,
          evidence_json TEXT NOT NULL,
          artifacts_json TEXT NOT NULL,
          version INTEGER NOT NULL,
          created_by TEXT NOT NULL,
          created_by_kind TEXT NOT NULL,
          updated_by TEXT NOT NULL,
          updated_by_kind TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
      db.connection.prepare(`
        INSERT INTO run_progress(
          id, run_id, topic_id, status, awaiting_kind, summary, completed_json, in_progress_json,
          next_steps_json, blockers_json, decisions_json, evidence_json, artifacts_json,
          version, created_by, created_by_kind, updated_by, updated_by_kind, created_at, updated_at
        ) VALUES (
          'rprog_00000000-0000-4000-8000-000000000002', 'run_00000000-0000-4000-8000-000000000002',
          'top_00000000-0000-4000-8000-000000000001', 'reviewing', 'continue-later', '旧验收中摘要', '[]', '[]',
          '[]', '[]', '[]', '[]', '[]', 1, 'a', 'external-agent', 'a', 'external-agent', ?, ?
        )
      `).run(now, now);

      const runs = new RunRepository(db.connection);
      const progress = new RunProgressRepository(db.connection);
      expect(runs.findById("run_00000000-0000-4000-8000-000000000002")?.status).toBe("active");
      expect(progress.findByRunId("run_00000000-0000-4000-8000-000000000002")?.summary).toBe("旧验收中摘要");

      // 重跑 0019、0020、0025 与 0026 迁移，验证表内行、新约束与列删除彻底收敛。
      db.connection.prepare(
        "DELETE FROM schema_migrations WHERE name IN ('0019-simplify-run-status.sql', '0020-simplify-run-progress-status.sql', '0025-drop-awaiting-kind.sql', '0026-drop-run-progress-status-and-blockers.sql')",
      ).run();
      db.initialize();
      const rawRun = db.connection.prepare("SELECT status FROM runs WHERE id = ?").get("run_00000000-0000-4000-8000-000000000002") as { status: string };
      const rawProgress = db.connection.prepare("SELECT summary FROM run_progress WHERE run_id = ?").get("run_00000000-0000-4000-8000-000000000002") as { summary: string };
      const progressColumns = (db.connection.prepare("PRAGMA table_info(run_progress)").all() as Array<{ name: string }>).map(column => column.name);
      expect(rawRun.status).toBe("active");
      // 0025 删除待决策字段，0026 删除阻塞标记与阻塞项：三列在迁移后都不再存在，行本身保留。
      expect(rawProgress.summary).toBe("旧验收中摘要");
      expect(progressColumns).not.toContain("awaiting_kind");
      expect(progressColumns).not.toContain("status");
      expect(progressColumns).not.toContain("blockers_json");
      // 读路径也不再产出状态或阻塞项。
      expect(progress.findByRunId("run_00000000-0000-4000-8000-000000000002")).not.toHaveProperty("status");
      expect(progress.findByRunId("run_00000000-0000-4000-8000-000000000002")).not.toHaveProperty("blockers");
    } finally {
      db.close();
    }
  });

  it("进展没有状态字段、历史阶段枚举被忽略，正常活跃 Run 补齐自身 README 后健康度为 healthy（无假警报），且桌面端无健康球与验收中徽章", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "进展二元与降噪测试",
        goal: "验证进展二元默认 active 与无假警报健康度",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `binary-progress-topic-${Date.now()}`,
      },
    })).topic;

    const created = structuredContent<{
      run: { id: string; directoryPath: string; disposition: string };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "explore",
        title: "正常活跃 Run",
        goal: "验证补齐自身 README 后不再因未决定变黄",
        workspaceMode: "none",
        idempotencyKey: `binary-progress-run-${Date.now()}`,
        acceptance: ["健康度无假警报"],
      },
    }));
    expect(created.run.disposition).toBe("undecided");

    // 进展没有状态字段：只写描述性事实，回执里也不再出现 status。
    const defaulted = structuredContent<{ receipt: { version: number } }>(await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: 1,
        summary: "只写描述性事实",
      },
    }));
    expect(defaulted.receipt).not.toHaveProperty("status");

    // 历史阶段枚举与阻塞标记都被忽略：不报错，也不会写进进展。
    let version = defaulted.receipt.version;
    for (const legacy of ["not_started", "in_progress", "reviewing", "blocked"] as const) {
      const ignored = structuredContent<{ receipt: { version: number } }>(await kernel.client.invoke({
        name: "research_update_run_progress",
        arguments: {
          runId: created.run.id,
          expectedVersion: version,
          status: legacy,
          blockers: ["不该被记录"],
          summary: `历史 ${legacy} 状态不再生效`,
        },
      }));
      version = ignored.receipt.version;
    }
    const afterLegacy = structuredContent<{ progress: Record<string, unknown> }>(await kernel.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    expect(afterLegacy.progress).not.toHaveProperty("status");
    expect(afterLegacy.progress).not.toHaveProperty("blockers");

    // 补齐 Run 自身 README（不改 disposition，保持 undecided），健康度应为 healthy。
    await fs.writeFile(path.join(created.run.directoryPath, "README.md"), `# 正常活跃 Run

## 目标

验证正常活跃 Run 健康度降噪。

## 范围

仅用于自动化测试。

## 结果

进展正常且无阻塞；验证在保留 disposition 为 undecided 的情况下健康度仍为 healthy，不产生假警报。

## 一级资产

| 资产 | 用途 |
|---|---|
| [contract.json](contract.json) | 契约。 |
| [run.json](run.json) | 元数据。 |
`, "utf8");

    const detail = structuredContent<{
      summary: { health: string; attentionReasons: string[] };
    }>(await kernel.client.invoke({
      name: "research_get_run",
      arguments: { runId: created.run.id },
    }));
    expect(detail.summary.health).toBe("healthy");
    expect(detail.summary.attentionReasons).not.toContain("STALE_ACTIVE");
    expect(detail.summary.attentionReasons).not.toContain("PROGRESS_NOT_STARTED_WITH_ACTIVITY");
    expect(detail.summary.attentionReasons).not.toContain("CANDIDATE_WORKSPACE_RETAINED");

    const appSource = await fs.readFile(path.resolve("desktop/renderer-src/views/TasksView.tsx"), "utf8");
    expect(appSource).not.toContain("run-health-dot");
    expect(appSource).not.toContain("runHealthLabels");
    expect(appSource).not.toContain("验收中");
  });
});
