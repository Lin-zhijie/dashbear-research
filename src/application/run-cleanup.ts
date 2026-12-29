import { createHash, randomUUID } from "node:crypto";
import { promises as fs, lstatSync, renameSync } from "node:fs";
import path from "node:path";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { logKernelEvent } from "../audit/kernel-log.js";
import type { RunRecord } from "../domain/run.js";
import type { TopicRecord } from "../domain/types.js";
import type { KernelDatabase } from "../storage/database.js";
import { RunProgressRepository } from "../storage/run-progress-repository.js";
import { RunGovernanceRepository } from "../storage/run-governance-repository.js";
import { inspectReferences } from "./progress-references.js";
import { RunRepository } from "../storage/run-repository.js";
import { TopicRepository } from "../storage/topic-repository.js";
import { incomingReferences, inventory, realDirectory, stamp, unchanged, verifyOwner } from "./run-cleanup-files.js";
import type { RunGovernanceService } from "./run-governance-service.js";
import { writeRunMirror } from "./run-files.js";
import { stampRunDiskFingerprint } from "./run-sync-service.js";
import { RunRecovery } from "./run-recovery.js";
import { currentRunSettings, readRunSettings, settingsSchema, type RunSettings } from "./run-settings.js";

const hour = 3600000;
const failure = (runId: string,error: unknown) => logKernelEvent("run.cleanup_skipped",{runId,reason:String(error)});
const ids = z.array(z.string().min(1)).max(10000);
type Candidate = {run: RunRecord; whole: boolean; directory: string; scan: Awaited<ReturnType<typeof inventory>>};

export class RunCleanup {
  private readonly runs;
  private readonly topics;
  private readonly recovery;
  private readonly leases = new Map<string,number>();
  private readonly holds = new Map<string,number>();

  constructor(
    private readonly database: KernelDatabase,
    private readonly governance: RunGovernanceService,
    private readonly configPath: string,
  ) {
    this.runs = new RunRepository(database.connection);
    this.topics = new TopicRepository(database.connection);
    this.recovery = new RunRecovery(database);
  }

  // An operation holds a reference until completion. UI heartbeats have a short
  // expiry so a crashed renderer cannot turn an old session into a permanent pin.
  hold(runId: string) {
    this.holds.set(runId,(this.holds.get(runId) ?? 0)+1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = this.holds.get(runId)!;
      if (count === 1) this.holds.delete(runId);
      else this.holds.set(runId,count-1);
    };
  }

  protect(input: unknown, topicId?: unknown, paths?: unknown) {
    const until = Date.now()+90000;
    for (const id of ids.parse(input)) this.leases.set(id,until);
    if (Array.isArray(paths) && paths.length && typeof topicId === "string") {
      const topic = this.topics.findById(topicId);
      if (topic) {
        const files = ids.parse(paths).map(file=>path.resolve(topic.workspaceRoot,file));
        for (const run of this.runs.listByTopic(topic.id)) {
          if (files.some(file=>{
            const rel = path.relative(run.directoryPath,file);
            return !rel.startsWith("..") && !path.isAbsolute(rel);
          })) this.leases.set(run.id,until);
        }
      }
    }
    return {ok:true};
  }

  /** Process the editor's successful content-change receipt. Never infer saves from a scan. */
  async fileSaved(topicId: string, relativePath: string) {
    const ignored = { changed:false };
    const file = z.string().min(1).parse(relativePath).replaceAll("\\","/");
    if (path.isAbsolute(file) || file.split("/").some(part => !part || part.startsWith(".") || /[: ]$/.test(part))) return ignored;
    const topic = this.topics.findById(topicId);
    if (!topic || topic.status !== "active") return ignored;
    const absolute = path.resolve(topic.workspaceRoot,file);
    const run = this.runs.listByTopic(topic.id).find(row => {
      const rel = path.relative(row.directoryPath,absolute);
      return rel && !rel.startsWith("..") && !path.isAbsolute(rel);
    });
    if (!run || run.directoryMissing) return ignored;
    const name = path.relative(run.directoryPath,absolute).split(path.sep).join("/");
    if (!/^(?:(?:docs|evidence|artifacts|inputs)\/.+|[^/]+\.(?:md|mdx|markdown|tex|rst|txt))$/i.test(name)
      || /(?:^|\/)(?:AGENTS\.md|[^/]+\.tmp)$/i.test(name)) return ignored;
    const release = this.hold(run.id);
    try {
      verifyOwner(topic,run);
      realDirectory(topic.workspaceRoot,path.dirname(absolute));
      const stat = await fs.lstat(absolute);
      if (!stat.isFile()) return ignored;
      const hash = createHash("sha256");
      const handle = await fs.open(absolute,"r");
      try {
        for await (const bytes of handle.createReadStream({autoClose:false})) hash.update(bytes);
      } finally { await handle.close(); }
      const digest = hash.digest("hex");
      const key = process.platform === "win32" ? name.toLowerCase() : name;
      const updated = this.database.immediate(()=>{
        const current = this.runs.findById(run.id);
        if (!current || current.directoryPath !== run.directoryPath || stamp(lstatSync(absolute)) !== stamp(stat)) return;
        verifyOwner(topic,current);
        const receipt = this.database.connection.prepare(`INSERT INTO run_file_receipts(run_id,relative_path,content_sha256)
          VALUES(?,?,?) ON CONFLICT(run_id,relative_path) DO UPDATE SET content_sha256=excluded.content_sha256
          WHERE content_sha256<>excluded.content_sha256`).run(run.id,key,digest);
        if (receipt.changes) this.runs.touch(run.id,new Date().toISOString());
        return { changed: !!receipt.changes, row: this.runs.findById(run.id)! };
      });
      if (!updated) return ignored;
      const {row,changed} = updated;
      // If a previous mirror write failed after the SQL commit, replay repairs only
      // that projection. It must not create a second activity event.
      if (!changed) {
        const mirror = JSON.parse(await fs.readFile(path.join(row.directoryPath,"run.json"),"utf8"));
        if (mirror.lastActivityAt === row.lastActivityAt || mirror.version !== row.version) return ignored;
      }
      await writeRunMirror(row);
      await stampRunDiskFingerprint(this.runs,row);
      return changed ? { changed,runId:run.id,lastActivityAt:row.lastActivityAt } : ignored;
    } finally { release(); }
  }

  history() { return this.recovery.history(new Date()); }

  async restore(value: unknown) {
    const runId = z.string().min(1).parse(value);
    const topic = this.recovery.restore(runId,new Date());
    await this.refresh(topic);
    return {runId};
  }

  private async refresh(topic: TopicRecord) {
    this.governance.sync.invalidateTopic(topic.id);
    await this.governance.refreshIndexes(topic).catch(error=>failure(topic.id,error));
  }

  async preview(input: unknown, now = new Date()) {
    const settings = settingsSchema.parse(input);
    const result = { count:0,bytes:0,examples:[] as string[],tmpCount:0,tmpBytes:0 };
    await this.visit(settings,now,()=>false,true,async ({run,whole,scan})=>{
      if (whole) {
        result.count++;
        result.bytes += scan.bytes;
        if (result.examples.length < 5) result.examples.push(run.title);
      } else {
        result.tmpCount++;
        result.tmpBytes += scan.bytes;
      }
    });
    return result;
  }

  async sweep(now = new Date(), options: {shouldStop?:()=>boolean} = {}) {
    const settings = await readRunSettings(this.configPath);
    const stop = options.shouldStop ?? (()=>false);
    const removed: string[] = [];
    if (stop()) return removed;
    await this.recovery.purge(now,stop,failure);
    const changed = new Set<TopicRecord>();
    await this.visit(settings,now,stop,false,async (candidate,topic)=>{
      const {run,whole,scan} = candidate;
      const guard = () => {
        const current = this.runs.findById(run.id);
        const owner = this.topics.findById(topic.id);
        if (stop() || !owner || owner.status !== "active" || owner.workspaceRoot !== topic.workspaceRoot
          || !current || !isDeepStrictEqual(current,run) || !this.available(current)
          || !isDeepStrictEqual(currentRunSettings(this.configPath),settings)) return false;
        verifyOwner(owner,current);
        return (!whole || this.removable(current)) && unchanged(scan.entries);
      };
      if (whole) {
        if (this.recovery.detach(topic,run,scan.bytes,now,guard)) {
          changed.add(topic);
          removed.push(run.id);
        }
      } else await this.clearTemporary(candidate,now,guard);
    });
    for (const topic of changed) await this.refresh(topic);
    return removed;
  }

  private available(run: RunRecord) {
    return run.syncOrigin === "local" && !run.directoryMissing && run.candidateStatus !== "prepared"
      && !run.candidatePath && !this.holds.has(run.id) && (this.leases.get(run.id) ?? 0) <= Date.now();
  }

  private removable(run: RunRecord) {
    // Preserve unresolved changes and links from surviving children.
    return !run.favorite && !this.database.connection.prepare(`SELECT 1 FROM runs WHERE parent_run_id=?
      UNION ALL SELECT 1 FROM patches WHERE run_id=? AND status IN ('created','validated')
      UNION ALL SELECT 1 FROM run_cleanup_events WHERE topic_id=? AND action='removed' AND restored_at IS NULL
        AND json_extract(snapshot_json,'$.rows.runs[0].parent_run_id')=? LIMIT 1`).get(run.id,run.id,run.topicId,run.id);
  }

  private async visit(settings: RunSettings, now: Date, stop: ()=>boolean, preview: boolean,
    apply: (candidate: Candidate,topic:TopicRecord)=>Promise<void>) {
    if (!settings.tmpCleanupEnabled && !settings.cleanupEnabled) return;
    const tmpCutoff = now.getTime()-settings.tmpIdleHours*hour;
    const cutoff = now.getTime()-settings.retentionDays*24*hour;
    const db = this.database.connection;
    const progress = new RunProgressRepository(db);
    const history = new RunGovernanceRepository(db);
    const lastRestore = db.prepare("SELECT MAX(restored_at) FROM run_cleanup_events WHERE topic_id=? AND run_id=?").pluck();
    let examined = 0;
    for (const [id,until] of this.leases) if (until <= Date.now()) this.leases.delete(id);
    for (const topic of this.topics.list({status:"active",limit:-1})) {
      let references: ReturnType<typeof incomingReferences> | undefined;
      for (const run of this.runs.listByTopic(topic.id)) {
        if (++examined % 16 === 0) await yieldToRequests();
        if (stop()) return;
        if (!this.available(run)) continue;
        // Restoring neither changes the original activity time nor toggles favorite.
        // Grant the restored files a fresh retention window outside the research timeline.
        const restored = lastRestore.get(topic.id,run.id) as string|null;
        const last = Math.max(Date.parse(run.lastActivityAt), restored ? Date.parse(restored) : 0);
        if (!(last > 0)) continue;
        const whole = settings.cleanupEnabled && last <= cutoff && this.removable(run);
        const tmp = settings.tmpCleanupEnabled && last <= tmpCutoff;
        if (!whole && !tmp) continue;
        try {
          const version = verifyOwner(topic,run);
          const tempStat = lstatSync(path.join(run.directoryPath,"tmp"),{throwIfNoEntry:false});
          if (tempStat && !tempStat.isDirectory()) continue;
          if (lstatSync(path.join(run.directoryPath,"tmp","candidate-worktree"),{throwIfNoEntry:false})) continue;
          for (const full of [true,false]) {
            if (full ? !whole : !tmp) continue;
            const directory = full ? run.directoryPath : path.join(run.directoryPath,"tmp");
            if (!full) {
              if (!tempStat) continue;
              // A progress update can commit before its JSON mirror reaches disk.
              const record = progress.findByRunId(run.id);
              if (record && (await inspectReferences(topic,run,record,
                history.listArchiveOperations(run.id),true,db)).temporaryReferences) continue;
              if (!preview && (version !== 3 || db.prepare("SELECT 1 FROM run_cleanup_legacy WHERE run_id=?").get(run.id))) {
                const config = this.configPath+".runs.json";
                const saved = JSON.parse(await fs.readFile(config,"utf8").catch(()=>"null"));
                if (!settingsSchema.safeParse(saved).success || (await fs.stat(config)).mtimeMs > tmpCutoff) continue;
              }
            }
            const scan = await inventory(directory,stop);
            if (scan.lastWrite > (full ? cutoff : tmpCutoff)) continue;
            const links = await (references ??= incomingReferences(topic,stop));
            if (links.has(directory) || (full && links.linkedRuns.has(run.id))) continue;
            if (!preview && !unchanged(links.documents)) {
              references = undefined;
              continue;
            }
            await apply({run,whole:full,directory,scan},topic);
            if (full && !preview && !this.runs.findById(run.id)) links.forget(directory);
            break;
          }
        } catch (error) { if (!preview && !stop()) failure(run.id,error); }
      }
    }
  }

  private async clearTemporary(candidate: Candidate, now: Date, guard: ()=>boolean) {
    const {run,directory,scan} = candidate;
    const id = randomUUID();
    const staged = path.join(run.directoryPath,".tmp-cleanup-"+id);
    let moved = false;
    try {
      this.database.immediate(()=>{
        if (!guard()) return;
        renameSync(directory,staged);
        moved = true;
      });
    } catch (error) {
      if (moved) renameSync(staged,directory);
      throw error;
    }
    if (!moved) return;
    try {
      const stagedScan = await inventory(staged,()=>false);
      if (stagedScan.bytes !== scan.bytes || stagedScan.lastWrite !== scan.lastWrite
        || !isDeepStrictEqual(stagedScan.files,scan.files) || !this.available(run)) {
        throw Error("临时内容或占用发生变化，保留原文件");
      }
      await fs.rm(staged,{recursive:true,maxRetries:2});
    } catch (error) {
      if (!lstatSync(directory,{throwIfNoEntry:false}) && lstatSync(staged,{throwIfNoEntry:false})) renameSync(staged,directory);
      throw error;
    }
    this.database.connection.prepare(`INSERT INTO run_cleanup_events(id,topic_id,run_id,title,action,at,bytes,files_json)
      VALUES (?,?,?,?,'tmp',?,?,?)`).run(id,run.topicId,run.id,run.title,now.toISOString(),scan.bytes,
        JSON.stringify(scan.files.map(file=>"tmp/"+file)));
  }
}
