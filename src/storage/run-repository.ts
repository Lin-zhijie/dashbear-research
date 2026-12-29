import type Database from "better-sqlite3";
import {
  type PatchRecord,
  type PatchStatus,
  type RunRecord,
  type RunSyncOrigin,
  type RunType,
} from "../domain/run.js";

interface RunRow {
  id: string;
  topic_id: string;
  run_type: RunType;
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
  delivery_key: string | null;
  parent_run_id: string | null;
  acceptance_json: string;
  non_goals_json: string;
  last_activity_at: string;
  assignee_id: string | null;
  legacy: number;
  created_at: string;
  updated_at: string;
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
    ...(optional(row.delivery_key) === undefined ? {} : { deliveryKey: row.delivery_key! }),
    ...(optional(row.parent_run_id) === undefined ? {} : { parentRunId: row.parent_run_id! }),
    acceptance: JSON.parse(row.acceptance_json) as string[],
    nonGoals: JSON.parse(row.non_goals_json) as string[],
    lastActivityAt: row.last_activity_at,
    ...(optional(row.assignee_id) === undefined ? {} : { assigneeId: row.assignee_id! }),
    legacy: row.legacy === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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
  deliveryKey?: string;
  parentRunId?: string;
  acceptance: string[];
  nonGoals: string[];
  lastActivityAt: string;
  assigneeId?: string;
  legacy: boolean;
  createdAt: string;
  updatedAt: string;
  diskFingerprint: string;
}

export interface RunChanges {
  expectedVersion: number;
  title?: string;
  goal?: string;
  categories?: string[];
  tags?: string[];
  runType?: RunType;
  directoryPath?: string;
  relativeDirectory?: string;
  sequenceNumber?: number;
  runDate?: string;
  bucketKey?: string | null;
  baseCommit?: string | null;
  candidatePath?: string | null;
  candidateStatus?: RunRecord["candidateStatus"];
  deliveryKey?: string | null;
  parentRunId?: string | null;
  acceptance?: string[];
  nonGoals?: string[];
  lastActivityAt?: string;
  assigneeId?: string | null;
  legacy?: boolean;
  updatedAt: string;
}

// 预留占用身份和序号，但不属于可接手的已发布列表。旧记录没有预留，仍直接可见。
// 在同一条 SQL 中判断，避免读出 Run 后跨过发布或回滚再查预留。
const published = "NOT EXISTS (SELECT 1 FROM run_creation_intents i WHERE i.run_id = runs.id)";
type Visibility = "published" | "registered";

export function activityWindow(timeZone = process.env.DASHBEAR_TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone, now = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
  });
  const wallTime = (ms: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(ms).map(p => [p.type, Number(p.value)]));
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour, parts.minute, parts.second);
  };
  const target = new Date(wallTime(now.getTime()));
  target.setUTCHours(0, 0, 0, 0);
  target.setUTCDate(target.getUTCDate() - 6);
  // Re-evaluate the offset at local midnight, including weeks spanning a DST change.
  let start = target.getTime();
  for (let i = 0; i < 2; i++) start += target.getTime() - wallTime(start);
  return { windowStart: new Date(start).toISOString(), asOf: now.toISOString() };
}

export class RunRepository {
  constructor(private readonly db: Database.Database) {}

  // 课题接续只读已发布的进展投影，不同步目录。
  recentProgress(topicId: string) {
    return this.db.prepare(`
      SELECT runs.id, runs.title, p.updated_at AS updatedAt,
        substr(p.summary, 1, 640) AS summary,
        substr(json_extract(p.decisions_json, '$[#-1]'), 1, 300) AS decision,
        substr(json_extract(p.next_steps_json, '$[0]'), 1, 300) AS nextStep
      FROM run_progress p JOIN runs ON runs.id = p.run_id AND runs.topic_id = p.topic_id
      WHERE p.topic_id = ? AND ${published}
      ORDER BY p.updated_at DESC, p.run_id DESC LIMIT 3
    `).all(topicId) as Array<{
      id: string; title: string; updatedAt: string;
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

  findUniqueDaily(topicId: string, bucketKey: string): RunRecord | undefined {
    const rows = this.db.prepare(`
      SELECT * FROM runs
      WHERE topic_id = ? AND ${published} AND run_type = 'daily' AND bucket_key = ?
        AND delivery_key IS NULL AND directory_missing = 0
      LIMIT 2
    `).all(topicId, bucketKey) as RunRow[];
    return rows.length === 1 ? runFromRow(rows[0]!) : undefined;
  }

  listByDeliveryKey(topicId: string, deliveryKey: string): RunRecord[] {
    return (this.db.prepare(
      `SELECT * FROM runs WHERE topic_id = ? AND delivery_key = ? AND ${published} ORDER BY created_at DESC, id DESC`,
    ).all(topicId, deliveryKey) as RunRow[]).map(runFromRow);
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
        id, topic_id, run_type, title, goal, slug, categories_json, tags_json,
        directory_path, relative_directory, sequence_number, run_date, bucket_key,
        version, owner_kind, owner_id, candidate_status, created_at, updated_at,
        delivery_key, parent_run_id, acceptance_json, non_goals_json, last_activity_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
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
        directory_path = ?, relative_directory = ?, base_commit = ?,
        candidate_path = ?, candidate_status = ?, delivery_key = ?, parent_run_id = ?,
        acceptance_json = ?, non_goals_json = ?, last_activity_at = MAX(last_activity_at, ?),
        assignee_id = ?, legacy = ?, sequence_number = ?, run_date = ?, bucket_key = ?,
        sync_origin = 'local', directory_missing = 0,
        version = version + 1, updated_at = ?
      WHERE id = ? AND version = ?
    `).run(
      changes.title ?? current.title,
      changes.goal ?? current.goal,
      JSON.stringify(changes.categories ?? current.categories),
      JSON.stringify(changes.tags ?? current.tags),
      changes.runType ?? current.runType,
      changes.directoryPath ?? current.directoryPath,
      changes.relativeDirectory ?? current.relativeDirectory,
      changes.baseCommit === undefined ? current.baseCommit ?? null : changes.baseCommit,
      changes.candidatePath === undefined ? current.candidatePath ?? null : changes.candidatePath,
      changes.candidateStatus ?? current.candidateStatus,
      changes.deliveryKey === undefined ? current.deliveryKey ?? null : changes.deliveryKey,
      changes.parentRunId === undefined ? current.parentRunId ?? null : changes.parentRunId,
      JSON.stringify(changes.acceptance ?? current.acceptance),
      JSON.stringify(changes.nonGoals ?? current.nonGoals),
      changes.lastActivityAt ?? current.lastActivityAt,
      changes.assigneeId === undefined ? current.assigneeId ?? null : changes.assigneeId,
      changes.legacy === undefined ? (current.legacy ? 1 : 0) : changes.legacy ? 1 : 0,
      changes.sequenceNumber ?? current.sequenceNumber,
      changes.runDate ?? current.runDate,
      changes.bucketKey === undefined ? current.bucketKey ?? null : changes.bucketKey,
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


  deleteRunGraph(runId: string): void {
    this.db.prepare("DELETE FROM patches WHERE run_id = ?").run(runId);
    this.db.prepare("DELETE FROM runs WHERE id = ?").run(runId);
  }

  /**
   * 收藏保护整条 Run：只翻转这一列，不改版本和最后活动时间，也不改变同步来源。
   */
  setFavorite(runId: string, favorite: boolean): RunRecord | undefined {
    const result = this.db.prepare("UPDATE runs SET favorite = ? WHERE id = ?").run(favorite ? 1 : 0, runId);
    if (result.changes === 0) return undefined;
    return this.findById(runId);
  }

  /** 工作活动只刷新排序时间，不改变 Run 版本，避免与 Patch 乐观锁互相干扰。 */
  touch(runId: string, at: string): void {
    this.db.prepare(
      `UPDATE runs SET
        last_activity_at = CASE WHEN last_activity_at < ? THEN ? ELSE last_activity_at END,
        sync_origin = 'local',
        directory_missing = 0
      WHERE id = ?`,
    ).run(at, at, runId);
  }

  /** 显式将本机接手或写入过的 Run 转为 local，可按本机设置清理。 */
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
    this.db.prepare(`
      INSERT INTO runs(
        id, topic_id, run_type, title, goal, slug, categories_json, tags_json,
        directory_path, relative_directory, sequence_number, run_date, bucket_key,
        version, owner_kind, owner_id, base_commit, candidate_path, candidate_status,
        created_at, updated_at, delivery_key, parent_run_id, acceptance_json, non_goals_json,
        last_activity_at, assignee_id, legacy, disk_fingerprint, sync_origin
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'imported'
      )
      ON CONFLICT(id) DO UPDATE SET
        run_type=excluded.run_type, title=excluded.title, goal=excluded.goal, slug=excluded.slug,
        categories_json=excluded.categories_json, tags_json=excluded.tags_json,
        directory_path=excluded.directory_path, relative_directory=excluded.relative_directory,
        sequence_number=excluded.sequence_number, run_date=excluded.run_date, bucket_key=excluded.bucket_key,
        version=excluded.version, owner_kind=excluded.owner_kind, owner_id=excluded.owner_id,
        base_commit=excluded.base_commit, candidate_path=excluded.candidate_path,
        candidate_status=excluded.candidate_status, updated_at=excluded.updated_at,
        delivery_key=excluded.delivery_key, parent_run_id=excluded.parent_run_id,
        acceptance_json=excluded.acceptance_json, non_goals_json=excluded.non_goals_json,
        last_activity_at=MAX(runs.last_activity_at, excluded.last_activity_at),
        assignee_id=excluded.assignee_id, legacy=excluded.legacy,
        disk_fingerprint=excluded.disk_fingerprint, directory_missing=0
      WHERE runs.topic_id=excluded.topic_id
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
        Math.max(1, record.version),
        record.ownerKind,
        record.ownerId,
        record.baseCommit ?? null,
        record.candidatePath ?? null,
        record.candidateStatus,
        record.createdAt,
        record.updatedAt,
        record.deliveryKey ?? null,
        record.parentRunId ?? null,
        JSON.stringify(record.acceptance),
        JSON.stringify(record.nonGoals),
        record.lastActivityAt,
        record.assigneeId ?? null,
        record.legacy ? 1 : 0,
        record.diskFingerprint,
    );
    return { run: this.findById(record.id)!, action: existing ? "updated" : "inserted" };
  }

  page(options: {
    topicIds: string[]; runType?: RunType; favorite?: boolean; search?: string;
    sortBy: "activity" | "created"; direction: "asc" | "desc"; limit: number;
    cursor?: { time: string; id: string }; window: ReturnType<typeof activityWindow>;
  }) {
    const args: (string | number)[] = [...options.topicIds];
    const scope = options.topicIds.length === 1 ? "topic_id = ?" :
      options.topicIds.length ? 'topic_id IN (' + options.topicIds.map(() => '?').join(',') + ')' : '0';
    const base = scope + ' AND ' + published;
    const { windowStart, asOf } = options.window;
    const stats = this.db.prepare(`
      SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE last_activity_at BETWEEN ? AND ?) AS recent
      FROM runs WHERE ${base}
    `).get(windowStart, asOf, ...args) as { total: number; recent: number };
    let where = base;
    if (options.runType) { where += " AND run_type = ?"; args.push(options.runType); }
    if (options.favorite !== undefined) { where += " AND favorite = ?"; args.push(Number(options.favorite)); }
    if (options.search) {
      where += ` AND (instr(lower(title), ?) OR instr(lower(goal), ?) OR instr(lower(slug), ?)
          OR instr(lower(id), ?) OR instr(lower(delivery_key), ?)
          OR EXISTS (SELECT 1 FROM json_each(tags_json) WHERE instr(lower(value), ?))
          OR EXISTS (SELECT 1 FROM json_each(categories_json) WHERE instr(lower(value), ?)))`;
      args.push(...Array<string>(7).fill(options.search));
    }
    const total = where === base ? stats.total :
      (this.db.prepare("SELECT COUNT(*) FROM runs WHERE " + where).pluck().get(...args) as number);
    const field = options.sortBy === "created" ? "created_at" : "last_activity_at";
    const asc = options.direction === "asc";
    const order = asc ? "ASC" : "DESC";
    // Missing legacy timestamps use the epoch. Keep them last even in ascending order.
    const unknown = "1970-01-01T00:00:00.000Z";
    const missing = field + " = '" + unknown + "'";
    if (options.cursor) {
      const {time, id} = options.cursor;
      const after = "(" + field + ", id) " + (asc ? ">" : "<") + " (?, ?)";
      if (asc && time === unknown) {
        where += " AND " + missing + " AND id > ?";
        args.push(id);
      } else {
        where += " AND (" + after + (asc ? " OR " + missing : "") + ")";
        args.push(time, id);
      }
    }
    const byTime = (asc ? missing + ", " : "") + field + " " + order;
    const rows = !options.limit ? [] : this.db.prepare(`
      SELECT * FROM runs WHERE ${where} ORDER BY ${byTime}, id ${order} LIMIT ?
    `).all(...args, options.limit + 1) as RunRow[];
    return { total, stats: { ...stats, ...options.window },
      page: rows.slice(0, options.limit).map(runFromRow), hasMore: rows.length > options.limit };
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
  activityByTopic(topicIds: string[], window = activityWindow()) {
    if (!topicIds.length) return [];
    return this.db.prepare(`
      SELECT topic_id, MAX(last_activity_at) AS latest, COUNT(*) AS total,
        COUNT(*) FILTER (WHERE last_activity_at BETWEEN ? AND ?) AS recent
      FROM runs WHERE topic_id IN (${topicIds.map(() => "?").join(",")}) AND ${published}
      GROUP BY topic_id
    `).all(window.windowStart, window.asOf, ...topicIds) as { topic_id: string; latest: string; total: number; recent: number }[];
  }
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
      WHERE r.topic_id = ? AND (p.status IN ('created','validated') OR r.candidate_status = 'prepared' OR EXISTS (
        SELECT 1 FROM run_claims c WHERE c.run_id = r.id
      ))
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
