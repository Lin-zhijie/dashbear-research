import type Database from "better-sqlite3";
import {
  BUILTIN_OVERRIDE_GUIDANCE_SOURCE,
  GLOBAL_GUIDANCE_FLOW_TOPIC_ID,
  isBuiltinGuidanceEntry,
  type GuidanceCategoryRecord,
  type GuidanceEntryRecord,
  type GuidanceEntryView,
  type GuidanceQueryRecord,
  type GuidanceStatus,
} from "../domain/guidance.js";

// 旧库中桌面预览也曾以普通查询入库。时间线和课题统计须在截取或聚合前排除它们。
const learningQueryFilter = "category != 'admin' AND caller_kind != 'user-ui'";

interface CategoryRow {
  id: string;
  slug: string;
  title: string;
  description: string;
  use_when: string;
  task_types_json: string;
  status: GuidanceStatus;
  priority: number;
  version: number;
  created_by: string;
  created_by_kind: string;
  updated_by: string;
  updated_by_kind: string;
  created_at: string;
  updated_at: string;
}

interface EntryRow {
  id: string;
  category_id: string;
  slug: string;
  title: string;
  summary: string;
  content_path: string;
  task_types_json: string;
  stages_json: string;
  artifact_types_json: string;
  triggers_json: string;
  prerequisites_json: string;
  acceptance_checks_json: string;
  status: GuidanceStatus;
  version: number;
  source: string;
  created_by: string;
  created_by_kind: string;
  updated_by: string;
  updated_by_kind: string;
  created_at: string;
  updated_at: string;
  category_slug?: string;
  category_title?: string;
  category_status?: GuidanceStatus;
}

interface QueryRow {
  id: string;
  caller_id: string;
  caller_kind: string;
  category: string;
  topic_id: string | null;
  entry_id: string | null;
  task_type: string | null;
  stage: string | null;
  artifact_type: string | null;
  query_text: string | null;
  returned_entry_ids_json: string;
  created_at: string;
}

export interface TopicQueryStatRow {
  topicId: string | null;
  queryCount: number;
  lastSeenAt: string;
}

function parseStringArray(value: string): string[] {
  const parsed = JSON.parse(value) as unknown;
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
}

function categoryFromRow(row: CategoryRow): GuidanceCategoryRecord {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    useWhen: row.use_when,
    taskTypes: parseStringArray(row.task_types_json),
    status: row.status,
    priority: row.priority,
    version: row.version,
    createdBy: row.created_by,
    createdByKind: row.created_by_kind,
    updatedBy: row.updated_by,
    updatedByKind: row.updated_by_kind,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function entryFromRow(row: EntryRow): GuidanceEntryView {
  const overridden = row.source === BUILTIN_OVERRIDE_GUIDANCE_SOURCE;
  const builtin = isBuiltinGuidanceEntry({ id: row.id, source: row.source });
  return {
    id: row.id,
    categoryId: row.category_id,
    categorySlug: row.category_slug ?? "",
    categoryTitle: row.category_title ?? "",
    categoryStatus: row.category_status ?? "active",
    builtin,
    overridden,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    contentPath: row.content_path,
    taskTypes: parseStringArray(row.task_types_json),
    stages: parseStringArray(row.stages_json),
    artifactTypes: parseStringArray(row.artifact_types_json),
    triggers: parseStringArray(row.triggers_json),
    prerequisites: parseStringArray(row.prerequisites_json),
    acceptanceChecks: parseStringArray(row.acceptance_checks_json),
    status: row.status,
    version: row.version,
    source: row.source,
    createdBy: row.created_by,
    createdByKind: row.created_by_kind,
    updatedBy: row.updated_by,
    updatedByKind: row.updated_by_kind,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function queryFromRow(row: QueryRow): GuidanceQueryRecord {
  return {
    id: row.id,
    callerId: row.caller_id,
    callerKind: row.caller_kind,
    category: row.category,
    ...(row.topic_id === null ? {} : { topicId: row.topic_id }),
    ...(row.entry_id === null ? {} : { entryId: row.entry_id }),
    ...(row.task_type === null ? {} : { taskType: row.task_type }),
    ...(row.stage === null ? {} : { stage: row.stage }),
    ...(row.artifact_type === null ? {} : { artifactType: row.artifact_type }),
    ...(row.query_text === null ? {} : { query: row.query_text }),
    returnedEntryIds: parseStringArray(row.returned_entry_ids_json),
    createdAt: row.created_at,
  };
}

export interface NewGuidanceCategory {
  id: string;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes: string[];
  status: GuidanceStatus;
  priority: number;
  callerId: string;
  callerKind: string;
  createdAt: string;
}

export interface GuidanceCategoryChanges {
  categoryId: string;
  expectedVersion: number;
  slug: string;
  title: string;
  description: string;
  useWhen: string;
  taskTypes: string[];
  status: GuidanceStatus;
  priority: number;
  callerId: string;
  callerKind: string;
  updatedAt: string;
}

export interface NewGuidanceEntry {
  id: string;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  contentPath: string;
  taskTypes: string[];
  stages: string[];
  artifactTypes: string[];
  triggers: string[];
  prerequisites: string[];
  acceptanceChecks: string[];
  status: GuidanceStatus;
  source: string;
  callerId: string;
  callerKind: string;
  createdAt: string;
}

export interface GuidanceEntryChanges {
  entryId: string;
  expectedVersion: number;
  categoryId: string;
  slug: string;
  title: string;
  summary: string;
  contentPath: string;
  taskTypes: string[];
  stages: string[];
  artifactTypes: string[];
  triggers: string[];
  prerequisites: string[];
  acceptanceChecks: string[];
  status: GuidanceStatus;
  source: string;
  callerId: string;
  callerKind: string;
  updatedAt: string;
}

export class GuidanceRepository {
  constructor(private readonly db: Database.Database) {}

  registryVersion(): number {
    return (this.db.prepare(
      "SELECT version FROM guidance_registry WHERE singleton = 1",
    ).get() as { version: number }).version;
  }

  bumpRegistryVersion(updatedAt: string): number {
    this.db.prepare(`
      UPDATE guidance_registry
      SET version = version + 1, updated_at = ?
      WHERE singleton = 1
    `).run(updatedAt);
    return this.registryVersion();
  }

  /** 经验库只维护通用经验：历史遗留的课题作用域记录不再暴露，也不再接受写入。 */
  listCategories(includeInactive: boolean): GuidanceCategoryRecord[] {
    let sql = "SELECT * FROM guidance_categories WHERE scope = 'global'";
    if (!includeInactive) sql += " AND status = 'active'";
    sql += " ORDER BY priority DESC, title, id";
    return (this.db.prepare(sql).all() as CategoryRow[]).map(categoryFromRow);
  }

  findCategoryById(id: string): GuidanceCategoryRecord | undefined {
    const row = this.db.prepare(
      "SELECT * FROM guidance_categories WHERE id = ? AND scope = 'global'",
    ).get(id) as
      | CategoryRow
      | undefined;
    return row === undefined ? undefined : categoryFromRow(row);
  }

  findCategoryBySlug(slug: string): GuidanceCategoryRecord | undefined {
    const row = this.db.prepare(
      "SELECT * FROM guidance_categories WHERE scope = 'global' AND slug = ?",
    ).get(slug) as CategoryRow | undefined;
    return row === undefined ? undefined : categoryFromRow(row);
  }

  insertCategory(input: NewGuidanceCategory): GuidanceCategoryRecord {
    this.db.prepare(`
      INSERT INTO guidance_categories(
        id, scope, topic_id, slug, title, description, use_when, task_types_json, status, priority,
        version, created_by, created_by_kind, updated_by, updated_by_kind,
        created_at, updated_at
      ) VALUES (?, 'global', NULL, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.slug,
      input.title,
      input.description,
      input.useWhen,
      JSON.stringify(input.taskTypes),
      input.status,
      input.priority,
      input.callerId,
      input.callerKind,
      input.callerId,
      input.callerKind,
      input.createdAt,
      input.createdAt,
    );
    return this.findCategoryById(input.id)!;
  }

  updateCategory(input: GuidanceCategoryChanges): GuidanceCategoryRecord {
    const result = this.db.prepare(`
      UPDATE guidance_categories SET
        slug = ?, title = ?, description = ?, use_when = ?, task_types_json = ?,
        status = ?, priority = ?, version = version + 1, updated_by = ?,
        updated_by_kind = ?, updated_at = ?
      WHERE id = ? AND version = ?
    `).run(
      input.slug,
      input.title,
      input.description,
      input.useWhen,
      JSON.stringify(input.taskTypes),
      input.status,
      input.priority,
      input.callerId,
      input.callerKind,
      input.updatedAt,
      input.categoryId,
      input.expectedVersion,
    );
    if (result.changes !== 1) throw new Error("unexpected guidance category update result");
    return this.findCategoryById(input.categoryId)!;
  }

  listEntries(
    categoryId: string | undefined,
    includeInactive: boolean,
  ): GuidanceEntryView[] {
    const values: unknown[] = [];
    let sql = `
      SELECT e.*, c.slug AS category_slug, c.title AS category_title,
        c.status AS category_status
      FROM guidance_entries e
      JOIN guidance_categories c ON c.id = e.category_id
      WHERE c.scope = 'global'
    `;
    if (categoryId !== undefined) {
      sql += " AND e.category_id = ?";
      values.push(categoryId);
    }
    if (!includeInactive) {
      sql += " AND e.status = 'active' AND c.status = 'active'";
    }
    sql += " ORDER BY c.priority DESC, e.updated_at DESC, e.id";
    return (this.db.prepare(sql).all(...values) as EntryRow[]).map(entryFromRow);
  }

  findEntryById(id: string): GuidanceEntryView | undefined {
    const row = this.db.prepare(`
      SELECT e.*, c.slug AS category_slug, c.title AS category_title,
        c.status AS category_status
      FROM guidance_entries e
      JOIN guidance_categories c ON c.id = e.category_id
      WHERE e.id = ? AND c.scope = 'global'
    `).get(id) as EntryRow | undefined;
    return row === undefined ? undefined : entryFromRow(row);
  }

  findEntryBySlug(categoryId: string, slug: string): GuidanceEntryView | undefined {
    const row = this.db.prepare(`
      SELECT e.*, c.slug AS category_slug, c.title AS category_title,
        c.status AS category_status
      FROM guidance_entries e
      JOIN guidance_categories c ON c.id = e.category_id
      WHERE e.category_id = ? AND e.slug = ? AND c.scope = 'global'
    `).get(categoryId, slug) as EntryRow | undefined;
    return row === undefined ? undefined : entryFromRow(row);
  }

  insertEntry(input: NewGuidanceEntry): GuidanceEntryView {
    this.db.prepare(`
      INSERT INTO guidance_entries(
        id, category_id, slug, title, summary, content_path, task_types_json,
        stages_json, artifact_types_json, triggers_json, prerequisites_json,
        acceptance_checks_json, status, version, source, created_by,
        created_by_kind, updated_by, updated_by_kind, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.categoryId,
      input.slug,
      input.title,
      input.summary,
      input.contentPath,
      JSON.stringify(input.taskTypes),
      JSON.stringify(input.stages),
      JSON.stringify(input.artifactTypes),
      JSON.stringify(input.triggers),
      JSON.stringify(input.prerequisites),
      JSON.stringify(input.acceptanceChecks),
      input.status,
      input.source,
      input.callerId,
      input.callerKind,
      input.callerId,
      input.callerKind,
      input.createdAt,
      input.createdAt,
    );
    return this.findEntryById(input.id)!;
  }

  updateEntry(input: GuidanceEntryChanges): GuidanceEntryView {
    const result = this.db.prepare(`
      UPDATE guidance_entries SET
        category_id = ?, slug = ?, title = ?, summary = ?, content_path = ?,
        task_types_json = ?, stages_json = ?, artifact_types_json = ?,
        triggers_json = ?, prerequisites_json = ?, acceptance_checks_json = ?,
        status = ?, source = ?, version = version + 1, updated_by = ?,
        updated_by_kind = ?, updated_at = ?
      WHERE id = ? AND version = ?
    `).run(
      input.categoryId,
      input.slug,
      input.title,
      input.summary,
      input.contentPath,
      JSON.stringify(input.taskTypes),
      JSON.stringify(input.stages),
      JSON.stringify(input.artifactTypes),
      JSON.stringify(input.triggers),
      JSON.stringify(input.prerequisites),
      JSON.stringify(input.acceptanceChecks),
      input.status,
      input.source,
      input.callerId,
      input.callerKind,
      input.updatedAt,
      input.entryId,
      input.expectedVersion,
    );
    if (result.changes !== 1) throw new Error("unexpected guidance entry update result");
    return this.findEntryById(input.entryId)!;
  }

  deleteEntryById(entryId: string): number {
    const result = this.db.prepare("DELETE FROM guidance_entries WHERE id = ?").run(entryId);
    return result.changes;
  }

  insertQuery(record: GuidanceQueryRecord): void {
    this.db.prepare(`
      INSERT INTO guidance_queries(
        id, caller_id, caller_kind, category, scope, topic_id, entry_id,
        task_type, stage, artifact_type, query_text, returned_entry_ids_json,
        created_at
      ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.callerId,
      record.callerKind,
      record.category,
      record.topicId ?? null,
      record.entryId ?? null,
      record.taskType ?? null,
      record.stage ?? null,
      record.artifactType ?? null,
      record.query ?? null,
      JSON.stringify(record.returnedEntryIds),
      record.createdAt,
    );
  }

  listRecentQueries(options: {
    limit?: number;
    sinceIso?: string;
    callerId?: string;
    topicId?: string;
    learningOnly?: boolean;
  } = {}): GuidanceQueryRecord[] {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (options.learningOnly) conditions.push(learningQueryFilter);
    if (options.sinceIso !== undefined && options.sinceIso.trim() !== "") {
      conditions.push("created_at >= ?");
      values.push(options.sinceIso.trim());
    }
    if (options.callerId !== undefined && options.callerId.trim() !== "") {
      conditions.push("caller_id = ?");
      values.push(options.callerId.trim());
    }
    if (options.topicId !== undefined && options.topicId.trim() !== "") {
      const normalizedTopic = options.topicId.trim();
      if (normalizedTopic === GLOBAL_GUIDANCE_FLOW_TOPIC_ID) {
        conditions.push("topic_id IS NULL");
      } else {
        conditions.push("topic_id = ?");
        values.push(normalizedTopic);
      }
    }
    let sql = "SELECT * FROM guidance_queries";
    if (conditions.length > 0) {
      sql += ` WHERE ${conditions.join(" AND ")}`;
    }
    const rawLimit = options.limit ?? 100;
    const limit = Math.min(Math.max(Math.trunc(rawLimit), 1), 1000);
    sql += " ORDER BY created_at DESC, rowid DESC LIMIT ?";
    values.push(limit);
    return (this.db.prepare(sql).all(...values) as QueryRow[]).map(queryFromRow);
  }

  listTopicQueryStats(options: {
    sinceIso?: string;
    callerId?: string;
    learningOnly?: boolean;
  } = {}): TopicQueryStatRow[] {
    const conditions: string[] = [];
    const values: unknown[] = [];
    if (options.learningOnly) conditions.push(learningQueryFilter);
    if (options.sinceIso !== undefined && options.sinceIso.trim() !== "") {
      conditions.push("created_at >= ?");
      values.push(options.sinceIso.trim());
    }
    if (options.callerId !== undefined && options.callerId.trim() !== "") {
      conditions.push("caller_id = ?");
      values.push(options.callerId.trim());
    }
    let sql = `
      SELECT topic_id, COUNT(*) AS query_count, MAX(created_at) AS last_seen_at
      FROM guidance_queries
    `;
    if (conditions.length > 0) {
      sql += ` WHERE ${conditions.join(" AND ")}`;
    }
    sql += " GROUP BY topic_id ORDER BY last_seen_at DESC";
    const rows = this.db.prepare(sql).all(...values) as Array<{
      topic_id: string | null;
      query_count: number;
      last_seen_at: string;
    }>;
    return rows.map(row => ({
      topicId: row.topic_id,
      queryCount: row.query_count,
      lastSeenAt: row.last_seen_at,
    }));
  }

  listTopicTitles(): Map<string, string> {
    const rows = this.db.prepare("SELECT id, title FROM topics").all() as Array<{
      id: string;
      title: string;
    }>;
    return new Map(rows.map(row => [row.id, row.title]));
  }

  listRecentEntryAuditDetails(entryId: string, limit = 10): Array<Record<string, unknown>> {
    const rows = this.db.prepare(`
      SELECT details_json
      FROM guidance_audit
      WHERE entity_kind = 'entry' AND entity_id = ?
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?
    `).all(entryId, limit) as Array<{ details_json: string }>;
    const results: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.details_json) as unknown;
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          results.push(parsed as Record<string, unknown>);
        }
      } catch {
        // Ignore malformed audit details.
      }
    }
    return results;
  }

  insertAudit(input: {
    id: string;
    callerId: string;
    callerKind: string;
    entityKind: "category" | "entry";
    entityId: string;
    action: "created" | "updated";
    fromVersion?: number;
    toVersion: number;
    details: Record<string, unknown>;
    createdAt: string;
  }): void {
    this.db.prepare(`
      INSERT INTO guidance_audit(
        id, caller_id, caller_kind, entity_kind, entity_id, action,
        from_version, to_version, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.id,
      input.callerId,
      input.callerKind,
      input.entityKind,
      input.entityId,
      input.action,
      input.fromVersion ?? null,
      input.toVersion,
      JSON.stringify(input.details),
      input.createdAt,
    );
  }
}
