import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
          "# 治理测试 Run",
          "",
          "## 目标",
          "",
          "验证 Run 治理门禁。",
          "",
          "## 范围",
          "",
          "仅用于自动化测试。",
          "",
          "## 结果",
          "",
          "治理门禁、队列状态和归档完整性均已经通过自动化验证。",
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
      title: "Run 治理测试",
      goal: "验证队列、门禁和对账",
      workspaceRoot: k.workspaceA,
      preferences: {},
      idempotencyKey: `governance-topic-${Date.now()}-${Math.random()}`,
    },
  })).topic;
}

describe("Run governance", { timeout: 30000 }, () => {
  it("creates a Run without acceptance or delivery key, reuses semantic deliveries and only warns about the active pool", async () => {
    kernel = await startTestKernel();
    const topic = await createTopic(kernel);

    // 验收标准只是推荐信息：为空也必须能创建 Run。
    const missingAcceptance = structuredContent<{ run: { id: string } }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "缺少验收",
          goal: "没有验收标准也可以开始",
          workspaceMode: "none",
          idempotencyKey: "governance-missing-acceptance",
          deliveryKey: "governance-missing-acceptance",
          acceptance: [],
        },
      }),
    );
    expect(missingAcceptance.run.id).toMatch(/^run_/);

    // 交付键同样不再强制。
    const missingDelivery = structuredContent<{ run: { id: string } }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "缺少交付键",
          goal: "没有交付键也可以开始",
          workspaceMode: "none",
          idempotencyKey: "governance-missing-delivery",
          acceptance: ["交付键是推荐信息"],
        },
      }),
    );
    expect(missingDelivery.run.id).toMatch(/^run_/);

    const first = structuredContent<{ run: { id: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "语义交付",
          goal: "同一个交付目标",
          workspaceMode: "none",
          idempotencyKey: "governance-delivery-0001",
          deliveryKey: "governance-delivery",
          acceptance: ["相同交付键只对应一个 Run"],
        },
      }),
    );
    const replay = structuredContent<{ run: { id: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "语义交付重试",
          goal: "同一个交付目标",
          workspaceMode: "none",
          idempotencyKey: "governance-delivery-0002",
          deliveryKey: "governance-delivery",
          acceptance: ["相同交付键只对应一个 Run"],
        },
      }),
    );
    expect(replay.reused).toBe(true);
    expect(replay.run.id).toBe(first.run.id);

    // 交付键相同但目标不同：内核不再返回“目标冲突”门禁错误，而是直接新建一个 Run。
    const conflicting = structuredContent<{ run: { id: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "语义冲突",
          goal: "另一个目标",
          workspaceMode: "none",
          idempotencyKey: "governance-delivery-conflict",
          deliveryKey: "governance-delivery",
          acceptance: ["目标不同就新建 Run"],
        },
      }),
    );
    expect(conflicting.reused).toBe(false);
    expect(conflicting.run.id).not.toBe(first.run.id);

    // 多个 Run 共用同一交付键后，原目标仍然复用原来的 Run，而不是最近的那个。
    const replayAfterConflict = structuredContent<{ run: { id: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "语义交付再次重试",
          goal: "同一个交付目标",
          workspaceMode: "none",
          idempotencyKey: "governance-delivery-0003",
          deliveryKey: "governance-delivery",
          acceptance: ["相同交付键只对应一个 Run"],
        },
      }),
    );
    expect(replayAfterConflict.reused).toBe(true);
    expect(replayAfterConflict.run.id).toBe(first.run.id);

    // 换一个交付键就能正常新建另一个 Run。
    const otherDelivery = structuredContent<{ run: { id: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "change",
          title: "另一个交付",
          goal: "另一个目标",
          workspaceMode: "none",
          idempotencyKey: "governance-delivery-other",
          deliveryKey: "governance-delivery-other",
          acceptance: ["不同交付键对应不同 Run"],
        },
      }),
    );
    expect(otherDelivery.reused).toBe(false);
    expect(otherDelivery.run.id).not.toBe(first.run.id);

    for (let index = 2; index <= 5; index += 1) {
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "explore",
          title: `并行探索 ${index}`,
          goal: `探索路线 ${index}`,
          workspaceMode: "none",
          idempotencyKey: `governance-wip-${index}`,
          deliveryKey: `governance-wip-${index}`,
          acceptance: ["活跃池提示可验证"],
        },
      });
    }
    // 活跃池不再有数量上限：内核只提示池子里已有可接手的 Run，不阻止新建。
    const limited = structuredContent<{ run: { id: string }; warnings: string[] }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "explore",
          title: "第六个并行 Run",
          goal: "超过建议数量仍然可以创建",
          workspaceMode: "none",
          idempotencyKey: "governance-wip-limit",
          deliveryKey: "governance-wip-limit",
          acceptance: ["超过建议数量只提示不阻塞"],
        },
      }),
    );
    expect(limited.run.id).toMatch(/^run_/);
    expect(limited.warnings.some(item => item.includes("可以接手的 Run"))).toBe(true);

    const forced = structuredContent<{ run: { id: string } }>(await kernel.client.invoke({
      name: "research_create_run",
      arguments: {
        topicId: topic.id,
        runType: "explore",
        title: "显式声明继续新建",
        goal: "记录继续新建的理由",
        workspaceMode: "none",
        idempotencyKey: "governance-wip-force",
        deliveryKey: "governance-wip-force",
        acceptance: ["突破理由进入审计"],
        forceReason: "测试治理上限的显式突破路径",
      },
    }));
    expect(forced.run.id).toMatch(/^run_/);
  });

  it("reuses one daily bucket and rejects legacy final progress statuses", async () => {
    kernel = await startTestKernel();
    const topic = await createTopic(kernel);
    const created = structuredContent<{ run: { id: string; version: number }; readmes: ReadmeInfo[] }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "daily",
          title: "每日治理",
          goal: "整理当天事项",
          workspaceMode: "none",
          idempotencyKey: "governance-daily-0001",
          acceptance: ["同日 bucket 复用"],
        },
      }),
    );
    await completeReadmes(created.readmes);
    const progress = structuredContent<{ receipt: { version: number } }>(
      await kernel.client.invoke({
        name: "research_update_run_progress",
        arguments: {
          runId: created.run.id,
          expectedVersion: 1,
          status: "active",
          summary: "正在整理",
          completed: [],
          inProgress: ["整理事项"],
          nextSteps: [],
              decisions: [],
          evidence: [],
          artifacts: [],
        },
      }),
    );

    // 历史阶段枚举与阻塞标记已从进展模型中删除：传了也会被忽略，不报错也不写进进展。
    const legacyFieldsIgnored = await kernel.client.invoke({
      name: "research_update_run_progress",
      arguments: {
        runId: created.run.id,
        expectedVersion: progress.receipt.version,
        status: "completed",
        blockers: ["历史阻塞项"],
        summary: "历史状态与阻塞项不再生效",
        completed: [],
        inProgress: [],
        nextSteps: [],
        decisions: [],
        evidence: [],
        artifacts: [],
      },
    });
    expect(legacyFieldsIgnored.isError === true).toBe(false);
    const readBack = structuredContent<{ progress: Record<string, unknown> }>(await kernel.client.invoke({
      name: "research_get_run_progress",
      arguments: { runId: created.run.id },
    }));
    expect(readBack.progress).not.toHaveProperty("status");
    expect(readBack.progress).not.toHaveProperty("blockers");

    const reused = structuredContent<{ run: { id: string; status: string }; reused: boolean }>(
      await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "daily",
          title: "每日治理续办",
          goal: "继续整理新增事项",
          workspaceMode: "none",
          idempotencyKey: "governance-daily-0002",
          acceptance: ["未归档的 daily 按同日 bucket 复用"],
        },
      }),
    );
    expect(reused.reused).toBe(true);
    expect(reused.run).toMatchObject({ id: created.run.id, status: "active" });
  });

  it("returns queue summaries and reconciles unregistered directories and archive drift", async () => {
    kernel = await startTestKernel();
    execFileSync("git", ["init"], { cwd: kernel.workspaceA, windowsHide: true });
    const topic = await createTopic(kernel);
    const ui = await connectTestClient(kernel.running.endpoint, TOKEN_UI);
    try {
      const created = structuredContent<{
        run: { id: string; version: number; directoryPath: string };
        readmes: ReadmeInfo[];
      }>(await kernel.client.invoke({
        name: "research_create_run",
        arguments: {
          topicId: topic.id,
          runType: "daily",
          title: "归档完整性",
          goal: "验证归档 manifest 对账",
          workspaceMode: "none",
          idempotencyKey: "governance-archive-0001",
          acceptance: ["归档漂移可检测和修订"],
        },
      }));
      const listed = structuredContent<{
        items: Array<{ run: { id: string }; queue: string; health: string; allowedActions: string[] }>;
        queueCounts: Record<string, number>;
        total: number;
      }>(await kernel.client.invoke({
        name: "research_list_runs",
        arguments: { topicId: topic.id, queue: "active", includeArchived: true, limit: 20 },
      }));
      expect(listed.total).toBe(1);
      expect(listed.queueCounts.active).toBe(1);
      expect(listed.items[0]).toMatchObject({ queue: "active", health: "warning" });
      expect(listed.items[0]?.allowedActions).toContain("research_update_run");

      const unregistered = path.join(kernel.workspaceA, "runs", "change", "legacy-unregistered");
      await fs.mkdir(unregistered, { recursive: true });
      await fs.writeFile(path.join(unregistered, "README.md"), "# Legacy\n", "utf8");
      const dryRun = structuredContent<{
        counts: { unregisteredDirectories: number };
        unregistered: Array<{ relativeDirectory: string }>;
      }>(await kernel.client.invoke({
        name: "research_reconcile_runs",
        arguments: {
          topicId: topic.id,
          dryRun: true,
          repairIndexes: false,
          quarantineUnregistered: false,
          reason: "治理测试只读对账",
        },
      }));
      expect(dryRun.counts.unregisteredDirectories).toBe(1);
      expect(dryRun.unregistered[0]?.relativeDirectory).toContain("legacy-unregistered");

      // 对账修复不再要求 user-ui：外部 Agent 也能应用。
      const agentApply = structuredContent<{ applied: string[] }>(
        await kernel.client.invoke({
          name: "research_reconcile_runs",
          arguments: {
            topicId: topic.id,
            dryRun: false,
            repairIndexes: true,
            quarantineUnregistered: false,
              reason: "Agent 应用对账修复",
          },
        }),
      );
      expect(Array.isArray(agentApply.applied)).toBe(true);

      await completeReadmes(created.readmes);
      const updated = structuredContent<{ receipt: { version: number } }>(await ui.invoke({
        name: "research_update_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: created.run.version,
          patch: { disposition: "daily" },
        },
      }));
      const archived = structuredContent<{ archivePath: string }>(await ui.invoke({
        name: "research_archive_run",
        arguments: {
          runId: created.run.id,
          expectedVersion: updated.receipt.version,
          category: "daily",
          summary: "治理测试归档",
        },
      }));
      await fs.appendFile(path.join(archived.archivePath, "README.md"), "\n归档后漂移。\n", "utf8");

      const afterArchive = structuredContent<{ counts: Record<string, number> } & Record<string, unknown>>(
        await ui.invoke({
          name: "research_reconcile_runs",
          arguments: {
            topicId: topic.id,
            dryRun: true,
            repairIndexes: false,
            quarantineUnregistered: false,
            reason: "核对归档不再有完整性核对",
          },
        }),
      );
      // 归档完整性核对已删除：对账不再返回归档清单，也没有归档漂移/缺失计数。
      expect(afterArchive).not.toHaveProperty("archive");
      expect(afterArchive.counts).not.toHaveProperty("archiveDrift");
      expect(afterArchive.counts).not.toHaveProperty("archiveMissing");

      const archivedDetail = structuredContent<{
        summary: { queue: string; attentionReasons: string[] } & Record<string, unknown>;
      }>(await ui.invoke({ name: "research_get_run", arguments: { runId: created.run.id } }));
      expect(archivedDetail.summary).not.toHaveProperty("archive");
      expect(archivedDetail.summary.queue).toBe("archived");
      expect(archivedDetail.summary.attentionReasons).not.toContain("ARCHIVE_INTEGRITY_DRIFT");

      const applied = structuredContent<{ applied: string[] }>(await ui.invoke({
        name: "research_reconcile_runs",
        arguments: {
          topicId: topic.id,
          dryRun: false,
          repairIndexes: true,
          quarantineUnregistered: true,
          reason: "治理测试应用对账修复",
        },
      }));
      expect(applied.applied).toEqual(expect.arrayContaining([expect.stringContaining("quarantine:")]));
      await expect(fs.stat(unregistered)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fs.stat(path.join(kernel.workspaceA, "runs", "unregistered", "legacy-unregistered"))).toBeTruthy();
    } finally {
      await ui.close();
    }
  });
});
