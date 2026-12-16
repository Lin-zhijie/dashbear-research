import type Database from "better-sqlite3";
import {
  type RunProgressRecord,
  type RunProgressReference,
} from "../domain/run-progress.js";

interface RunProgressRow {
  id: string;
  run_id: string;
  topic_id: string;
  summary: string;
  completed_json: string;
  in_progress_json: string;
  next_steps_json: string;
  decisions_json: string;
  evidence_json: string;
  artifacts_json: string;
  version: number;
  created_by: string;
  created_by_kind: string;
  updated_by: string;
  updated_by_kind: string;
  created_at: string;
  updated_at: string;
}

function references(value: string): RunProgressReference[] {
  return JSON.parse(value) as RunProgressReference[];
}

function strings(value: string): string[] {
  return JSON.parse(value) as string[];
}

function fromRow(row: RunProgressRow): RunProgressRecord {
  return {
    id: row.id,
    runId: row.run_id,
    topicId: row.topic_id,
    summary: row.summary,
    completed: strings(row.completed_json),
    inProgress: strings(row.in_progress_json),
    nextSteps: strings(row.next_steps_json),
    decisions: strings(row.decisions_json),
    evidence: references(row.evidence_json),
    artifacts: references(row.artifacts_json),
    version: row.version,
    createdBy: row.created_by,
    createdByKind: row.created_by_kind,
    updatedBy: row.updated_by,
    updatedByKind: row.updated_by_kind,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewRunProgressRecord {
  id: string;
  runId: string;
  topicId: string;
  summary: string;
  createdBy: string;
  createdByKind: string;
  createdAt: string;
}

export class RunProgressRepository {
  constructor(private readonly db: Database.Database) {}

  findById(id: string): RunProgressRecord | undefined {
    const row = this.db.prepare("SELECT * FROM run_progress WHERE id = ?").get(id) as
      | RunProgressRow
      | undefined;
    return row === undefined ? undefined : fromRow(row);
  }

  findByRunId(runId: string): RunProgressRecord | undefined {
    const row = this.db.prepare("SELECT * FROM run_progress WHERE run_id = ?").get(runId) as
      | RunProgressRow
      | undefined;
    return row === undefined ? undefined : fromRow(row);
  }

  insertInitial(record: NewRunProgressRecord): RunProgressRecord {
    this.db.prepare(`
      INSERT INTO run_progress(
        id, run_id, topic_id, summary, completed_json, in_progress_json,
        next_steps_json, decisions_json, evidence_json, artifacts_json,
        version, created_by, created_by_kind, updated_by, updated_by_kind,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, '[]', '[]', '[]', '[]', '[]', '[]', 1, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.runId,
      record.topicId,
      record.summary,
      record.createdBy,
      record.createdByKind,
      record.createdBy,
      record.createdByKind,
      record.createdAt,
      record.createdAt,
    );
    return this.findByRunId(record.runId)!;
  }

  update(input: {
    runId: string;
    expectedVersion: number;
    summary: string;
    completed: string[];
    inProgress: string[];
    nextSteps: string[];
    decisions: string[];
    evidence: RunProgressReference[];
    artifacts: RunProgressReference[];
    updatedBy: string;
    updatedByKind: string;
    updatedAt: string;
  }): RunProgressRecord | undefined {
    const result = this.db.prepare(`
      UPDATE run_progress SET
        summary = ?, completed_json = ?, in_progress_json = ?,
        next_steps_json = ?, decisions_json = ?,
        evidence_json = ?, artifacts_json = ?, version = version + 1,
        updated_by = ?, updated_by_kind = ?, updated_at = ?
      WHERE run_id = ? AND version = ?
    `).run(
      input.summary,
      JSON.stringify(input.completed),
      JSON.stringify(input.inProgress),
      JSON.stringify(input.nextSteps),
      JSON.stringify(input.decisions),
      JSON.stringify(input.evidence),
      JSON.stringify(input.artifacts),
      input.updatedBy,
      input.updatedByKind,
      input.updatedAt,
      input.runId,
      input.expectedVersion,
    );
    return result.changes === 1 ? this.findByRunId(input.runId) : undefined;
  }

  /** 跨端磁盘同步投影：按磁盘 progress.json 或兼容降级记录写入本机 run_progress 表。 */
  upsertFromSync(record: RunProgressRecord): RunProgressRecord {
    const existing = this.findByRunId(record.runId);
    if (existing === undefined) {
      this.db.prepare(`
        INSERT INTO run_progress(
          id, run_id, topic_id, summary, completed_json,
          in_progress_json, next_steps_json, decisions_json,
          evidence_json, artifacts_json, version, created_by, created_by_kind,
          updated_by, updated_by_kind, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.id,
        record.runId,
        record.topicId,
        record.summary,
        JSON.stringify(record.completed),
        JSON.stringify(record.inProgress),
        JSON.stringify(record.nextSteps),
        JSON.stringify(record.decisions),
        JSON.stringify(record.evidence),
        JSON.stringify(record.artifacts),
        Math.max(1, record.version),
        record.createdBy,
        record.createdByKind,
        record.updatedBy,
        record.updatedByKind,
        record.createdAt,
        record.updatedAt,
      );
      return this.findByRunId(record.runId)!;
    }
    this.db.prepare(`
      UPDATE run_progress SET
        topic_id = ?, summary = ?, completed_json = ?,
        in_progress_json = ?, next_steps_json = ?, decisions_json = ?,
        evidence_json = ?, artifacts_json = ?, version = ?,
        created_by = ?, created_by_kind = ?, updated_by = ?, updated_by_kind = ?,
        created_at = ?, updated_at = ?
      WHERE run_id = ?
    `).run(
      record.topicId,
      record.summary,
      JSON.stringify(record.completed),
      JSON.stringify(record.inProgress),
      JSON.stringify(record.nextSteps),
      JSON.stringify(record.decisions),
      JSON.stringify(record.evidence),
      JSON.stringify(record.artifacts),
      Math.max(1, record.version),
      record.createdBy,
      record.createdByKind,
      record.updatedBy,
      record.updatedByKind,
      record.createdAt,
      record.updatedAt,
      record.runId,
    );
    return this.findByRunId(record.runId)!;
  }
}
