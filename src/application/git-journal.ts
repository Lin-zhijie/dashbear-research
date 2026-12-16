// 文件、SQLite 与 Git 引用无法共享事务；先写意图，再按实际内容恢复。
import { randomUUID } from "node:crypto";
import { KernelDatabase } from "../storage/database.js";
export interface GitOperation { id: string; topicId: string; runId: string; kind: string; key: string; state: string; payload: Record<string, unknown>; }
export class GitJournal {
 constructor(private readonly db: KernelDatabase) {}
 find(topicId: string, kind: string, key: string): GitOperation | undefined {
  const row = this.db.connection.prepare("SELECT * FROM git_operations WHERE topic_id=? AND kind=? AND operation_key=?").get(topicId, kind, key) as Record<string, string> | undefined;
  return row ? { id: row.id!, topicId: row.topic_id!, runId: row.run_id!, kind: row.kind!, key: row.operation_key!, state: row.state!, payload: JSON.parse(row.payload_json!) as Record<string, unknown> } : undefined;
 }
 save(topicId: string, runId: string, kind: string, key: string, state: string, payload: Record<string, unknown>): GitOperation {
  const previous = this.find(topicId, kind, key);
  const now = new Date().toISOString();
  this.db.connection.prepare(`INSERT INTO git_operations VALUES (?,?,?,?,?,?,?,?,?)
   ON CONFLICT(topic_id,kind,operation_key) DO UPDATE SET state=excluded.state,payload_json=excluded.payload_json,updated_at=excluded.updated_at`)
   .run(previous?.id ?? "git_" + randomUUID(), topicId, runId, kind, key, state, JSON.stringify(payload), now, now);
  return this.find(topicId, kind, key)!;
 }
}
