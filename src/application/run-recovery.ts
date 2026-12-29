import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, promises as fs, renameSync } from "node:fs";
import path from "node:path";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";
import type { KernelDatabase } from "../storage/database.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { inventory, realDirectory, verifyOwner } from "./run-cleanup-files.js";

const week = 7 * 86400000;
interface Event {
  id: string; topic_id: string; run_id: string; title: string; bytes: number;
  snapshot_json: string; at: string; recover_until: string;
}
type Row = Record<string, string|number|null>;
interface Snapshot {
  run: Pick<RunRecord,"id"|"relativeDirectory"|"directoryPath">;
  rows: Record<string,Row[]>;
}

function recoveryDirectory(topic: TopicRecord, id: string, create = false) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("无效的恢复编号");
  const parent = path.join(topic.workspaceRoot,"runs",".recovery");
  realDirectory(topic.workspaceRoot,path.dirname(parent));
  if (create && !lstatSync(parent,{ throwIfNoEntry:false })) mkdirSync(parent);
  realDirectory(topic.workspaceRoot,parent);
  return path.join(parent,id);
}

export class RunRecovery {
  private readonly db;
  private readonly tables: string[];
  constructor(private readonly database: KernelDatabase) {
    this.db = database.connection;
    // Capture every dependent row before SQL cascades. Resolve table and column names
    // from the local schema only, never interpolate names supplied in a snapshot.
    this.tables = ["runs", ...this.db.prepare(`SELECT DISTINCT m.name FROM sqlite_schema m,
      pragma_foreign_key_list(m.name) fk WHERE m.type='table' AND fk."table"='runs'
      AND fk."from"='run_id' AND m.name<>'runs'`).pluck().all() as string[]];
  }

  history(now: Date) {
    const items = this.db.prepare(`SELECT run_id runId,title,action,at,bytes,
      CASE WHEN restored_at IS NULL AND recover_until > ? THEN recover_until END recoverUntil
      FROM run_cleanup_events ORDER BY at DESC,rowid DESC`).all(now.toISOString());
    return { items };
  }

  detach(topic: TopicRecord, run: RunRecord, bytes: number, now: Date, guard: () => boolean) {
    const id = randomUUID();
    const destination = recoveryDirectory(topic,id,true);
    let moved = false;
    try {
      return this.database.immediate(() => {
        if (!guard()) return false;
        const rows: Snapshot["rows"] = {};
        for (const table of this.tables) {
          rows[table] = this.db.prepare(`SELECT * FROM "${table}" WHERE ${table === "runs" ? "id" : "run_id"}=?`).all(run.id) as Row[];
        }
        const snapshot: Snapshot = { run: {id:run.id,relativeDirectory:run.relativeDirectory,directoryPath:run.directoryPath},rows };
        this.db.prepare(`INSERT INTO run_cleanup_events(id,topic_id,run_id,title,action,at,bytes,snapshot_json,recover_until)
          VALUES (?,?,?,?,'removed',?,?,?,?)`).run(id,topic.id,run.id,run.title,now.toISOString(),bytes,
            JSON.stringify(snapshot),new Date(now.getTime()+week).toISOString());
        new RunRepository(this.db).deleteRunGraph(run.id);
        if (lstatSync(destination,{throwIfNoEntry:false})) throw Error("恢复目录已存在");
        renameSync(run.directoryPath,destination);
        moved = true;
        return true;
      });
    } catch (error) {
      if (moved) renameSync(destination,run.directoryPath);
      throw error;
    }
  }

  private locate(event: Event) {
    const topic = new TopicRepository(this.db).findById(event.topic_id);
    if (!topic || topic.status !== "active") throw Error("课题不可用");
    const source = recoveryDirectory(topic,event.id);
    const { run, rows } = JSON.parse(event.snapshot_json) as Snapshot;
    if (run.id !== event.run_id || rows.runs?.[0]?.id !== run.id) throw Error("恢复记录身份不匹配");
    verifyOwner(topic,run,source);
    return { topic,source,run,rows };
  }

  restore(id: string, now: Date) {
    let rollback: (()=>void) | undefined;
    try {
      return this.database.immediate(() => {
        const event = this.db.prepare(`SELECT * FROM run_cleanup_events WHERE run_id=? AND action='removed'
          AND restored_at IS NULL AND recover_until>? ORDER BY at DESC LIMIT 1`).get(id,now.toISOString()) as Event | undefined;
        if (!event) throw Error("没有可恢复的任务，或已超过 7 天");
        const { topic,source,run,rows } = this.locate(event);
        realDirectory(topic.workspaceRoot,path.dirname(run.directoryPath));
        if (lstatSync(run.directoryPath,{throwIfNoEntry:false})) throw Error("原位置已有文件，未覆盖");
        for (const table of this.tables) {
          const columns = this.db.pragma(`table_info("${table}")`) as {name:string}[];
          for (const row of rows[table] ?? []) {
            const names = columns.map(c=>c.name).filter(name=>Object.hasOwn(row,name));
            if (names.length !== Object.keys(row).length) throw Error("数据库结构已变更，保留恢复记录");
            this.db.prepare(`INSERT INTO "${table}" (${names.map(name=>'"'+name+'"').join(",")})
              VALUES (${names.map(()=>"?").join(",")})`).run(...names.map(name=>row[name]));
          }
        }
        this.db.prepare("UPDATE run_cleanup_events SET restored_at=?, snapshot_json=NULL WHERE id=?").run(now.toISOString(),event.id);
        this.db.prepare(`INSERT INTO run_cleanup_events(id,topic_id,run_id,title,action,at,bytes)
          VALUES(?,?,?,?,'restored',?,?)`).run(randomUUID(),topic.id,id,event.title,now.toISOString(),event.bytes);
        renameSync(source,run.directoryPath);
        rollback = () => renameSync(run.directoryPath,source);
        return topic;
      });
    } catch (error) {
      rollback?.();
      throw error;
    }
  }

  async purge(now: Date, stop: () => boolean, failure: (id:string,error:unknown)=>void) {
    const expired = this.db.prepare(`SELECT * FROM run_cleanup_events WHERE action='removed'
      AND restored_at IS NULL AND recover_until<=?`).all(now.toISOString()) as Event[];
    for (const event of expired) {
      if (stop()) return;
      try {
        const {source} = this.locate(event);
        const scan = await inventory(source,stop);
        if (scan.lastWrite > Date.parse(event.at) || scan.bytes !== event.bytes || stop()) continue;
        if (!this.db.prepare("SELECT 1 FROM run_cleanup_events WHERE id=? AND restored_at IS NULL AND action='removed'").get(event.id)) continue;
        this.locate(event);
        await fs.rm(source,{recursive:true,maxRetries:2});
        this.db.prepare("UPDATE run_cleanup_events SET action='purged',at=?,recover_until=NULL,snapshot_json=NULL WHERE id=?")
          .run(now.toISOString(),event.id);
      } catch (error) { failure(event.run_id,error); }
    }
  }
}
