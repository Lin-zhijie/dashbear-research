import { acceptanceAdditionSchema, type AcceptanceHistory, type RunRecord } from "../domain/run.js";
import type Database from "better-sqlite3";
import type { TopicPreferences, TopicRecord, TopicStatus } from "../domain/types.js";

interface TopicRow {
  id: string;
  title: string;
  goal: string;
  workspace_root: string;
  workspace_realpath: string;
  workspace_key: string;
  status: TopicStatus;
  version: number;
  owner_kind: TopicRecord["owner"]["kind"];
  owner_id: string;
  preferences_json: string;
  created_at: string;
  updated_at: string;
}

interface IdempotencyRow {
  request_hash: string;
  response_json: string;
}

export interface NewTopicRecord {
  id: string;
  title: string;
  goal: string;
  workspaceRoot: string;
  workspaceRealpath: string;
  workspaceKey: string;
  ownerId: string;
  ownerKind: TopicRecord["owner"]["kind"];
  preferences: TopicPreferences;
  createdAt: string;
}

export interface TopicUpdateRecord {
  topicId: string;
  expectedVersion: number;
  title?: string;
  goal?: string;
  preferences?: TopicPreferences;
  updatedAt: string;
}

export interface AuditInput {
  eventId: string;
  traceId: string;
  callerId: string;
  callerKind: TopicRecord["owner"]["kind"];
  action: string;
  // 通用记录不属于任何课题，topic_id 写 NULL。
  topicId: string | null;
  fromVersion?: number;
  toVersion?: number;
  inputDigest: string;
  details: Record<string, unknown>;
  createdAt: string;
}

function fromRow(row: TopicRow): TopicRecord {
  return {
    id: row.id,
    title: row.title,
    goal: row.goal,
    workspaceRoot: row.workspace_realpath,
    status: row.status,
    version: row.version,
    owner: { id: row.owner_id, kind: row.owner_kind },
    preferences: JSON.parse(row.preferences_json) as TopicPreferences,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    workspaceKey: row.workspace_key,
  };
}

export class TopicRepository {
  constructor(private readonly db: Database.Database) {}

  findById(id: string): TopicRecord | undefined {
    const row = this.db.prepare("SELECT * FROM topics WHERE id = ?").get(id) as TopicRow | undefined;
    return row === undefined ? undefined : fromRow(row);
  }

  findActiveByWorkspaceKey(workspaceKey: string): TopicRecord | undefined {
    const row = this.db.prepare(
      "SELECT * FROM topics WHERE workspace_key = ? AND status = 'active'",
    ).get(workspaceKey) as TopicRow | undefined;
    return row === undefined ? undefined : fromRow(row);
  }

  insert(record: NewTopicRecord): TopicRecord {
    this.db.prepare(`
      INSERT INTO topics(
        id, title, goal, workspace_root, workspace_realpath, workspace_key,
        status, version, owner_kind, owner_id, preferences_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.title,
      record.goal,
      record.workspaceRoot,
      record.workspaceRealpath,
      record.workspaceKey,
      record.ownerKind,
      record.ownerId,
      JSON.stringify(record.preferences),
      record.createdAt,
      record.createdAt,
    );
    return this.findById(record.id)!;
  }

  update(update: TopicUpdateRecord): TopicRecord {
    const current = this.findById(update.topicId);
    if (current === undefined) throw new Error(`topic disappeared during update: ${update.topicId}`);
    const title = update.title ?? current.title;
    const goal = update.goal ?? current.goal;
    const preferences = update.preferences ?? current.preferences;
    const result = this.db.prepare(`
      UPDATE topics
      SET title = ?, goal = ?, preferences_json = ?, version = version + 1, updated_at = ?
      WHERE id = ? AND version = ? AND status = 'active'
    `).run(
      title,
      goal,
      JSON.stringify(preferences),
      update.updatedAt,
      update.topicId,
      update.expectedVersion,
    );
    if (result.changes !== 1) throw new Error("unexpected update result");
    return this.findById(update.topicId)!;
  }

  list(
    options: {
      status?: TopicStatus;
      limit: number;
      cursor?: { updatedAt: string; id: string };
    },
  ): TopicRecord[] {
    const values: unknown[] = [];
    let sql = "SELECT * FROM topics WHERE 1 = 1";
    if (options.status !== undefined) {
      sql += " AND status = ?";
      values.push(options.status);
    }
    if (options.cursor !== undefined) {
      sql += " AND (updated_at < ? OR (updated_at = ? AND id < ?))";
      values.push(options.cursor.updatedAt, options.cursor.updatedAt, options.cursor.id);
    }
    sql += " ORDER BY updated_at DESC, id DESC LIMIT ?";
    values.push(options.limit);
    return (this.db.prepare(sql).all(...values) as TopicRow[]).map(fromRow);
  }

  listIds(): string[] {
    return (this.db.prepare("SELECT id FROM topics").all() as Array<{ id: string }>).map(row => row.id);
  }

  getIdempotency(callerId: string, toolName: string, key: string): IdempotencyRow | undefined {
    return this.db.prepare(`
      SELECT request_hash, response_json
      FROM idempotency_records
      WHERE caller_id = ? AND tool_name = ? AND idempotency_key = ?
    `).get(callerId, toolName, key) as IdempotencyRow | undefined;
  }

  saveIdempotency(input: {
    callerId: string;
    toolName: string;
    key: string;
    requestHash: string;
    response: unknown;
    createdAt: string;
  }): void {
    this.db.prepare(`
      INSERT INTO idempotency_records(
        caller_id, tool_name, idempotency_key, request_hash, response_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      input.callerId,
      input.toolName,
      input.key,
      input.requestHash,
      JSON.stringify(input.response),
      input.createdAt,
    );
  }

  deleteIdempotency(callerId: string, toolName: string, key: string): void {
    this.db.prepare(`
      DELETE FROM idempotency_records
      WHERE caller_id = ? AND tool_name = ? AND idempotency_key = ?
    `).run(callerId, toolName, key);
  }

  insertAudit(input: AuditInput): void {
    this.db.prepare(`
      INSERT INTO audit_events(
        event_id, trace_id, caller_id, caller_kind, action, topic_id,
        from_version, to_version, input_digest, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.eventId,
      input.traceId,
      input.callerId,
      input.callerKind,
      input.action,
      input.topicId,
      input.fromVersion ?? null,
      input.toVersion ?? null,
      input.inputDigest,
      JSON.stringify(input.details),
      input.createdAt,
    );
  }

  /** 按课题批读当前页，避免对每条 Run 扫一遍审计。目录名、标题和来源文本均不能用于关联。 */
  acceptanceHistories(topicId: string, runs: readonly RunRecord[]): Map<string, AcceptanceHistory> {
    const histories = new Map<string, AcceptanceHistory>();
    for (const run of runs) {
      if (run.topicId !== topicId) continue;
      histories.set(run.id, {
        state: "missing", detail: "", additions: [],
        original: run.acceptance.length ? {
          criteria: run.acceptance, origin: "unknown", recordedAt: null, callerId: null, callerKind: null,
        } : null,
      });
    }
    const rows = this.db.prepare(`
      SELECT action, caller_id, caller_kind, created_at, details_json
      FROM audit_events WHERE topic_id = ? AND action IN ('RUN_CREATED', 'RUN_ACCEPTANCE_ADDED')
        AND CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.runId') END
          IN (SELECT value FROM json_each(?))
      ORDER BY sequence
    `).all(topicId, JSON.stringify([...histories.keys()])) as Array<{
      action: string; caller_id: string; caller_kind: string; created_at: string; details_json: string;
    }>;
    for (const row of rows) {
      const data = JSON.parse(row.details_json);
      const history = histories.get(data.runId);
      if (!history) continue;
      const stamp = {
        recordedAt: row.created_at || null,
        callerId: row.caller_id.trim() || null,
        callerKind: row.caller_kind.trim() || null,
      };
      // 旧镜像没有配对的创建审计时，绝不用文件时间、当前负责人或进展更新时间补齐。
      if (row.action === "RUN_CREATED") {
        const original = history.original;
        if (original && original.origin === "unknown"
            && JSON.stringify(data.acceptance) === JSON.stringify(original.criteria)) {
          history.original = { ...original, ...stamp, origin: "creation" };
        }
      } else {
        const addition = acceptanceAdditionSchema.safeParse(data.addition);
        if (addition.success) history.additions.push({ ...addition.data, ...stamp });
      }
    }
    for (const history of histories.values()) {
      const { original, additions } = history;
      history.state = original ? (additions.length ? "both" : "original") : (additions.length ? "supplemented" : "missing");
      const parts = [];
      if (original) parts.push(original.origin === "creation"
        ? `创建时登记 ${original.criteria.length} 条` : `原记录 ${original.criteria.length} 条，登记来源和时间未知`);
      if (additions.length) parts.push(`事后补记 ${additions.length} 条，不算预注册`);
      history.detail = parts.join("，") || "未登记验收条件，不影响归档";
    }
    return histories;
  }

  /** 最近窗口内在该课题有活动的不同调用方数量：用于并发信号，不做任何授权判断。 */
  countActiveCallers(topicId: string, since: string): number {
    const row = this.db.prepare(
      "SELECT COUNT(DISTINCT caller_id) AS total FROM audit_events WHERE topic_id = ? AND created_at >= ?",
    ).get(topicId, since) as { total: number };
    return row.total;
  }

  deleteTopicGraph(topicId: string): void {
    this.db.prepare(`
      DELETE FROM patches WHERE run_id IN (SELECT id FROM runs WHERE topic_id = ?)
    `).run(topicId);
    this.db.prepare("DELETE FROM runs WHERE topic_id = ?").run(topicId);
    // SYSTEM 核对会产生施行路径记录；删除登记时也必须释放其外键关系。
    this.db.prepare("DELETE FROM topics WHERE id = ?").run(topicId);
  }
}
