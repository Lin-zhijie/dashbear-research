import type Database from "better-sqlite3";
import type {
  HandoffState,
  HandoffStatus,
  TopicHandoffRecord,
} from "../domain/handoff.js";

interface TopicHandoffRow {
  id: string;
  topic_id: string;
  status: HandoffStatus;
  summary: string;
  state_json: string;
  target_role: string | null;
  created_by: string;
  created_by_kind: string;
  claimed_by: string | null;
  claimed_by_kind: string | null;
  claimed_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

function fromRow(row: TopicHandoffRow): TopicHandoffRecord {
  return {
    id: row.id,
    topicId: row.topic_id,
    status: row.status,
    summary: row.summary,
    state: JSON.parse(row.state_json) as HandoffState,
    ...(row.target_role === null ? {} : { targetRole: row.target_role }),
    createdBy: row.created_by,
    createdByKind: row.created_by_kind,
    ...(row.claimed_by === null ? {} : { claimedBy: row.claimed_by }),
    ...(row.claimed_by_kind === null ? {} : { claimedByKind: row.claimed_by_kind }),
    ...(row.claimed_at === null ? {} : { claimedAt: row.claimed_at }),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class TopicHandoffRepository {
  constructor(private readonly db: Database.Database) {}

  insert(record: TopicHandoffRecord): TopicHandoffRecord {
    this.db.prepare(`
      INSERT INTO topic_handoffs(
        id, topic_id, status, summary, state_json, target_role, created_by,
        created_by_kind, claimed_by, claimed_by_kind, claimed_at, version,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.topicId,
      record.status,
      record.summary,
      JSON.stringify(record.state),
      record.targetRole ?? null,
      record.createdBy,
      record.createdByKind,
      record.claimedBy ?? null,
      record.claimedByKind ?? null,
      record.claimedAt ?? null,
      record.version,
      record.createdAt,
      record.updatedAt,
    );
    return this.findById(record.id)!;
  }

  findById(id: string): TopicHandoffRecord | undefined {
    const row = this.db.prepare("SELECT * FROM topic_handoffs WHERE id = ?").get(id) as
      | TopicHandoffRow
      | undefined;
    return row === undefined ? undefined : fromRow(row);
  }

  findLatestForTopic(topicId: string): TopicHandoffRecord | undefined {
    const row = this.db.prepare(`
      SELECT * FROM topic_handoffs
      WHERE topic_id = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `).get(topicId) as TopicHandoffRow | undefined;
    return row === undefined ? undefined : fromRow(row);
  }

  claim(input: {
    handoffId: string;
    callerId: string;
    callerKind: string;
    claimedAt: string;
  }): TopicHandoffRecord | undefined {
    const result = this.db.prepare(`
      UPDATE topic_handoffs SET
        status = 'claimed', claimed_by = ?, claimed_by_kind = ?, claimed_at = ?,
        version = version + 1, updated_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(
      input.callerId,
      input.callerKind,
      input.claimedAt,
      input.claimedAt,
      input.handoffId,
    );
    return result.changes === 1 ? this.findById(input.handoffId) : undefined;
  }
}
