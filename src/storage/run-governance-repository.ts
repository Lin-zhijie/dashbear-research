import type Database from "better-sqlite3";
import type { ArchiveCategory, RunRecord } from "../domain/run.js";

export interface RunTombstone {
  id: string;
  runId: string;
  topicId: string;
  title: string;
  status: string;
  directoryPath: string;
  relativeDirectory: string;
  reason: string;
  deletedBy: string;
  deletedByKind: string;
  snapshot: Record<string, unknown>;
  deletedAt: string;
}

export interface WorkspaceReleaseRecord {
  id: string;
  runId: string;
  topicId: string;
  baseCommit: string;
  snapshotTree: string;
  patchPath?: string;
  manifestPath?: string;
  sha256?: string;
  affectedPaths: string[];
  reason: string;
  releasedBy: string;
  releasedByKind: string;
  createdAt: string;
}

export interface ArchiveOperationRecord {
  id: string;
  runId: string;
  topicId: string;
  state: "intent" | "moving" | "manifested" | "completed" | "failed";
  category: ArchiveCategory;
  summary: string;
  sourceDirectory: string;
  targetDirectory: string;
  manifestSha256?: string;
  error?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

interface TombstoneRow {
  id: string;
  run_id: string;
  topic_id: string;
  title: string;
  status: string;
  directory_path: string;
  relative_directory: string;
  reason: string;
  deleted_by: string;
  deleted_by_kind: string;
  snapshot_json: string;
  deleted_at: string;
}

interface ReleaseRow {
  id: string;
  run_id: string;
  topic_id: string;
  base_commit: string;
  snapshot_tree: string;
  patch_path: string | null;
  manifest_path: string | null;
  sha256: string | null;
  affected_paths_json: string;
  reason: string;
  released_by: string;
  released_by_kind: string;
  created_at: string;
}

interface ArchiveOperationRow {
  id: string;
  run_id: string;
  topic_id: string;
  state: ArchiveOperationRecord["state"];
  category: ArchiveCategory;
  summary: string;
  source_directory: string;
  target_directory: string;
  manifest_sha256: string | null;
  error_json: string | null;
  created_at: string;
  updated_at: string;
}

function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

export class RunGovernanceRepository {
  constructor(private readonly db: Database.Database) {}

  /** 仅保留产出前首次正文摘要，并发接续不能覆盖更早的观察。 */
  observeReport(runId: string, digest: string): void {
    this.db.prepare("INSERT OR IGNORE INTO run_report_observations(run_id, body_digest) VALUES (?, ?)")
      .run(runId, digest);
  }

  firstReportDigest(runId: string): string | undefined {
    const row = this.db.prepare("SELECT body_digest FROM run_report_observations WHERE run_id = ?")
      .get(runId) as { body_digest: string } | undefined;
    return row?.body_digest;
  }

  insertTombstone(input: Omit<RunTombstone, "id"> & { id: string }): RunTombstone {
    this.db.prepare(`
      INSERT INTO run_tombstones(
        id, run_id, topic_id, title, status, directory_path, relative_directory,
        reason, deleted_by, deleted_by_kind, snapshot_json, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.runId,
      input.topicId,
      input.title,
      input.status,
      input.directoryPath,
      input.relativeDirectory,
      input.reason,
      input.deletedBy,
      input.deletedByKind,
      JSON.stringify(input.snapshot),
      input.deletedAt,
    );
    return this.findTombstone(input.id)!;
  }

  findTombstone(id: string): RunTombstone | undefined {
    const row = this.db.prepare("SELECT * FROM run_tombstones WHERE id = ?").get(id) as TombstoneRow | undefined;
    return row === undefined ? undefined : this.tombstoneFromRow(row);
  }

  listTombstones(topicId: string): RunTombstone[] {
    return (this.db.prepare(
      "SELECT * FROM run_tombstones WHERE topic_id = ? ORDER BY deleted_at DESC, id DESC",
    ).all(topicId) as TombstoneRow[]).map(row => this.tombstoneFromRow(row));
  }

  insertWorkspaceRelease(input: WorkspaceReleaseRecord): WorkspaceReleaseRecord {
    this.db.prepare(`
      INSERT INTO run_workspace_releases(
        id, run_id, topic_id, base_commit, snapshot_tree, patch_path, manifest_path,
        sha256, affected_paths_json, reason, released_by, released_by_kind, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.runId,
      input.topicId,
      input.baseCommit,
      input.snapshotTree,
      input.patchPath ?? null,
      input.manifestPath ?? null,
      input.sha256 ?? null,
      JSON.stringify(input.affectedPaths),
      input.reason,
      input.releasedBy,
      input.releasedByKind,
      input.createdAt,
    );
    return this.listWorkspaceReleases(input.runId)[0]!;
  }

  /** Run 目录改名后重新指向新目录中的同一快照文件；未提供的字段保持原值。 */
  updateWorkspaceReleasePaths(input: { id: string; patchPath?: string; manifestPath?: string }): void {
    this.db.prepare(`
      UPDATE run_workspace_releases
      SET patch_path = COALESCE(?, patch_path), manifest_path = COALESCE(?, manifest_path)
      WHERE id = ?
    `).run(input.patchPath ?? null, input.manifestPath ?? null, input.id);
  }

  listWorkspaceReleases(runId: string): WorkspaceReleaseRecord[] {
    return (this.db.prepare(
      "SELECT * FROM run_workspace_releases WHERE run_id = ? ORDER BY created_at DESC, id DESC",
    ).all(runId) as ReleaseRow[]).map(row => ({
      id: row.id,
      runId: row.run_id,
      topicId: row.topic_id,
      baseCommit: row.base_commit,
      snapshotTree: row.snapshot_tree,
      ...(optional(row.patch_path) === undefined ? {} : { patchPath: row.patch_path! }),
      ...(optional(row.manifest_path) === undefined ? {} : { manifestPath: row.manifest_path! }),
      ...(optional(row.sha256) === undefined ? {} : { sha256: row.sha256! }),
      affectedPaths: JSON.parse(row.affected_paths_json) as string[],
      reason: row.reason,
      releasedBy: row.released_by,
      releasedByKind: row.released_by_kind,
      createdAt: row.created_at,
    }));
  }

  insertArchiveOperation(input: ArchiveOperationRecord): ArchiveOperationRecord {
    this.db.prepare(`
      INSERT INTO run_archive_operations(
        id, run_id, topic_id, state, category, summary, source_directory,
        target_directory, manifest_sha256, error_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.runId,
      input.topicId,
      input.state,
      input.category,
      input.summary,
      input.sourceDirectory,
      input.targetDirectory,
      input.manifestSha256 ?? null,
      input.error === undefined ? null : JSON.stringify(input.error),
      input.createdAt,
      input.updatedAt,
    );
    return this.findArchiveOperation(input.id)!;
  }

  updateArchiveOperation(input: {
    id: string;
    state: ArchiveOperationRecord["state"];
    manifestSha256?: string;
    error?: Record<string, unknown>;
    updatedAt: string;
  }): ArchiveOperationRecord {
    const current = this.findArchiveOperation(input.id);
    if (current === undefined) throw new Error(`archive operation disappeared: ${input.id}`);
    this.db.prepare(`
      UPDATE run_archive_operations
      SET state = ?, manifest_sha256 = ?, error_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      input.state,
      input.manifestSha256 ?? current.manifestSha256 ?? null,
      input.error === undefined
        ? (current.error === undefined ? null : JSON.stringify(current.error))
        : JSON.stringify(input.error),
      input.updatedAt,
      input.id,
    );
    return this.findArchiveOperation(input.id)!;
  }

  findArchiveOperation(id: string): ArchiveOperationRecord | undefined {
    const row = this.db.prepare("SELECT * FROM run_archive_operations WHERE id = ?").get(id) as ArchiveOperationRow | undefined;
    return row === undefined ? undefined : this.archiveOperationFromRow(row);
  }

  listArchiveOperations(runId: string): ArchiveOperationRecord[] {
    return (this.db.prepare(
      "SELECT * FROM run_archive_operations WHERE run_id = ? ORDER BY created_at DESC, id DESC",
    ).all(runId) as ArchiveOperationRow[]).map(row => this.archiveOperationFromRow(row));
  }

  snapshot(run: RunRecord): Record<string, unknown> {
    return {
      id: run.id,
      topicId: run.topicId,
      runType: run.runType,
      status: run.status,
      title: run.title,
      goal: run.goal,
      relativeDirectory: run.relativeDirectory,
      disposition: run.disposition,
      version: run.version,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      archivedAt: run.archivedAt,
    };
  }

  private tombstoneFromRow(row: TombstoneRow): RunTombstone {
    return {
      id: row.id,
      runId: row.run_id,
      topicId: row.topic_id,
      title: row.title,
      status: row.status,
      directoryPath: row.directory_path,
      relativeDirectory: row.relative_directory,
      reason: row.reason,
      deletedBy: row.deleted_by,
      deletedByKind: row.deleted_by_kind,
      snapshot: JSON.parse(row.snapshot_json) as Record<string, unknown>,
      deletedAt: row.deleted_at,
    };
  }

  private archiveOperationFromRow(row: ArchiveOperationRow): ArchiveOperationRecord {
    return {
      id: row.id,
      runId: row.run_id,
      topicId: row.topic_id,
      state: row.state,
      category: row.category,
      summary: row.summary,
      sourceDirectory: row.source_directory,
      targetDirectory: row.target_directory,
      ...(optional(row.manifest_sha256) === undefined ? {} : { manifestSha256: row.manifest_sha256! }),
      ...(optional(row.error_json) === undefined ? {} : { error: JSON.parse(row.error_json!) as Record<string, unknown> }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
