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

describe("Run 不再记录生命周期，兼容旧镜像和数据库", { timeout: 30000 }, () => {
  it("拒绝旧字段写入，创建、详情与空接续不返回旧状态或队列", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "状态简化测试",
        goal: "核实任务没有阶段字段",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `simplify-topic-${Date.now()}`,
      },
    })).topic;

    const created = structuredContent<{
      run: { id: string; version: number; createdAt: string; lastActivityAt: string };
      cleanupPolicy: Record<string, unknown>;
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "explore",
        title: "样本探索",
        goal: "验证检索与原地接续",
        workspaceMode: "none",
        idempotencyKey: `simplify-run-${Date.now()}`,
        acceptance: ["不生成任务状态字段"],
      },
    }));
    expect(created.run.lastActivityAt).toBe(created.run.createdAt);
    expect(created.cleanupPolicy).toEqual({
      tmpCleanupEnabled: true, tmpIdleHours: 24, cleanupEnabled: false, retentionDays: 30,
    });
    const obsolete = { status: "active", keepOpen: true, disposition: "adopted", nextCheckAt: null };
    for (const [field, value] of Object.entries(obsolete)) {
      expect(created.run).not.toHaveProperty(field);
      const update = await kernel.client.invoke({
        name: "research_update_run",
        arguments: { runId: created.run.id, expectedVersion: created.run.version, patch: { [field]: value } },
      });
      expect(update.isError).toBe(true);
    }
    const resumed = structuredContent<{ run: typeof created.run; cleanupPolicy: unknown }>(await kernel.client.invoke({
      name: "research_resume_run", arguments: { runId: created.run.id, claim: false },
    }));
    expect(resumed.run).toMatchObject({ version: created.run.version, lastActivityAt: created.run.lastActivityAt });
    expect(resumed.cleanupPolicy).toEqual(created.cleanupPolicy);
    for (const key of ["reopened", "resumedFromSuspend", "restoredFromArchive"]) expect(resumed).not.toHaveProperty(key);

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
    for (const key of ["queue", "health", "suspended", "suspendedAt", "signals.archiveUrgency"]) {
      expect(detail.summary).not.toHaveProperty(key);
    }
  });

  it("跨端只读同步忽略旧版任务与进展阶段，不改写磁盘镜像", async () => {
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
        goal: "验证只读同步忽略历史阶段字段",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `sync-legacy-${Date.now()}`,
      },
    })).topic;

    const listed = structuredContent<{
      items: Array<{ run: { id: string; lastActivityAt: string }; progress: { summary: string } }>;
    }>(await kernel.client.invoke({
      name: "research_list_runs",
      arguments: { topicId: topic.id },
    }));
    const imported = listed.items.find(item => item.run.id === runId);
    expect(imported).toBeDefined();
    expect(imported?.run).not.toHaveProperty("status");
    expect(imported?.run.lastActivityAt).toBe("2026-12-10T01:00:00.000Z");
    expect(imported).not.toHaveProperty("queue");
    expect(imported?.progress.summary).toBe("历史进展摘要");
    expect(imported?.progress).not.toHaveProperty("status");

    // 严格只读：绝不改写磁盘上的历史 run.json 与 progress.json。
    expect(await fs.readFile(path.join(runDir, "run.json"), "utf8")).toBe(legacyRunJson);
    expect(await fs.readFile(path.join(runDir, "progress.json"), "utf8")).toBe(legacyProgressJson);
  });

  it("从真实旧库迁移，保留进展与版本，按实质进展回填活动时间，删除历史阶段字段", async () => {
    const db = await KernelDatabase.open(":memory:");
    try {
      // 使用旧版实际表结构与索引插入样本，再交由内核执行剩余迁移。
      const dir = path.resolve("src/storage/migrations");
      db.connection.pragma("foreign_keys = ON");
      db.connection.exec("CREATE TABLE schema_migrations(name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const name of (await fs.readdir(dir)).filter(name => name.endsWith(".sql") && name < "0019").sort()) {
        db.connection.exec(await fs.readFile(path.join(dir, name), "utf8"));
        db.connection.prepare("INSERT INTO schema_migrations VALUES (?, ?)").run(name, new Date().toISOString());
      }
      const now = "2026-12-10T01:00:00.000Z";
      const later = "2026-12-11T01:00:00.000Z";
      db.connection.prepare(`
        INSERT INTO topics(id, title, goal, workspace_root, workspace_realpath, workspace_key, scope_root, status, version, owner_kind, owner_id, preferences_json, created_at, updated_at)
        VALUES ('top_00000000-0000-4000-8000-000000000001', '迁移测试', '目标', 'C:/w', 'C:/w', 'c:/w', 'C:/w', 'active', 1, 'external-agent', 'a', '{}', ?, ?)
      `).run(now, now);
      db.connection.prepare(`
        INSERT INTO runs(
          id, topic_id, run_type, status, title, goal, slug, categories_json, tags_json,
          directory_path, relative_directory, sequence_number, run_date, version, owner_kind, owner_id,
          candidate_status, policy_version, policy_digest, created_at, updated_at, last_activity_at
        ) VALUES (
          'run_00000000-0000-4000-8000-000000000002', 'top_00000000-0000-4000-8000-000000000001',
          'explore', 'cancelled', '旧取消 Run', '目标', 'old-cancelled', '[]', '[]',
          'C:/w/runs/explore/old', 'runs/explore/old', 1, '2026-12-10', 1, 'external-agent', 'a',
          'none', 1, 'old', ?, ?, ?
        )
      `).run("2026-12-10T00:00:00.000Z", later, later);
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
      db.initialize();
      db.initialize();
      const run = runs.findById("run_00000000-0000-4000-8000-000000000002");
      expect(run).toMatchObject({ lastActivityAt: now, updatedAt: later, version: 1, relativeDirectory: "runs/explore/old" });
      expect(run).not.toHaveProperty("status");
      expect(progress.findByRunId(run!.id)).toMatchObject({ summary: "旧验收中摘要", version: 1 });
      const columns = (table: string) =>
        (db.connection.pragma(`table_info(${table})`) as { name: string }[]).map(column => column.name);
      const runColumns = columns("runs");
      for (const column of ["status", "archive_category", "archived_at", "completed_at", "suspended_at", "keep_open",
        "disposition", "next_check_at", "closed_at", "close_reason", "reopened_at"]) {
        expect(runColumns).not.toContain(column);
      }
      const progressColumns = columns("run_progress");
      for (const column of ["awaiting_kind", "status", "blockers_json"]) expect(progressColumns).not.toContain(column);
      expect(db.connection.pragma("foreign_key_check")).toEqual([]);
      expect(progress.findByRunId("run_00000000-0000-4000-8000-000000000002")).not.toHaveProperty("status");
      expect(progress.findByRunId("run_00000000-0000-4000-8000-000000000002")).not.toHaveProperty("blockers");
    } finally {
      db.close();
    }
  });

  it("历史进展枚举不写入当前进展，桌面端不为任务显示阶段徽章", async () => {
    kernel = await startTestKernel();
    const topic = structuredContent<{ topic: { id: string } }>(await kernel.client.invoke({
      name: "research_create_topic",
      arguments: {
        title: "进展字段测试",
        goal: "验证进展描述性字段",
        workspaceRoot: kernel.workspaceA,
        preferences: {},
        idempotencyKey: `binary-progress-topic-${Date.now()}`,
      },
    })).topic;

    const created = structuredContent<{
      run: { id: string };
    }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "explore",
        title: "历史字段兼容",
        goal: "历史状态字段不进入当前进展",
        workspaceMode: "none",
        idempotencyKey: `binary-progress-run-${Date.now()}`,
        acceptance: ["不保留旧字段"],
      },
    }));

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

    const appSource = await fs.readFile(path.resolve("desktop/renderer-src/views/TasksView.tsx"), "utf8");
    expect(appSource).not.toContain("run-health-dot");
    expect(appSource).not.toContain("runHealthLabels");
    expect(appSource).not.toContain("验收中");
  });
});
