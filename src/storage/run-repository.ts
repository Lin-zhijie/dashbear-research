import type Database from "better-sqlite3";
import {
  normalizeLegacyRunStatus,
  type ArchiveCategory,
  type PatchRecord,
  type PatchStatus,
  type RunDisposition,
  type RunRecord,
  type RunStatus,
  type RunSyncOrigin,
  type RunType,
} from "../domain/run.js";

interface RunRow {
  id: string;
  topic_id: string;
  run_type: RunType;
  status: string;
  title: string;
  goal: string;
  slug: string;
  categories_json: string;
  tags_json: string;
  directory_path: string;
  relative_directory: string;
  sequence_number: number;
  run_date: string;
  bucket_key: string | null;
  version: number;
  owner_kind: RunRecord["owner"]["kind"];
  owner_id: string;
  base_commit: string | null;
  candidate_path: string | null;
  candidate_status: RunRecord["candidateStatus"];
  archive_category: ArchiveCategory | null;
  delivery_key: string | null;
  parent_run_id: string | null;
  disposition: RunDisposition;
  acceptance_json: string;
  non_goals_json: string;
  last_activity_at: string;
  keep_open: number;
  next_check_at: string | null;
  assignee_id: string | null;
  close_reason: string | null;
  closed_at: string | null;
  reopened_at: string | null;
  legacy: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  archived_at: string | null;
  suspended_at: string | null;
  sync_origin: RunSyncOrigin;
  disk_fingerprint: string | null;
  directory_missing: number;
  favorite: number;
}

interface PatchRow {
  id: string;
  run_id: string;
  title: string;
  slug: string;
  source: PatchRecord["source"];
  base_commit: string;
  patch_path: string;
  manifest_path: string;
  sha256: string;
  status: PatchStatus;
  affected_paths_json: string;
  validation_json: string;
  created_at: string;
  updated_at: string;
  applied_at: string | null;
  reversed_at: string | null;
}

function optional<T>(value: T | null): T | undefined {
  return value === null ? undefined : value;
}

function runFromRow(row: RunRow): RunRecord {
  return {
    id: row.id,
    topicId: row.topic_id,
    runType: row.run_type,
    status: normalizeLegacyRunStatus(row.status) ?? "active",
    title: row.title,
    goal: row.goal,
    slug: row.slug,
    categories: JSON.parse(row.categories_json) as string[],
    tags: JSON.parse(row.tags_json) as string[],
    directoryPath: row.directory_path,
    relativeDirectory: row.relative_directory,
    sequenceNumber: row.sequence_number,
    runDate: row.run_date,
    ...(row.bucket_key === null ? {} : { bucketKey: row.bucket_key }),
    version: row.version,
    owner: { id: row.owner_id, kind: row.owner_kind },
    ...(optional(row.base_commit) === undefined ? {} : { baseCommit: row.base_commit! }),
    ...(optional(row.candidate_path) === undefined ? {} : { candidatePath: row.candidate_path! }),
    candidateStatus: row.candidate_status,
    ...(optional(row.archive_category) === undefined
      ? {}
      : { archiveCategory: row.archive_category! }),
    ...(optional(row.delivery_key) === undefined ? {} : { deliveryKey: row.delivery_key! }),
    ...(optional(row.parent_run_id) === undefined ? {} : { parentRunId: row.parent_run_id! }),
    disposition: row.disposition,
    acceptance: JSON.parse(row.acceptance_json) as string[],
    nonGoals: JSON.parse(row.non_goals_json) as string[],
    lastActivityAt: row.last_activity_at,
    keepOpen: row.keep_open === 1,
    ...(optional(row.next_check_at) === undefined ? {} : { nextCheckAt: row.next_check_at! }),
    ...(optional(row.assignee_id) === undefined ? {} : { assigneeId: row.assignee_id! }),
    ...(optional(row.reopened_at) === undefined ? {} : { reopenedAt: row.reopened_at! }),
    legacy: row.legacy === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(optional(row.archived_at) === undefined ? {} : { archivedAt: row.archived_at! }),
    ...(optional(row.suspended_at) === undefined ? {} : { suspendedAt: row.suspended_at! }),
    syncOrigin: row.sync_origin,
    ...(optional(row.disk_fingerprint) === undefined ? {} : { diskFingerprint: row.disk_fingerprint! }),
    directoryMissing: row.directory_missing === 1,
    favorite: row.favorite === 1,
  };
}

function patchFromRow(row: PatchRow): PatchRecord {
  return {
    id: row.id,
    runId: row.run_id,
    title: row.title,
    slug: row.slug,
    source: row.source,
    baseCommit: row.base_commit,
    patchPath: row.patch_path,
    manifestPath: row.manifest_path,
    sha256: row.sha256,
    status: row.status,
    affectedPaths: JSON.parse(row.affected_paths_json) as string[],
    validation: JSON.parse(row.validation_json) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(optional(row.applied_at) === undefined ? {} : { appliedAt: row.applied_at! }),
    ...(optional(row.reversed_at) === undefined ? {} : { reversedAt: row.reversed_at! }),
  };
}

export interface InsertRunRecord {
  id: string;
  topicId: string;
  runType: RunType;
  title: string;
  goal: string;
  slug: string;
  categories: string[];
  tags: string[];
  directoryPath: string;
  relativeDirectory: string;
  sequenceNumber: number;
  runDate: string;
  bucketKey?: string;
  ownerId: string;
  ownerKind: RunRecord["owner"]["kind"];
  candidateStatus: RunRecord["candidateStatus"];
  deliveryKey?: string;
  parentRunId?: string;
  acceptance: string[];
  nonGoals: string[];
  createdAt: string;
}

export interface SyncRunUpsertRecord {
  id: string;
  topicId: string;
  runType: RunType;
  status: string;
  title: string;
  goal: string;
  slug: string;
  categories: string[];
  tags: string[];
  directoryPath: string;
  relativeDirectory: string;
  sequenceNumber: number;
  runDate: string;
  bucketKey?: string;
  version: number;
  ownerId: string;
  ownerKind: RunRecord["owner"]["kind"];
  baseCommit?: string;
  candidatePath?: string;
  candidateStatus: RunRecord["candidateStatus"];
  archiveCategory?: ArchiveCategory;
  deliveryKey?: string;
  parentRunId?: string;
  disposition: RunDisposition;
  acceptance: string[];
  nonGoals: string[];
  lastActivityAt: string;
  keepOpen: boolean;
  nextCheckAt?: string;
  assigneeId?: string;
  reopenedAt?: string;
  legacy: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
  suspendedAt?: string;
  diskFingerprint: string;
}

export interface RunChanges {
  expectedVersion: number;
  title?: string;
  goal?: string;
  categories?: string[];
  tags?: string[];
  runType?: RunType;
  status?: RunStatus;
  directoryPath?: string;
  relativeDirectory?: string;
  /** 归档回退时换新编号：让后续改动落在当前日期的记录里，而不是很久以前的那一条。 */
  sequenceNumber?: number;
  runDate?: string;
  bucketKey?: string | null;
  baseCommit?: string | null;
  candidatePath?: string | null;
  candidateStatus?: RunRecord["candidateStatus"];
  archiveCategory?: ArchiveCategory | null;
  deliveryKey?: string | null;
  parentRunId?: string | null;
  disposition?: RunDisposition;
  acceptance?: string[];
  nonGoals?: string[];
  lastActivityAt?: string;
  keepOpen?: boolean;
  nextCheckAt?: string | null;
  assigneeId?: string | null;
  reopenedAt?: string | null;
  legacy?: boolean;
  archivedAt?: string | null;
  updatedAt: string;
}

// 预留占用身份和序号，但不属于可接手的活跃池。旧记录没有预留，仍直接可见。
// 在同一条 SQL 中判断，避免读出 Run 后跨过发布或回滚再查预留。
const published = "NOT EXISTS (SELECT 1 FROM run_creation_intents i WHERE i.run_id = runs.id)";
type Visibility = "published" | "registered";

export class RunRepository {
  constructor(private readonly db: Database.Database) {}

  // 课题接续只读已发布的进展投影，不同步目录、不触发治理或归档。
  recentProgress(topicId: string) {
    return this.db.prepare(`
      SELECT runs.id, runs.title, runs.status, p.updated_at AS updatedAt,
        substr(p.summary, 1, 640) AS summary,
        substr(json_extract(p.decisions_json, '$[#-1]'), 1, 300) AS decision,
        substr(json_extract(p.next_steps_json, '$[0]'), 1, 300) AS nextStep
      FROM run_progress p JOIN runs ON runs.id = p.run_id AND runs.topic_id = p.topic_id
      WHERE p.topic_id = ? AND ${published}
      ORDER BY p.updated_at DESC, p.run_id DESC LIMIT 3
    `).all(topicId) as Array<{
      id: string; title: string; status: string; updatedAt: string;
      summary: string; decision: string | null; nextStep: string | null;
    }>;
  }

  // 与 Run 同一事务写入。成功确认和失败回滚都必须匹配预留的原始身份。
  reserveCreation(run: RunRecord, key: string, hash: string) {
    this.db.prepare("INSERT INTO run_creation_intents(topic_id, request_key, request_hash, run_id) VALUES (?, ?, ?, ?)")
      .run(run.topicId, key, hash, run.id);
  }

  releaseCreation(run: RunRecord, key: string, hash: string): boolean {
    return this.db.prepare(`DELETE FROM run_creation_intents
      WHERE topic_id = ? AND request_key = ? AND request_hash = ? AND run_id = ?`)
      .run(run.topicId, key, hash, run.id).changes === 1;
  }

  /** 必须包含同步标记为缺失的行，否则重启会绕开未完成的交付。 */
  pendingCreations(topicId: string) {
    return this.db.prepare(`SELECT i.run_id AS runId, i.request_key AS requestKey, i.request_hash AS requestHash,
        r.delivery_key AS deliveryKey, r.bucket_key AS bucketKey, r.goal, r.relative_directory AS relativeDirectory
      FROM run_creation_intents i JOIN runs r ON i.run_id = r.id WHERE i.topic_id = ?`).all(topicId) as Array<{
        runId: string; requestKey: string; requestHash: string; deliveryKey: string | null;
        bucketKey: string | null; goal: string; relativeDirectory: string;
      }>;
  }

  findById(id: string, visibility: Visibility = "published"): RunRecord | undefined {
    const row = this.db.prepare(
      `SELECT * FROM runs WHERE id = ? ${visibility === "published" ? `AND ${published}` : ""}`,
    ).get(id) as RunRow | undefined;
    return row === undefined ? undefined : runFromRow(row);
  }

  findActiveDaily(topicId: string, bucketKey: string): RunRecord | undefined {
    const row = this.db.prepare(`
      SELECT * FROM runs
      WHERE topic_id = ? AND ${published} AND run_type = 'daily' AND bucket_key = ? AND status = 'active'
    `).get(topicId, bucketKey) as RunRow | undefined;
    return row === undefined ? undefined : runFromRow(row);
  }

  findOpenDaily(topicId: string, bucketKey: string): RunRecord | undefined {
    const row = this.db.prepare(`
      SELECT * FROM runs
      WHERE topic_id = ? AND ${published} AND run_type = 'daily' AND bucket_key = ? AND status <> 'archived'
        AND delivery_key IS NULL AND directory_missing = 0
      ORDER BY created_at DESC LIMIT 1
    `).get(topicId, bucketKey) as RunRow | undefined;
    return row === undefined ? undefined : runFromRow(row);
  }

  listByDeliveryKey(topicId: string, deliveryKey: string): RunRecord[] {
    return (this.db.prepare(
      `SELECT * FROM runs WHERE topic_id = ? AND delivery_key = ? AND ${published} ORDER BY created_at DESC, id DESC`,
    ).all(topicId, deliveryKey) as RunRow[]).map(runFromRow);
  }

  countByStatus(topicId: string, statuses: readonly RunStatus[]): number {
    if (statuses.length === 0) return 0;
    const placeholders = statuses.map(() => "?").join(",");
    const row = this.db.prepare(
      `SELECT COUNT(*) AS count FROM runs WHERE topic_id = ? AND status IN (${placeholders}) AND ${published}`,
    ).get(topicId, ...statuses) as { count: number };
    return row.count;
  }

  listByTopic(topicId: string, visibility: Visibility = "published"): RunRecord[] {
    return (this.db.prepare(
      `SELECT * FROM runs WHERE topic_id = ? ${visibility === "published" ? `AND ${published}` : ""} ORDER BY created_at, id`,
    ).all(topicId) as RunRow[]).map(runFromRow);
  }

  nextSequence(topicId: string, runDate: string): number {
    const row = this.db.prepare(`
      SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next
      FROM runs WHERE topic_id = ? AND run_date = ?
    `).get(topicId, runDate) as { next: number };
    return row.next;
  }

  insert(record: InsertRunRecord): RunRecord {
    this.db.prepare(`
      INSERT INTO runs(
        id, topic_id, run_type, status, title, goal, slug, categories_json, tags_json,
        directory_path, relative_directory, sequence_number, run_date, bucket_key,
        version, owner_kind, owner_id, base_commit,
        candidate_path, candidate_status, archive_category, created_at, updated_at,
        completed_at, archived_at, delivery_key, parent_run_id, disposition,
        acceptance_json, non_goals_json, last_activity_at, next_check_at,
        assignee_id, close_reason, closed_at, reopened_at, legacy
      ) VALUES (
        ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?,
        NULL, NULL, ?, NULL, ?, ?, NULL, NULL, ?, ?, 'undecided', ?, ?, ?,
        NULL, NULL, NULL, NULL, NULL, 0
      )
    `).run(
      record.id,
      record.topicId,
      record.runType,
      record.title,
      record.goal,
      record.slug,
      JSON.stringify(record.categories),
      JSON.stringify(record.tags),
      record.directoryPath,
      record.relativeDirectory,
      record.sequenceNumber,
      record.runDate,
      record.bucketKey ?? null,
      record.ownerKind,
      record.ownerId,
      record.candidateStatus,
      record.createdAt,
      record.createdAt,
      record.deliveryKey ?? null,
      record.parentRunId ?? null,
      JSON.stringify(record.acceptance),
      JSON.stringify(record.nonGoals),
      record.createdAt,
    );
    return this.findById(record.id)!;
  }

  update(runId: string, changes: RunChanges): RunRecord {
    // 创建者在发布前也需要写入已准备的工作区。
    const current = this.findById(runId, "registered");
    if (current === undefined) throw new Error(`run disappeared during update: ${runId}`);
    const result = this.db.prepare(`
      UPDATE runs SET
        title = ?, goal = ?, categories_json = ?, tags_json = ?, run_type = ?,
        status = ?, directory_path = ?, relative_directory = ?, base_commit = ?,
        candidate_path = ?, candidate_status = ?, archive_category = ?,
        completed_at = NULL, archived_at = ?, delivery_key = ?, parent_run_id = ?,
        disposition = ?, acceptance_json = ?, non_goals_json = ?, last_activity_at = ?,
        next_check_at = ?, assignee_id = ?, close_reason = NULL, closed_at = NULL,
        reopened_at = ?, legacy = ?, sequence_number = ?, run_date = ?, bucket_key = ?,
        sync_origin = 'local', directory_missing = 0, keep_open = ?,
        version = version + 1, updated_at = ?
      WHERE id = ? AND version = ?
    `).run(
      changes.title ?? current.title,
      changes.goal ?? current.goal,
      JSON.stringify(changes.categories ?? current.categories),
      JSON.stringify(changes.tags ?? current.tags),
      changes.runType ?? current.runType,
      changes.status ?? current.status,
      changes.directoryPath ?? current.directoryPath,
      changes.relativeDirectory ?? current.relativeDirectory,
      changes.baseCommit === undefined ? current.baseCommit ?? null : changes.baseCommit,
      changes.candidatePath === undefined ? current.candidatePath ?? null : changes.candidatePath,
      changes.candidateStatus ?? current.candidateStatus,
      changes.archiveCategory === undefined
        ? current.archiveCategory ?? null
        : changes.archiveCategory,
      changes.archivedAt === undefined ? current.archivedAt ?? null : changes.archivedAt,
      changes.deliveryKey === undefined ? current.deliveryKey ?? null : changes.deliveryKey,
      changes.parentRunId === undefined ? current.parentRunId ?? null : changes.parentRunId,
      changes.disposition ?? current.disposition,
      JSON.stringify(changes.acceptance ?? current.acceptance),
      JSON.stringify(changes.nonGoals ?? current.nonGoals),
      changes.lastActivityAt ?? current.lastActivityAt,
      changes.nextCheckAt === undefined ? current.nextCheckAt ?? null : changes.nextCheckAt,
      changes.assigneeId === undefined ? current.assigneeId ?? null : changes.assigneeId,
      changes.reopenedAt === undefined ? current.reopenedAt ?? null : changes.reopenedAt,
      changes.legacy === undefined ? (current.legacy ? 1 : 0) : changes.legacy ? 1 : 0,
      changes.sequenceNumber ?? current.sequenceNumber,
      changes.runDate ?? current.runDate,
      changes.bucketKey === undefined ? current.bucketKey ?? null : changes.bucketKey,
      (changes.keepOpen ?? current.keepOpen) ? 1 : 0,
      changes.updatedAt,
      runId,
      changes.expectedVersion,
    );
    if (result.changes !== 1) throw new Error("unexpected run update result");
    return this.findById(runId, "registered")!;
  }

  deleteById(runId: string): void {
    this.db.prepare("DELETE FROM runs WHERE id = ?").run(runId);
  }

  listExpiredArchives(cutoff: string): RunRecord[] {
    const rows = this.db.prepare(`
      SELECT * FROM runs WHERE status = 'archived' AND archived_at <= ?
        AND favorite = 0 AND directory_missing = 0 AND sync_origin = 'local'
      ORDER BY archived_at, id
    `).all(cutoff) as RunRow[];
    return rows.map(runFromRow);
  }

  deleteRunGraph(runId: string): void {
    this.db.prepare("DELETE FROM patches WHERE run_id = ?").run(runId);
    this.db.prepare("DELETE FROM runs WHERE id = ?").run(runId);
  }

  /**
   * 收藏只是独立的查看标记：只翻转这一列，不改版本、不改最后活动时间、
   * 不解除挂起，也不改变同步来源——被收藏的 Run 仍照常留在它原本的队列里。
   */
  setFavorite(runId: string, favorite: boolean): RunRecord | undefined {
    const result = this.db.prepare("UPDATE runs SET favorite = ? WHERE id = ?").run(favorite ? 1 : 0, runId);
    if (result.changes === 0) return undefined;
    return this.findById(runId);
  }

  /** 高频活动只刷新排序时间并解除挂起标记，不改变 Run 版本，避免与 patch/归档乐观锁互相干扰。 */
  touch(runId: string, at: string): void {
    this.db.prepare(
      `UPDATE runs SET
        last_activity_at = CASE WHEN last_activity_at < ? THEN ? ELSE last_activity_at END,
        suspended_at = NULL,
        sync_origin = 'local',
        directory_missing = 0
      WHERE id = ?`,
    ).run(at, at, runId);
  }

  /** 显式将本机接手或写入过的 Run 转为 local，纳入本机自动归档与挂起治理。 */
  markLocal(runId: string): void {
    this.db.prepare(
      "UPDATE runs SET sync_origin = 'local', directory_missing = 0 WHERE id = ?",
    ).run(runId);
  }

  /** 文件检查可以跨过目录迁移。过期路径的结果不能写到新目录上。 */
  setDirectoryMissing(run: RunRecord, missing: boolean): boolean {
    const flag = missing ? 1 : 0;
    const result = this.db.prepare(
      `UPDATE runs SET directory_missing = ? WHERE id = ? AND directory_missing <> ?
        AND version = ? AND directory_path = ? AND ${published}`,
    ).run(flag, run.id, flag, run.version, run.directoryPath);
    return result.changes === 1;
  }

  setDiskFingerprint(runId: string, fingerprint: string | null): void {
    this.db.prepare(
      "UPDATE runs SET disk_fingerprint = ? WHERE id = ?",
    ).run(fingerprint, runId);
  }

  /**
   * 跨端磁盘同步投影：严格按磁盘结构化元数据写入本机 SQLite。
   * 新增记录标记为 imported；已有记录保留其既有 sync_origin（若本机已接手则保持 local）。
   */
  upsertFromSync(record: SyncRunUpsertRecord): { run: RunRecord; action: "inserted" | "updated" } {
    const existing = this.findById(record.id);
    if (existing === undefined) {
      this.db.prepare(`
        INSERT INTO runs(
          id, topic_id, run_type, status, title, goal, slug, categories_json, tags_json,
          directory_path, relative_directory, sequence_number, run_date, bucket_key,
          version, owner_kind, owner_id, base_commit,
          candidate_path, candidate_status, archive_category, created_at, updated_at,
          completed_at, archived_at, delivery_key, parent_run_id, disposition,
          acceptance_json, non_goals_json, last_activity_at, next_check_at,
          assignee_id, close_reason, closed_at, reopened_at, legacy, suspended_at,
          sync_origin, disk_fingerprint, directory_missing, keep_open
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
          'imported', ?, 0, ?
        )
      `).run(
        record.id,
        record.topicId,
        record.runType,
        record.status,
        record.title,
        record.goal,
        record.slug,
        JSON.stringify(record.categories),
        JSON.stringify(record.tags),
        record.directoryPath,
        record.relativeDirectory,
        record.sequenceNumber,
        record.runDate,
        record.bucketKey ?? null,
        Math.max(1, record.version),
        record.ownerKind,
        record.ownerId,
        record.baseCommit ?? null,
        record.candidatePath ?? null,
        record.candidateStatus,
        record.archiveCategory ?? null,
        record.createdAt,
        record.updatedAt,
        null,
        record.archivedAt ?? null,
        record.deliveryKey ?? null,
        record.parentRunId ?? null,
        record.disposition,
        JSON.stringify(record.acceptance),
        JSON.stringify(record.nonGoals),
        record.lastActivityAt,
        record.nextCheckAt ?? null,
        record.assigneeId ?? null,
        null,
        null,
        record.reopenedAt ?? null,
        record.legacy ? 1 : 0,
        record.suspendedAt ?? null,
        record.diskFingerprint,
        record.keepOpen ? 1 : 0,
      );
      return { run: this.findById(record.id)!, action: "inserted" };
    }
    this.db.prepare(`
      UPDATE runs SET
        topic_id = ?, run_type = ?, status = ?, title = ?, goal = ?, slug = ?,
        categories_json = ?, tags_json = ?, directory_path = ?, relative_directory = ?,
        sequence_number = ?, run_date = ?, bucket_key = ?, version = ?,
        owner_kind = ?, owner_id = ?,
        base_commit = ?, candidate_path = ?, candidate_status = ?, archive_category = ?,
        created_at = ?, updated_at = ?, completed_at = ?, archived_at = ?,
        delivery_key = ?, parent_run_id = ?, disposition = ?,
        acceptance_json = ?, non_goals_json = ?, last_activity_at = ?, next_check_at = ?,
        assignee_id = ?, close_reason = ?, closed_at = ?, reopened_at = ?,
        legacy = ?, suspended_at = ?, disk_fingerprint = ?, directory_missing = 0, keep_open = ?
      WHERE id = ?
    `).run(
      record.topicId,
      record.runType,
      record.status,
      record.title,
      record.goal,
      record.slug,
      JSON.stringify(record.categories),
      JSON.stringify(record.tags),
      record.directoryPath,
      record.relativeDirectory,
      record.sequenceNumber,
      record.runDate,
      record.bucketKey ?? null,
      Math.max(1, record.version),
      record.ownerKind,
      record.ownerId,
      record.baseCommit ?? null,
      record.candidatePath ?? null,
      record.candidateStatus,
      record.archiveCategory ?? null,
      record.createdAt,
      record.updatedAt,
      null,
      record.archivedAt ?? null,
      record.deliveryKey ?? null,
      record.parentRunId ?? null,
      record.disposition,
      JSON.stringify(record.acceptance),
      JSON.stringify(record.nonGoals),
      record.lastActivityAt,
      record.nextCheckAt ?? null,
      record.assigneeId ?? null,
      null,
      null,
      record.reopenedAt ?? null,
      record.legacy ? 1 : 0,
      record.suspendedAt ?? null,
      record.diskFingerprint,
      record.keepOpen ? 1 : 0,
      record.id,
    );
    return { run: this.findById(record.id)!, action: "updated" };
  }

  /** 挂起标记不改变 Run 版本，避免给进行中的乐观锁写入制造新的冲突。 */
  markSuspended(runId: string, at: string): boolean {
    const result = this.db.prepare(
      "UPDATE runs SET suspended_at = ? WHERE id = ? AND suspended_at IS NULL AND status = 'active' AND keep_open = 0",
    ).run(at, runId);
    return result.changes === 1;
  }

  clearSuspended(runId: string): boolean {
    const result = this.db.prepare(
      "UPDATE runs SET suspended_at = NULL WHERE id = ? AND suspended_at IS NOT NULL",
    ).run(runId);
    return result.changes === 1;
  }

  /**
   * 可自动归档的候选：尚未归档、未挂起，且最后活动时间早于截止时间。
   * 是否真的归档由 AutoArchiveService 按队列判定：只有活跃池（没有未应用 patch）的
   * Run 才会被自动归档。计时一律按最后活动时间，不按创建时间。
   */
  listAutoArchivable(cutoff: string, topicIds?: readonly string[]): RunRecord[] {
    if (topicIds !== undefined && topicIds.length === 0) return [];
    const values: unknown[] = [cutoff];
    let sql = `SELECT * FROM runs
      WHERE status <> 'archived' AND ${published}
        AND keep_open = 0
        AND suspended_at IS NULL
        AND sync_origin = 'local'
        AND directory_missing = 0
        AND last_activity_at <= ?`;
    if (topicIds !== undefined) {
      sql += ` AND topic_id IN (${topicIds.map(() => "?").join(", ")})`;
      values.push(...topicIds);
    }
    sql += " ORDER BY last_activity_at, id";
    return (this.db.prepare(sql).all(...values) as RunRow[]).map(runFromRow);
  }

  /**
   * 可自动挂起的候选：尚未归档、尚未挂起、超过截止时间，且没有排在未来的检查计划。
   * 是否真的挂起由 SuspendService 按队列判定：存在未应用 patch 的 Run 才会挂起。
   */
  listSuspendable(cutoff: string, now: string, topicIds?: readonly string[]): RunRecord[] {
    if (topicIds !== undefined && topicIds.length === 0) return [];
    const values: unknown[] = [cutoff, now];
    let sql = `SELECT * FROM runs
      WHERE status <> 'archived' AND ${published}
        AND keep_open = 0
        AND suspended_at IS NULL
        AND sync_origin = 'local'
        AND directory_missing = 0
        AND last_activity_at < ?
        AND (next_check_at IS NULL OR next_check_at <= ?)`;
    if (topicIds !== undefined) {
      sql += ` AND topic_id IN (${topicIds.map(() => "?").join(", ")})`;
      values.push(...topicIds);
    }
    sql += " ORDER BY last_activity_at, id";
    return (this.db.prepare(sql).all(...values) as RunRow[]).map(runFromRow);
  }

  list(options: {
    topicIds: readonly string[];
    runType?: RunType;
    status?: RunStatus;
    limit: number;
    cursor?: { activityAt: string; id: string };
  }): RunRecord[] {
    if (options.topicIds.length === 0) return [];
    const placeholders = options.topicIds.map(() => "?").join(",");
    const values: unknown[] = [...options.topicIds];
    let sql = `SELECT * FROM runs WHERE topic_id IN (${placeholders}) AND ${published}`;
    if (options.runType !== undefined) {
      sql += " AND run_type = ?";
      values.push(options.runType);
    }
    if (options.status !== undefined) {
      sql += " AND status = ?";
      values.push(options.status);
    }
    if (options.cursor !== undefined) {
      sql += " AND (last_activity_at < ? OR (last_activity_at = ? AND id < ?))";
      values.push(options.cursor.activityAt, options.cursor.activityAt, options.cursor.id);
    }
    sql += " ORDER BY last_activity_at DESC, id DESC LIMIT ?";
    values.push(options.limit);
    return (this.db.prepare(sql).all(...values) as RunRow[]).map(runFromRow);
  }

  insertPatch(record: PatchRecord): PatchRecord {
    this.db.prepare(`
      INSERT INTO patches(
        id, run_id, title, slug, source, base_commit, patch_path, manifest_path,
        sha256, status, affected_paths_json, validation_json, created_at, updated_at,
        applied_at, reversed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.runId,
      record.title,
      record.slug,
      record.source,
      record.baseCommit,
      record.patchPath,
      record.manifestPath,
      record.sha256,
      record.status,
      JSON.stringify(record.affectedPaths),
      JSON.stringify(record.validation),
      record.createdAt,
      record.updatedAt,
      record.appliedAt ?? null,
      record.reversedAt ?? null,
    );
    return this.findPatchById(record.id)!;
  }

  upsertPatchFromSync(record: PatchRecord): PatchRecord {
    const existing = this.findPatchById(record.id);
    if (existing === undefined) return this.insertPatch(record);
    this.db.prepare(`
      UPDATE patches SET
        run_id = ?, title = ?, slug = ?, source = ?, base_commit = ?,
        patch_path = ?, manifest_path = ?, sha256 = ?, status = ?,
        affected_paths_json = ?, validation_json = ?, created_at = ?,
        updated_at = ?, applied_at = ?, reversed_at = ?
      WHERE id = ?
    `).run(
      record.runId,
      record.title,
      record.slug,
      record.source,
      record.baseCommit,
      record.patchPath,
      record.manifestPath,
      record.sha256,
      record.status,
      JSON.stringify(record.affectedPaths),
      JSON.stringify(record.validation),
      record.createdAt,
      record.updatedAt,
      record.appliedAt ?? null,
      record.reversedAt ?? null,
      record.id,
    );
    return this.findPatchById(record.id)!;
  }

  /** Remove one patch record during create() compensation after a failed publish. */
  deletePatch(patchId: string): void {
    this.db.prepare("DELETE FROM patches WHERE id = ?").run(patchId);
  }

  findPatchById(patchId: string): PatchRecord | undefined {
    const row = this.db.prepare("SELECT * FROM patches WHERE id = ?").get(patchId) as
      | PatchRow
      | undefined;
    return row === undefined ? undefined : patchFromRow(row);
  }

  /** 队列分类只读状态，不反序列化补丁内容、校验记录和路径。 */
  /** One projection for the visible topic page, without reading Run documents or touching the filesystem. */
  activityByTopic(topicIds: string[]) {
    if (!topicIds.length) return [];
    return this.db.prepare(`
      SELECT topic_id, MAX(last_activity_at) AS latest,
        COUNT(*) FILTER (WHERE status = 'active' AND suspended_at IS NULL) AS pending,
        COUNT(*) FILTER (WHERE status = 'active' AND suspended_at IS NULL AND EXISTS (
          SELECT 1 FROM patches p WHERE p.run_id = runs.id AND p.status <> 'applied'
        )) AS unlanded
      FROM runs WHERE topic_id IN (${topicIds.map(() => "?").join(",")}) AND ${published}
      GROUP BY topic_id
    `).all(...topicIds) as { topic_id: string; latest: string; pending: number; unlanded: number }[];
  }

  patchStatesByRun(topicId: string): Map<string, { status: PatchStatus }[]> {
    const rows = this.db.prepare(`
      SELECT p.run_id, p.status FROM patches p JOIN runs r ON r.id = p.run_id
      WHERE r.topic_id = ? AND r.status = 'active'
    `).all(topicId) as { run_id: string; status: PatchStatus }[];
    const grouped = new Map<string, { status: PatchStatus }[]>();
    for (const row of rows) {
      const states = grouped.get(row.run_id) ?? [];
      states.push({ status: row.status });
      grouped.set(row.run_id, states);
    }
    return grouped;
  }

  /** 归档任务不参与队列状态查询，只按当前导航页的 ID 批量计数。 */
  patchCountsByRun(runIds: string[]): Map<string, number> {
    if (!runIds.length) return new Map();
    const rows = this.db.prepare(`
      SELECT run_id, COUNT(*) AS total FROM patches
      WHERE run_id IN (${runIds.map(() => "?").join(",")}) GROUP BY run_id
    `).all(...runIds) as { run_id: string; total: number }[];
    return new Map(rows.map(row => [row.run_id, row.total]));
  }

  activePatchPaths(topicId: string): Map<string, Set<string>> {
    const rows = this.db.prepare(`
      SELECT p.run_id, p.affected_paths_json FROM patches p JOIN runs r ON r.id = p.run_id
      WHERE r.topic_id = ? AND r.status = 'active'
    `).all(topicId) as { run_id: string; affected_paths_json: string }[];
    const paths = new Map<string, Set<string>>();
    for (const row of rows) {
      for (const file of JSON.parse(row.affected_paths_json) as string[]) {
        const owners = paths.get(file) ?? new Set<string>();
        owners.add(row.run_id);
        paths.set(file, owners);
      }
    }
    return paths;
  }

  listPatches(runId: string): PatchRecord[] {
    return (this.db.prepare(
      "SELECT * FROM patches WHERE run_id = ? ORDER BY created_at, id",
    ).all(runId) as PatchRow[]).map(patchFromRow);
  }

  updatePatch(input: {
    patchId: string;
    status?: PatchStatus;
    validation?: Record<string, unknown>;
    appliedAt?: string | null;
    reversedAt?: string | null;
    /** Run 目录改名后重新指向新目录中的同一文件。 */
    patchPath?: string;
    manifestPath?: string;
    updatedAt: string;
  }): PatchRecord {
    const current = this.findPatchById(input.patchId);
    if (current === undefined) throw new Error(`patch disappeared during update: ${input.patchId}`);
    this.db.prepare(`
      UPDATE patches SET
        status = ?, validation_json = ?, applied_at = ?, reversed_at = ?,
        patch_path = ?, manifest_path = ?, updated_at = ?
      WHERE id = ?
    `).run(
      input.status ?? current.status,
      JSON.stringify(input.validation ?? current.validation),
      input.appliedAt === undefined ? current.appliedAt ?? null : input.appliedAt,
      input.reversedAt === undefined ? current.reversedAt ?? null : input.reversedAt,
      input.patchPath ?? current.patchPath,
      input.manifestPath ?? current.manifestPath,
      input.updatedAt,
      input.patchId,
    );
    return this.findPatchById(input.patchId)!;
  }
}
