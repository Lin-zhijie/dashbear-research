import { createHash, randomUUID } from "node:crypto";
import { promises as fs, renameSync } from "node:fs";
import path from "node:path";
import { logKernelEvent } from "../audit/kernel-log.js";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";
import type { KernelDatabase } from "../storage/database.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import type { RunGovernanceService } from "./run-governance-service.js";
import { readRunSettings } from "./run-settings.js";

const ACTOR = "kernel:archive-cleanup";
const DAY = 86_400_000;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

function eligible(run: RunRecord, cutoff: number) {
  return run.status === "archived" && run.favorite !== true && run.syncOrigin === "local"
    && !run.directoryMissing && !!run.archivedAt && Date.parse(run.archivedAt) <= cutoff;
}

// Require the exact directory produced by archive(), including its physical location.
// Never follow a replacement junction in runs, archive, the category or the Run itself.
async function archiveRoot(topic: TopicRecord) {
  const root = path.join(topic.workspaceRoot, "runs", "archive");
  if (await fs.realpath(root) !== path.join(await fs.realpath(topic.workspaceRoot), "runs", "archive")) {
    throw new Error("归档根目录已重定向");
  }
  return root;
}

export class ArchiveCleanup {
  private readonly runs: RunRepository;
  private readonly topics: TopicRepository;
  private readonly records: RunGovernanceRepository;

  constructor(private readonly database: KernelDatabase, private readonly governance: RunGovernanceService,
    private readonly configPath: string) {
    this.runs = new RunRepository(database.connection);
    this.topics = new TopicRepository(database.connection);
    this.records = new RunGovernanceRepository(database.connection);
  }

  async sweep(now = new Date(), options: { shouldStop?: () => boolean } = {}) {
    const deleted: string[] = [];
    const settings = await readRunSettings(this.configPath);
    if (!settings.cleanupEnabled) return deleted;
    if (options.shouldStop?.()) return deleted;
    await this.retryPending();
    const cutoff = now.getTime() - settings.retentionDays * DAY;
    if (!Number.isFinite(cutoff) || cutoff < 0) return deleted;
    const changed = new Map<string, TopicRecord>();
    for (const run of this.runs.listExpiredArchives(new Date(cutoff).toISOString())) {
      if (options.shouldStop?.()) break;
      try {
        const topic = this.topics.findById(run.topicId);
        if (!topic || topic.status !== "active" || !eligible(run, cutoff)) continue;
        const root = await archiveRoot(topic);
        await this.verifyArchive(topic, run, root);
        // Settings and favorites may change while reading the filesystem.
        const latest = await readRunSettings(this.configPath);
        if (!latest.cleanupEnabled || latest.retentionDays !== settings.retentionDays) break;
        const id = this.detach(run, topic, root, cutoff, now.toISOString());
        if (!id) continue;
        changed.set(topic.id, topic);
        this.governance.sync.invalidateTopic(topic.id);
        deleted.push(run.id);
        await this.removeDetached(topic, id);
        logKernelEvent("run.archive_expired", { runId: run.id, topicId: topic.id });
      } catch (error) {
        logKernelEvent("run.archive_cleanup_failed", { runId: run.id, reason: String(error) });
      }
    }
    for (const topic of changed.values()) {
      await this.governance.refreshIndexes(topic).catch(error =>
        logKernelEvent("run.archive_index_failed", { topicId: topic.id, reason: String(error) }));
    }
    return deleted;
  }

  private async verifyArchive(topic: TopicRecord, run: RunRecord, root: string) {
    const name = path.basename(run.directoryPath);
    const category = run.archiveCategory;
    if (!category || !["adopted", "daily", "lessons"].includes(category) || !name || name === "." || name === ".."
      || run.relativeDirectory !== ["runs", "archive", category, name].join("/")
      || run.directoryPath !== path.join(root, category, name)
      || await fs.realpath(run.directoryPath) !== path.join(await fs.realpath(root), category, name)) {
      throw new Error("归档路径不匹配");
    }
    const mirror = JSON.parse(await fs.readFile(path.join(run.directoryPath, "run.json"), "utf8"));
    const raw = await fs.readFile(path.join(run.directoryPath, "manifest.json"), "utf8");
    const manifest = JSON.parse(raw);
    const op = this.records.findArchiveOperation(manifest.operationId);
    if (mirror.id !== run.id || mirror.status !== "archived" || mirror.archivedAt !== run.archivedAt
      || manifest.runId !== run.id || manifest.topicId !== topic.id || manifest.category !== category
      || op?.state !== "completed" || op.runId !== run.id || op.targetDirectory !== run.directoryPath
      || op.manifestSha256 !== hash(raw)) throw new Error("归档记录与磁盘不一致");
  }

  private detach(run: RunRecord, topic: TopicRecord, root: string, cutoff: number, deletedAt: string) {
    const id = "tomb_" + randomUUID();
    const staging = path.join(root, ".expired-" + id);
    let moved = false;
    try {
      return this.database.immediate(() => {
        const current = this.runs.findById(run.id);
        const active = this.topics.findById(topic.id);
        if (!current || !eligible(current, cutoff) || current.version !== run.version
          || current.archivedAt !== run.archivedAt || current.directoryPath !== run.directoryPath
          || active?.status !== "active" || active.workspaceRoot !== topic.workspaceRoot) return;
        this.records.insertTombstone({
          id, runId: run.id, topicId: topic.id, title: run.title, status: run.status,
          directoryPath: run.directoryPath, relativeDirectory: run.relativeDirectory,
          reason: "归档保留期已满", deletedBy: ACTOR, deletedByKind: "user-ui", deletedAt,
          snapshot: { ...this.records.snapshot(run), pendingRemoval: true },
        });
        this.topics.insertAudit({
          eventId: "evt_" + randomUUID(), traceId: "trc_" + randomUUID(), callerId: ACTOR, callerKind: "user-ui",
          action: "RUN_ARCHIVE_EXPIRED", topicId: topic.id, fromVersion: run.version, inputDigest: hash(id),
          details: { runId: run.id, archivedAt: run.archivedAt, tombstoneId: id }, createdAt: deletedAt,
        });
        // Parent IDs are optional projections. Keep surviving children and their files intact.
        this.database.connection.prepare("UPDATE runs SET parent_run_id = NULL WHERE parent_run_id = ?").run(run.id);
        this.runs.deleteRunGraph(run.id);
        // Only the rename runs under the write lock. Delete the tree asynchronously after commit.
        renameSync(run.directoryPath, staging);
        moved = true;
        return id;
      });
    } catch (error) {
      if (moved) renameSync(staging, run.directoryPath);
      throw error;
    }
  }

  private async removeDetached(topic: TopicRecord, id: string) {
    if (!/^tomb_[a-f0-9-]{36}$/.test(id)) throw new Error("清理记录无效");
    const dir = path.join(await archiveRoot(topic), ".expired-" + id);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    this.database.connection.prepare(
      "UPDATE run_tombstones SET snapshot_json = json_remove(snapshot_json, '$.pendingRemoval') WHERE id = ?"
    ).run(id);
  }

  private async retryPending() {
    const rows = this.database.connection.prepare(
      "SELECT id, topic_id FROM run_tombstones WHERE deleted_by = ? AND json_extract(snapshot_json, '$.pendingRemoval') = 1"
    ).all(ACTOR) as { id: string; topic_id: string }[];
    for (const row of rows) {
      try {
        const topic = this.topics.findById(row.topic_id);
        if (topic?.status === "active") await this.removeDetached(topic, row.id);
      } catch (error) {
        logKernelEvent("run.archive_cleanup_retry_failed", { tombstoneId: row.id, reason: String(error) });
      }
    }
  }
}
