import type Database from "better-sqlite3";
import type { RunVerificationRecord } from "../domain/run-verification.js";

interface RunVerificationRow {
  id: string;
  run_id: string;
  topic_id: string;
  workspace_path: string;
  tree_hash: string;
  command: string;
  note: string | null;
  created_by: string;
  created_by_kind: string;
  created_at: string;
}

function fromRow(row: RunVerificationRow): RunVerificationRecord {
  return {
    id: row.id,
    runId: row.run_id,
    topicId: row.topic_id,
    workspacePath: row.workspace_path,
    treeHash: row.tree_hash,
    command: row.command,
    ...(row.note === null ? {} : { note: row.note }),
    createdBy: row.created_by,
    createdByKind: row.created_by_kind,
    createdAt: row.created_at,
  };
}

export class RunVerificationRepository {
  constructor(private readonly db: Database.Database) {}

  insert(record: RunVerificationRecord): RunVerificationRecord {
    this.db.prepare(`
      INSERT INTO run_verifications(
        id, run_id, topic_id, workspace_path, tree_hash, command, note,
        created_by, created_by_kind, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.runId,
      record.topicId,
      record.workspacePath,
      record.treeHash,
      record.command,
      record.note ?? null,
      record.createdBy,
      record.createdByKind,
      record.createdAt,
    );
    return record;
  }

  listByRun(runId: string): RunVerificationRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM run_verifications WHERE run_id = ? ORDER BY created_at DESC, id DESC",
    ).all(runId) as RunVerificationRow[];
    return rows.map(fromRow);
  }

  /** 找出针对同一工作区、同一内容树哈希的最新一条验证证据。 */
  findByTree(runId: string, workspacePath: string, treeHash: string): RunVerificationRecord | undefined {
    const row = this.db.prepare(
      `SELECT * FROM run_verifications
       WHERE run_id = ? AND workspace_path = ? AND tree_hash = ?
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    ).get(runId, workspacePath, treeHash) as RunVerificationRow | undefined;
    return row === undefined ? undefined : fromRow(row);
  }
}
