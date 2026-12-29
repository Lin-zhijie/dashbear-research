import { promises as fs, writeFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KernelDatabase } from "../src/storage/database.js";
import { TopicRepository } from "../src/storage/topic-repository.js";
import { RunProgressRepository } from "../src/storage/run-progress-repository.js";
import { RunRepository } from "../src/storage/run-repository.js";

import { defaultRunSettings, readRunSettings, saveRunSettings } from "../src/application/run-settings.js";
import { RunGovernanceService } from "../src/application/run-governance-service.js";
import { RunCleanup } from "../src/application/run-cleanup.js";
import { writeRunMirror, removeRunTemporaryDirectoryIfEmpty } from "../src/application/run-files.js";
import { progressResolver } from "../src/application/progress-references.js";

const day = 86400000;
const createdAt = new Date(Date.now()-40*day).toISOString();
const owner = {ownerId:"user",ownerKind:"user-ui",createdAt} as const;
const enabled = {...defaultRunSettings,cleanupEnabled:true};
async function fixture() {
  const workspaceRoot = await fs.realpath(await fs.mkdtemp(path.resolve(".cleanup-test-")));
  const config = path.join(workspaceRoot,"config");
  const db = await KernelDatabase.open(":memory:");
  db.initialize();
  const topic = new TopicRepository(db.connection).insert({id:"test",title:"test",goal:"test",preferences:{},
    workspaceRoot,workspaceKey:workspaceRoot,workspaceRealpath:workspaceRoot,...owner});
  const repo = new RunRepository(db.connection);
  const service = new RunCleanup(db,new RunGovernanceService(db),config);
  async function make(name: string) {
    const relativeDirectory = "runs/change/"+name;
    const directoryPath = path.join(workspaceRoot,relativeDirectory);
    const run = repo.insert({id:"run_"+randomUUID(),topicId:topic.id,title:name,goal:name,slug:name,
      categories:[],tags:[],runType:"change",relativeDirectory,directoryPath,sequenceNumber:1,runDate:"2026-01-01",
      candidateStatus:"none",acceptance:[],nonGoals:[],...owner});
    const tmp = path.join(directoryPath,"tmp");
    const nested = path.join(tmp,"nested");
    await fs.mkdir(nested,{recursive:true});
    const data = path.join(nested,"data");
    await fs.writeFile(data,"cache");
    await writeRunMirror(run);
    await fs.writeFile(path.join(directoryPath,"README.md"),name);
    for (const file of [data,nested,tmp,path.join(directoryPath,"run.json"),path.join(directoryPath,"README.md"),directoryPath]) {
      await fs.utimes(file,new Date(createdAt),new Date(createdAt));
    }
    return {run,tmp,data};
  }
  return {workspaceRoot,config,topic,db,repo,service,make};
}
let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async()=>{f=await fixture();});
afterEach(async()=>{
  vi.restoreAllMocks();
  f.db.close();
  if (path.dirname(f.workspaceRoot) === process.cwd() && path.basename(f.workspaceRoot).startsWith(".cleanup-test-"))
    await fs.rm(f.workspaceRoot,{recursive:true,force:true});
});

it("does not inherit old archive deletion consent, and skips legacy tmp until configured", async()=>{
  const {run,tmp}=await f.make("old");
  f.db.connection.prepare("INSERT INTO run_cleanup_legacy VALUES(?)").run(run.id);
  await fs.writeFile(f.config+".runs.json",JSON.stringify({suspendAfterHours:24,autoArchiveAfterHours:72,cleanupEnabled:true,retentionDays:3}));
  expect(await readRunSettings(f.config)).toEqual(defaultRunSettings);
  await f.service.sweep();
  expect(await fs.stat(tmp)).toBeTruthy();
  await saveRunSettings(f.config,defaultRunSettings);
  await f.service.sweep(new Date(Date.now()+day+500));
  await expect(fs.stat(tmp)).rejects.toMatchObject({code:"ENOENT"});
});

it("uses the later tmp leaf write and Run activity, including exactly 24 hours, and logs only real files",async()=>{
  const {run,data}=await f.make("temp");
  f.repo.setFavorite(run.id,true);
  const now = Date.now();
  await fs.utimes(data,new Date(now),new Date(now));
  await f.service.sweep(new Date(now+day-1));
  expect(await fs.readFile(data,"utf8")).toBe("cache");
  await f.service.sweep(new Date(now+day));
  await expect(fs.stat(data)).rejects.toMatchObject({code:"ENOENT"});
  expect(f.repo.findById(run.id)?.lastActivityAt).toBe(createdAt);
  const resolve=progressResolver(f.topic,run,[],undefined,f.db.connection);
  expect(await resolve("tmp/nested/data")).toMatchObject({status:"cleaned"});
  expect(await resolve("tmp/nested/absent")).toMatchObject({status:"missing"});
});

it("honors operation holds, UI paths, durable references, worktrees and external imports",async()=>{
  const {run}=await f.make("busy");
  const release=f.service.hold(run.id);
  const dirty=await f.make("dirty");
  f.service.protect([],f.topic.id,[dirty.run.relativeDirectory+"/README.md"]);
  const managed=await f.make("worktree");
  await fs.mkdir(path.join(managed.tmp,"candidate-worktree"));
  const imported=await f.make("imported");
  f.db.connection.prepare("UPDATE runs SET sync_origin='imported' WHERE id=?").run(imported.run.id);
  const linked=await f.make("linked");
  await fs.writeFile(path.join(f.workspaceRoot,"report.md"),"[data]("+linked.run.relativeDirectory+"/tmp/nested/data)");
  expect(await f.service.preview(enabled)).toMatchObject({count:0,tmpCount:0});
  release();
  expect(await f.service.preview(enabled)).toMatchObject({count:1,tmpCount:0,examples:["busy"]});
});

it("restores files and patch rows, refuses collisions and leaves a recovery window",async()=>{
  const {run,data}=await f.make("recover");
  const progress=new RunProgressRepository(f.db.connection);
  progress.insertInitial({runId:run.id,id:"progress",topicId:f.topic.id,summary:"facts",createdBy:"editor",createdByKind:"user-ui",createdAt});
  f.db.connection.prepare(`INSERT INTO patches(id,run_id,title,slug,source,base_commit,patch_path,manifest_path,
    sha256,status,affected_paths_json,validation_json,created_at,updated_at)
    VALUES('p',?,'patch','patch','candidate','base','a','b','sha','applied','[]','{}',?,?)`).run(run.id,createdAt,createdAt);
  await saveRunSettings(f.config,{...enabled,tmpCleanupEnabled:false});
  expect(await f.service.sweep()).toEqual([run.id]);
  expect(f.repo.findById(run.id)).toBeUndefined();
  expect(f.service.history().items[0]).toMatchObject({action:"removed",recoverUntil:expect.any(String)});
  await fs.mkdir(run.directoryPath);
  await expect(f.service.restore(run.id)).rejects.toThrow("未覆盖");
  await fs.rmdir(run.directoryPath);
  await f.service.restore(run.id);
  expect(progress.findByRunId(run.id)?.summary).toBe("facts");
  expect(f.repo.listPatches(run.id)[0]).toMatchObject({id:"p",status:"applied"});
  expect(await fs.readFile(data,"utf8")).toBe("cache");
  expect(await f.service.sweep()).toEqual([]);
});

it("purges only expired recovery entries and never overwrites user tmp README files",async()=>{
  const {run,tmp}=await f.make("purge");
  await fs.rm(path.join(tmp,"nested"),{recursive:true});
  const note=path.join(tmp,"README.md");
  await fs.writeFile(note,"experiment");
  await removeRunTemporaryDirectoryIfEmpty(run);
  expect(await fs.readFile(note,"utf8")).toBe("experiment");
  await saveRunSettings(f.config,enabled);
  const t=Date.now()+31*day;
  expect(await f.service.sweep(new Date(t))).toEqual([run.id]);
  await f.service.sweep(new Date(t+7*day-1));
  expect(f.service.history().items[0]).toMatchObject({action:"removed"});
  await f.service.sweep(new Date(t+7*day));
  expect(f.service.history().items[0]).toMatchObject({action:"purged"});
});

it("rechecks favorite and activity under the write lock",async()=>{
  const {run}=await f.make("race");
  await saveRunSettings(f.config,{...enabled,tmpCleanupEnabled:false});
  const original=f.db.immediate.bind(f.db);
  vi.spyOn(f.db,"immediate").mockImplementationOnce(work=>{
    f.repo.setFavorite(run.id,true);
    return original(work);
  });
  expect(await f.service.sweep()).toEqual([]);
  f.repo.setFavorite(run.id,false);
  vi.spyOn(f.db,"immediate").mockImplementationOnce(work=>{
    f.repo.touch(run.id,new Date().toISOString());
    return original(work);
  });
  expect(await f.service.sweep()).toEqual([]);
  expect(f.repo.findById(run.id)).toBeDefined();
});
it("removes multiple eligible items, including historical locations, while preserving unresolved patches",async()=>{
  const a=await f.make("a");
  const b=await f.make("b");
  const c=await f.make("c");
  const relative="runs/archive/adopted/b";
  const target=path.join(f.workspaceRoot,relative);
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.rename(b.run.directoryPath,target);
  f.db.connection.prepare("UPDATE runs SET directory_path=?,relative_directory=? WHERE id=?").run(target,relative,b.run.id);
  f.db.connection.prepare(`INSERT INTO patches(id,run_id,title,slug,source,base_commit,patch_path,manifest_path,
    sha256,status,affected_paths_json,validation_json,created_at,updated_at)
    VALUES('unresolved',?,'patch','patch','candidate','base','a','b','sha','validated','[]','{}',?,?)`).run(c.run.id,createdAt,createdAt);
  const prefs={...enabled,tmpCleanupEnabled:false};
  await saveRunSettings(f.config,prefs);
  expect(await f.service.preview(prefs)).toMatchObject({count:2,tmpCount:0});
  expect(await f.service.sweep()).toEqual(expect.arrayContaining([a.run.id,b.run.id]));
  expect(await fs.readFile(c.data,"utf8")).toBe("cache");
  await f.service.restore(b.run.id);
  expect(await fs.readFile(path.join(target,"README.md"),"utf8")).toBe("b");
});

it("keeps referenced tmp until fixed, ignores nested evidence/tmp, and skips new reports",async()=>{
  const {run,tmp}=await f.make("refs");
  const progress=path.join(run.directoryPath,"progress.json");
  await fs.writeFile(progress,JSON.stringify({evidence:[{path:"tmp/nested/data"}]}));
  const evidence=path.join(run.directoryPath,"evidence","tmp");
  await fs.mkdir(evidence,{recursive:true});
  await fs.writeFile(path.join(evidence,"data"),"result");
  await saveRunSettings(f.config,enabled);
  await f.service.sweep();
  expect(await fs.stat(tmp)).toBeTruthy();
  await fs.writeFile(progress,JSON.stringify({evidence:[{path:"evidence/tmp/data"}]}));
  new RunProgressRepository(f.db.connection).insertInitial({
    runId:run.id,id:"progress",topicId:f.topic.id,summary:"facts",createdBy:"editor",createdByKind:"user-ui",createdAt,
  });
  f.db.connection.prepare("UPDATE run_progress SET evidence_json=? WHERE run_id=?").run(JSON.stringify([{path:"tmp/nested/data"}]),run.id);
  await f.service.sweep();
  expect(await fs.stat(tmp)).toBeTruthy();
  f.db.connection.prepare("UPDATE run_progress SET evidence_json='[]' WHERE run_id=?").run(run.id);
  await f.service.sweep();
  await expect(fs.stat(tmp)).rejects.toMatchObject({code:"ENOENT"});
  expect(await fs.readFile(path.join(evidence,"data"),"utf8")).toBe("result");
});

it("does not follow junctions or process a substituted identity",async()=>{
  const {run,tmp}=await f.make("junction");
  const other=await f.make("other");
  await fs.writeFile(path.join(other.run.directoryPath,"run.json"),JSON.stringify({id:run.id,topicId:f.topic.id}));
  await fs.symlink(other.tmp,path.join(tmp,"redirect"),"junction");
  expect(await f.service.preview(enabled,new Date(Date.now()+60*day))).toMatchObject({count:0,tmpCount:0});
  await f.service.sweep(new Date(Date.now()+60*day));
  expect(await fs.readFile(other.data,"utf8")).toBe("cache");
});

it("checks the setting again after preparing a candidate",async()=>{
  const {run}=await f.make("settings");
  await saveRunSettings(f.config,{...enabled,tmpCleanupEnabled:false});
  const original=f.db.immediate.bind(f.db);
  vi.spyOn(f.db,"immediate").mockImplementationOnce(work=>{
    writeFileSync(f.config+".runs.json",JSON.stringify(defaultRunSettings));
    return original(work);
  });
  expect(await f.service.sweep()).toEqual([]);
  expect(f.repo.findById(run.id)).toBeDefined();
});

it("only a new report or result save changes activity, replay keeps the original receipt",async()=>{
  const {run}=await f.make("save");
  const other=await f.make("unrelated");
  const save=(name:string)=>f.service.fileSaved(f.topic.id,run.relativeDirectory+"/"+name);
  expect(await save("tmp/nested/data")).toEqual({changed:false});
  expect(await save("run.json")).toEqual({changed:false});
  expect(await save(".dashbear/file.md")).toEqual({changed:false});
  expect(await save("../unrelated/README.md")).toEqual({changed:false});
  expect(await f.service.fileSaved(f.topic.id,"runs/change/README.md")).toEqual({changed:false});
  expect(f.repo.findById(run.id)?.lastActivityAt).toEqual(createdAt);
  const report=path.join(run.directoryPath,"README.md");
  await fs.writeFile(report,"first");
  expect(await save("README.md")).toMatchObject({changed:true,runId:run.id});
  const first=f.repo.findById(run.id)!.lastActivityAt;
  expect(first > createdAt).toBe(true);
  expect(JSON.parse(await fs.readFile(path.join(run.directoryPath,"run.json"),"utf8")).lastActivityAt).toBe(first);
  expect(await save("README.md")).toEqual({changed:false});
  expect(f.repo.findById(run.id)?.lastActivityAt).toBe(first);
  await fs.mkdir(path.join(run.directoryPath,"artifacts"));
  await fs.writeFile(path.join(run.directoryPath,"artifacts","output.csv"),"new");
  expect(await save("artifacts/output.csv")).toMatchObject({changed:true,runId:run.id});
  expect(f.repo.findById(other.run.id)?.lastActivityAt).toBe(createdAt);
});

it("respects linkedRuns without applying the generic tmp policy to artifact directories", async () => {
  const {run, data} = await f.make("linked-report");
  const artifact = path.join(f.workspaceRoot, "papers", "paper-1");
  await fs.mkdir(path.join(artifact, "tmp"), {recursive:true});
  const source = path.join(artifact, "tmp", "raw");
  await fs.writeFile(source, "paper");
  await fs.writeFile(path.join(artifact, "record.json"), JSON.stringify({linkedRuns:[{runId:run.id}]}));
  await saveRunSettings(f.config, {...defaultRunSettings, cleanupEnabled:true, retentionDays:1});
  await f.service.sweep(new Date(Date.now()+2*day));
  expect(f.repo.findById(run.id)).toBeDefined();
  await expect(fs.stat(data)).rejects.toMatchObject({code:"ENOENT"});
  expect(await fs.readFile(source,"utf8")).toBe("paper");
});
