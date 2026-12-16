import type Database from "better-sqlite3";
import type { RunClaimRecord } from "../domain/run-progress.js";

interface RunClaimRow {
  id: string;
  run_id: string;
  topic_id: string;
  caller_id: string;
  caller_kind: string;
  scope: string;
  claimed_at: string;
}

function fromRow(row: RunClaimRow): RunClaimRecord {
  return {
    id: row.id,
    runId: row.run_id,
    topicId: row.topic_id,
    callerId: row.caller_id,
    callerKind: row.caller_kind,
    scope: row.scope,
    claimedAt: row.claimed_at,
  };
}

export class RunClaimRepository {
  constructor(private readonly db: Database.Database) {}

  listByRun(runId: string): RunClaimRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM run_claims WHERE run_id = ? ORDER BY claimed_at, id",
    ).all(runId) as RunClaimRow[];
    return rows.map(fromRow);
  }

  /** 用调用方本次声明的范围替换它在该 Run 上的全部 claims；传空数组即释放。 */
  replaceForCaller(claims: readonly RunClaimRecord[]): void {
    if (claims.length === 0) return;
    const first = claims[0]!;
    this.db.prepare("DELETE FROM run_claims WHERE run_id = ? AND caller_id = ?").run(first.runId, first.callerId);
    const insert = this.db.prepare(`
      INSERT INTO run_claims(id, run_id, topic_id, caller_id, caller_kind, scope, claimed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const claim of claims) {
      insert.run(
        claim.id,
        claim.runId,
        claim.topicId,
        claim.callerId,
        claim.callerKind,
        claim.scope,
        claim.claimedAt,
      );
    }
  }

  releaseCaller(runId: string, callerId: string): void {
    this.db.prepare("DELETE FROM run_claims WHERE run_id = ? AND caller_id = ?").run(runId, callerId);
  }
}
