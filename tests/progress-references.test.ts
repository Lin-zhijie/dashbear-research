import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { legacyRunFixture } from "./legacy-run-fixture.js";
import { RunProgressService } from "../src/application/run-progress-service.js";
import { inspectReferences, progressResolver, type ResolvedReferences } from "../src/application/progress-references.js";
import type { RunProgressRecord, TemporaryReferences } from "../src/domain/run-progress.js";
import { KernelDatabase } from "../src/storage/database.js";
import { RunRepository } from "../src/storage/run-repository.js";
import { TopicRepository } from "../src/storage/topic-repository.js";
import { startTestKernel, structuredContent, type TestKernel } from "./helpers.js";

let kernel: TestKernel | undefined;
afterEach(async () => { await kernel?.close(); kernel = undefined; });

const caller = { id: "agent-a", kind: "external-agent" as const };
const trace = { traceId: "progress-references", step() {} };

async function put(file: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "可读材料");
}

async function fixture() {
  const k = kernel = await startTestKernel();
  const { topic } = await k.service.createTopic(caller, {
    title: "合成课题", goal: "核对进展引用", workspaceRoot: k.workspaceA,
    preferences: {}, idempotencyKey: "topic-progress-references",
  }, trace);
  const create = async (key: string) => structuredContent<{ run: { id: string; directoryPath: string; relativeDirectory: string } }>(
    await k.client.invoke({ name: "research_create_run", arguments: {
      topicId: topic.id, runType: "explore", title: key, goal: key, workspaceMode: "none", idempotencyKey: key,
    } })).run;
  const run = await create("progress-references");
  const invoke = (name: string, args: Record<string, unknown> = {}) =>
    k.client.invoke({ name, arguments: { runId: run.id, ...args } });
  const get = async () => structuredContent<{ progress: RunProgressRecord; references: ResolvedReferences }>(
    await invoke("research_get_run_progress"));
  const legacy = (temporaryReferences?: TemporaryReferences, suffix = "") =>
    legacyRunFixture(k.workspaceA, run, { database: k.database, suffix, ...(temporaryReferences ? { temporaryReferences } : {}) });
  return { k, run, create, invoke, get, legacy };
}

it("进展根文件只在结构化路径中定位，历史目录沿用原文", async () => {
  const { run, invoke, legacy, get } = await fixture();
  await put(path.join(run.directoryPath, "criteria.md"));
  await put(path.join(run.directoryPath, "evidence.md"));
  const evidence = [{ path: "criteria.md", note: "README.md" }, { path: "evidence.md" }];
  const artifacts = [{ path: "README.md" }];
  await invoke("research_update_run_progress", { expectedVersion: 1, summary: "见 criteria.md", evidence, artifacts });
  const { directory } = await legacy();
  const { progress, references } = await get();
  expect(progress).toMatchObject({ summary: "见 criteria.md", evidence, artifacts });
  expect([...references.evidence, ...references.artifacts]).toEqual(
    [...evidence, ...artifacts].map(({ path: relativePath }) => ({
      kind: "run", status: "available", relativePath, currentPath: path.join(directory, relativePath),
    })),
  );
});

it("进展文件名边界按路径原文核实带空格或无扩展名文件，不提取摘要、备注和来源键", async () => {
  const { run, invoke, get } = await fixture();
  for (const name of ["实验 条件.md", "LICENSE", "说明", "见 LICENSE", "K1"]) {
    await put(path.join(run.directoryPath, name));
  }
  const artifacts = [{ path: "实验 条件.md", note: "说明" }, { path: "LICENSE" }];
  const evidence = [{ path: "literature:K1" }, { path: "实验 条件.md" }];
  await invoke("research_update_run_progress", { expectedVersion: 1, summary: "见 LICENSE", artifacts, evidence });
  const { progress, references } = await get();
  expect(progress).toMatchObject({ summary: "见 LICENSE", artifacts, evidence });
  const expected = artifacts.map(({ path: relativePath }) => ({
    kind: "run", status: "available", relativePath, currentPath: path.join(run.directoryPath, relativePath),
  }));
  expect(references.artifacts).toEqual(expected);
  expect(references.evidence).toEqual([{ kind: "literature", status: "source" }, expected[0]]);
});

it("进展文件名边界不从无基准的同名文本、部分匹配或其他目录猜测", async () => {
  const { k, run, invoke, get } = await fixture();
  const record = new RunRepository(k.database.connection).findById(run.id)!;
  const topic = new TopicRepository(k.database.connection).findById(record.topicId)!;
  await put(path.join(run.directoryPath, "LICENSE"));
  await put(path.join(k.workspaceA, "NOTICE"));
  const resolve = progressResolver(topic, record, []);
  expect(await resolve("LICENSE")).toEqual({ kind: "unknown", status: "unresolved" });
  const artifacts = ["见 LICENSE", "NOTICE", "literature:bad key"].map(file => ({ path: file }));
  await invoke("research_update_run_progress", { expectedVersion: 1, summary: "名称边界", artifacts });
  const { references } = await get();
  expect(references.artifacts.map(ref => ref.status)).toEqual(["unresolved", "unresolved", "unresolved"]);
  expect(references.artifacts.some(ref => ref.currentPath)).toBe(false);
});

it("进展根文件不猜外部同名文件、联接或错配身份", async () => {
  const { k, run, create, invoke, get } = await fixture();
  const peer = await create("peer-leaf");
  const local = (file: string) => path.join(run.directoryPath, file);
  await put(local("criteria.md"));
  await put(path.join(k.workspaceA, "missing.md"));
  await put(path.join(peer.directoryPath, "missing.md"));
  await fs.symlink(peer.directoryPath, local("link.md"), "junction");
  const evidence = ["../criteria.md", "criteria.md:stream", "missing.md",
    "link.md", "criteria.md"].map(file => ({ path: file }));
  await invoke("research_update_run_progress", { expectedVersion: 1, summary: "边界", evidence });
  const { references } = await get();
  expect(references.evidence.map(ref => ref.status)).toEqual([
    "unresolved", "unresolved", "missing", "inaccessible", "available",
  ]);
  expect(references.evidence.slice(0, -1).some(ref => ref.currentPath)).toBe(false);
  await fs.copyFile(path.join(peer.directoryPath, "run.json"), local("run.json"));
  expect((await get()).references.evidence.at(-1)).toEqual({ kind: "run", status: "unresolved" });
});

it("进展根文件缺少字段基准或登记信息不一致时不提供现址", async () => {
  const { k, run, get } = await fixture();
  const record = new RunRepository(k.database.connection).findById(run.id)!;
  const topic = new TopicRepository(k.database.connection).findById(record.topicId)!;
  const { progress } = await get();
  const input = { ...progress, evidence: [{ path: "README.md" }] };
  const unknown = { kind: "unknown", status: "unresolved" };
  expect(await progressResolver(topic, record, [])("README.md")).toEqual(unknown);
  for (const mismatch of [{ runId: "other" }, { topicId: "other" }]) {
    const { references } = await inspectReferences(topic, record, { ...input, ...mismatch }, []);
    expect(references.evidence).toEqual([unknown]);
  }
  const wrongDirectory = { ...record, relativeDirectory: record.relativeDirectory + "-other" };
  const { references } = await inspectReferences(topic, wrongDirectory, input, []);
  expect(references.evidence).toEqual([{ kind: "run", status: "unresolved" }]);
});

it("旧目录中的第 3 版进展重开数据库仍能解析，缓存按实测记录判断", async () => {
  const { k, run, invoke, get, legacy } = await fixture();
  const local = (name: string) => path.join(run.directoryPath, name);
  const library = "literature/papers/group/K1/paper.pdf";
  await put(path.join(k.workspaceA, library));
  const files = ["tmp/pdfs/a.pdf", "tmp/web/b.html", "evidence/tmp/keep", "artifacts/r.md", "tmp/log"];
  for (const file of files) await put(local(file));
  const evidence = [
    run.relativeDirectory + "/tmp/pdfs/a.pdf", local("tmp/web/b.html"), "tmp/pdfs/never.pdf", "evidence/tmp/keep",
    "literature:K1", "doi:10.1234/abc", "https://example.org/a", library, "literature/papers/K2/paper.pdf",
  ].map(file => ({ path: file, note: "原记录" }));
  const artifacts = [local("artifacts/r.md"), run.relativeDirectory + "/artifacts/r.md", "tmp/log"].map(file => ({ path: file }));
  await invoke("research_update_run_progress", { mode: "append", summary: "初稿" });
  const update = structuredContent<{ temporaryReferences: TemporaryReferences }>(await invoke("research_update_run_progress",
    { expectedVersion: 2, summary: "实测", evidence, artifacts }));
  expect(update.temporaryReferences.items.map(item => [item.field, item.index, item.relativePath])).toEqual([
    ["evidence", 0, files[0]], ["evidence", 1, files[1]], ["artifacts", 2, files[4]],
  ]);
  const row = () => k.database.connection.prepare("SELECT * FROM run_progress WHERE run_id = ?").get(run.id);
  const original = row();
  const before = await get();
  expect(before.progress).toMatchObject({ version: 3, evidence, artifacts });
  // 用与当前序列化器不同的排版，能识别读取过程中不必要的重写。
  const bytes = Buffer.from(JSON.stringify(JSON.parse(await fs.readFile(local("progress.json"), "utf8"))) + "\r\n");
  await fs.writeFile(local("progress.json"), bytes);
  expect(update.temporaryReferences.hint).toContain("evidence/");
  const { directory } = await legacy(update.temporaryReferences, "-2");
  expect(directory).toMatch(/-2$/);
  expect(structuredContent(await invoke("research_get_run"))).toMatchObject({ run: { directoryPath: directory } });
  const after = await get();
  expect(after.progress).toEqual(before.progress);
  expect(after.references.evidence.map(r => r.status)).toEqual([
    "cleaned", "cleaned", "missing", "available", "source", "source", "source", "available", "missing",
  ]);
  expect(after.references.evidence.slice(4, 7).map(r => r.kind)).toEqual(["literature", "doi", "url"]);
  expect(after.references.artifacts.map(r => r.status)).toEqual(["available", "available", "cleaned"]);
  expect(after.references.artifacts[0]?.currentPath).toBe(path.join(directory, "artifacts/r.md"));
  for (const result of [...after.references.evidence, ...after.references.artifacts]) {
    if (result.status === "available") expect(await fs.readFile(result.currentPath!, "utf8")).toBe("可读材料");
    else expect(result).not.toHaveProperty("currentPath");
  }

  // 重开独立 SQLite 连接和服务，不借用登记时的进程缓存。
  const reopened = await KernelDatabase.open(k.config.databasePath);
  try {
    reopened.initialize();
    const service = new RunProgressService(reopened);
    const snapshot = service.get(caller, run.id, trace);
    expect(snapshot).toEqual(before.progress);
    expect((await service.references(snapshot)).references).toEqual(after.references);
  } finally { reopened.close(); }
  expect(row()).toEqual(original);
  expect(await fs.readFile(path.join(directory, "progress.json"))).toEqual(bytes);
  await fs.appendFile(path.join(directory, "manifest.json"), "\n");
  expect((await get()).references.evidence[0]?.status).toBe("missing");
  await fs.unlink(path.join(directory, "artifacts/r.md"));
  expect((await get()).references.artifacts[0]).toEqual({ kind: "run", relativePath: "artifacts/r.md", status: "missing" });
});

it("相邻 Run、越界、联接及无主引用不会变成现址，原地接续也不会误改", async () => {
  const { k, run, create, invoke, get, legacy } = await fixture();
  const peer = await create("peer-references");
  const root = run.directoryPath;
  await put(path.join(root, "artifacts/a"));
  await put(path.join(peer.directoryPath, "artifacts/a"));
  await put(path.join(k.workspaceB, "artifacts/a"));
  await fs.symlink(k.workspaceB, path.join(root, "artifacts/link"), "junction");
  const evidence = [peer.relativeDirectory + "/artifacts/a", root + "-other/artifacts/a", root + "/../x/artifacts/a",
    path.join(k.workspaceB, "artifacts/a"), "artifacts/link/artifacts/a", "artifacts/a:stream", "file:///outside",
    "unknown", "tmp-old/a", "artifacts/missing", "artifacts/a", root + "/artifacts/a"].map(file => ({ path: file }));
  const result = structuredContent(await invoke("research_update_run_progress", { expectedVersion: 1, summary: "边界", evidence }));
  expect(result).not.toHaveProperty("temporaryReferences");
  const { directory } = await legacy();
  const refs = (await get()).references.evidence;
  expect(refs.map(r => r.status)).toEqual([
    "unresolved", "unresolved", "unresolved", "unresolved", "inaccessible", "unresolved", "unresolved",
    "unresolved", "unresolved", "missing", "available", "available",
  ]);
  expect(refs.slice(0, 10).some(ref => ref.currentPath)).toBe(false);
  const resumed = structuredContent<{ run: { directoryPath: string } }>(await invoke("research_resume_run"));
  expect(resumed.run.directoryPath).toBe(directory);
  const active = await get();
  expect(active.progress.evidence).toEqual(evidence);
  expect(active.references.evidence[11]?.currentPath).toBe(path.join(resumed.run.directoryPath, "artifacts/a"));
  // 目录位置对得上也不能忽略身份不符。
  await fs.writeFile(path.join(resumed.run.directoryPath, "run.json"), JSON.stringify({ id: run.id, topicId: "other" }));
  expect((await get()).references.evidence[10]?.status).toBe("unresolved");
  await fs.writeFile(path.join(resumed.run.directoryPath, "run.json"), JSON.stringify({ id: peer.id }));
  expect((await get()).references.evidence[10]?.status).toBe("unresolved");
});

it("tmp 根联接不进入临时引用清单，也不能打开外部目标", async () => {
  const { k, run, invoke, get } = await fixture();
  const file = path.join(k.workspaceB, "outside");
  await put(file);
  await fs.symlink(k.workspaceB, path.join(run.directoryPath, "tmp"), "junction");
  const update = structuredContent(await invoke("research_update_run_progress",
    { expectedVersion: 1, summary: "联接", evidence: [{ path: "tmp/outside" }] }));
  expect(update).not.toHaveProperty("temporaryReferences");
  expect((await get()).references.evidence[0]).toMatchObject({ status: "inaccessible" });
  expect((await fs.lstat(path.join(run.directoryPath, "tmp"))).isSymbolicLink()).toBe(true);
  expect(await fs.readFile(file, "utf8")).toBe("可读材料");
});

it("旧档没有逐项预警时，只认同一操作的文件级清理记录，不由目录反推叶文件", async () => {
  const { k, run, invoke, get, legacy } = await fixture();
  for (const file of ["tmp/pdfs/known", "tmp/log", "artifacts/r"]) await put(path.join(run.directoryPath, file));
  const evidence = ["tmp/pdfs/known", "tmp/log", "artifacts/r"].map(file => ({ path: run.relativeDirectory + "/" + file }));
  await invoke("research_update_run_progress", { expectedVersion: 1, summary: "旧记录", evidence });
  const moved = await legacy();
  expect((await get()).references.evidence.map(r => r.status)).toEqual(["missing", "cleaned", "available"]);
  // 即使残留同名文件，错误迁移目标也不能为原地址背书。
  k.database.connection.prepare("UPDATE run_archive_operations SET target_directory = ? WHERE id = ?")
    .run(moved.directory + "-other", moved.operationId);
  expect((await get()).references.evidence.map(r => r.status)).toEqual(["unresolved", "unresolved", "unresolved"]);
});

it.each([
  ["tmp/name.txt", "TMP/NAME.TXT", "tmp/name.txt"],
  ["tmp/file", "tmp/FILE", "tmp/file"],
  ["tmp/file", "TMP/FILE", "tmp/file"],
  ["tmp/dir/leaf", "tmp/DIR/leaf", "tmp/dir"],
])("磁盘 %s 与登记 %s 按实际文件身份匹配，重开后保持第 3 版原文", async (disk, spelling, child) => {
  const { k, run, invoke, get, legacy } = await fixture();
  const local = (name: string) => path.join(run.directoryPath, name);
  await put(local(disk));
  // 只在该目录接受这个拼写时才预期删除。敏感文件系统上的另一个名字从未存在。
  const readable = await fs.readFile(local(spelling), "utf8").then(() => true, () => false);
  const evidence = [spelling, "tmp/FILE-old", "tmp/DIR/absent", "tmp/DIR-extra/leaf"].map(path => ({ path }));
  await invoke("research_update_run_progress", { mode: "append", summary: "第一轮" });
  const registration = structuredContent<{ temporaryReferences?: TemporaryReferences }>(await invoke(
    "research_update_run_progress", { expectedVersion: 2, summary: "缓存写法", evidence }));
  const before = await get();
  expect(before.progress).toMatchObject({ version: 3, evidence });
  const bytes = await fs.readFile(local("progress.json"));
  const moved = await legacy(registration.temporaryReferences);
  if (readable) {
    expect(registration.temporaryReferences?.items).toEqual([
      { field: "evidence", index: 0, path: spelling, relativePath: spelling, cleanupPath: child },
    ]);
  } else {
    expect(registration.temporaryReferences).toBeUndefined();
  }
  const db = await KernelDatabase.open(k.config.databasePath);
  try {
    db.initialize();
    const service = new RunProgressService(db);
    const snapshot = service.get(caller, run.id, trace);
    expect(snapshot).toEqual(before.progress);
    const { references } = await service.references(snapshot);
    expect(references.evidence.map(ref => ref.status)).toEqual([
      readable ? "cleaned" : before.references.evidence[0]!.status, "missing", "missing", "missing",
    ]);
    expect(references.evidence.every(ref => !ref.currentPath)).toBe(true);
    expect(await fs.readFile(path.join(moved.directory, "progress.json"))).toEqual(bytes);
  } finally { db.close(); }
});

it("大小写敏感目录中另一拼写和同名兄弟 Run 不得借用删除凭据", async () => {
  const { run, create, invoke, get, legacy } = await fixture();
  const peer = await create("case-peer");
  await put(path.join(peer.directoryPath, "tmp/FILE"));
  await put(path.join(run.directoryPath, "tmp/file"));
  await put(path.join(run.directoryPath, "tmp/dir/leaf"));
  // 在普通 Windows 目录也覆盖大小写敏感查找的 ENOENT，保留其他真实文件系统调用。
  const original = fs.lstat;
  const absent = new Set(["tmp/FILE", "tmp/DIR"].map(name => path.join(run.directoryPath, name)));
  const lookup = vi.spyOn(fs, "lstat").mockImplementation((async (file: string) => {
    if (absent.has(file)) throw Object.assign(new Error("not found"), { code: "ENOENT" });
    return original(file);
  }) as typeof fs.lstat);
  try {
    const evidence = ["tmp/FILE", "tmp/DIR/leaf", "tmp/file", "tmp/dir/leaf", peer.relativeDirectory + "/tmp/FILE"]
      .map(path => ({ path }));
    const update = structuredContent<{ temporaryReferences: TemporaryReferences }>(await invoke(
      "research_update_run_progress", { expectedVersion: 1, summary: "大小写敏感", evidence }));
    expect(update.temporaryReferences.items.map(item => item.index)).toEqual([2, 3]);
    await legacy(update.temporaryReferences);
  } finally { lookup.mockRestore(); }
  expect((await get()).references.evidence.map(item => item.status)).toEqual([
    "missing", "missing", "cleaned", "cleaned", "unresolved",
  ]);
  expect(await fs.readFile(path.join(peer.directoryPath, "tmp/FILE"), "utf8")).toBe("可读材料");
});

it("旧观察无实际名称凭据时不按大小写或前缀猜测，失配清单不能证明清理", async () => {
  const { k, run, invoke, legacy, get } = await fixture();
  for (const name of ["tmp/file", "tmp/dir/leaf", "tmp/prefix-extra"]) await put(path.join(run.directoryPath, name));
  const paths = ["tmp/FILE", "tmp/DIR/leaf", "tmp/prefix", "tmp/file", "tmp/dir/leaf"];
  const update = structuredContent<{ temporaryReferences: TemporaryReferences }>(await invoke("research_update_run_progress", {
    expectedVersion: 1, summary: "旧清单", evidence: paths.map(path => ({ path })),
  }));
  const moved = await legacy(update.temporaryReferences);
  const file = path.join(moved.directory, "manifest.json");
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  // 模拟旧版清单，有清理前读到的原拼写，缺少与枚举名称的对应关系。
  for (const item of manifest.temporaryReferences.items) delete item.cleanupPath;
  const oldManifest = JSON.stringify(manifest);
  await fs.writeFile(file, oldManifest);
  k.database.connection.prepare("UPDATE run_archive_operations SET manifest_sha256 = ? WHERE id = ?")
    .run(createHash("sha256").update(oldManifest).digest("hex"), moved.operationId);
  expect((await get()).references.evidence.map(r => r.status)).toEqual([
    "missing", "missing", "missing", "cleaned", "cleaned",
  ]);
  await fs.appendFile(file, "\n");
  expect((await get()).references.evidence.every(r => r.status === "missing")).toBe(true);
});

it("旧清单与新清理记录并存时按任务核对，路径重新出现后以文件为准", async () => {
  const { k, run, create, invoke, get, legacy } = await fixture();
  const peer = await create("cleanup-peer");
  await put(path.join(run.directoryPath, "tmp/old.log"));
  const evidence = ["tmp/old.log", "tmp/new.csv", "tmp/absent.csv", "tmp/sibling.csv"].map(path => ({ path }));
  const update = structuredContent<{ temporaryReferences: TemporaryReferences }>(await invoke("research_update_run_progress", {
    expectedVersion: 1, summary: "核对清理记录", evidence,
  }));
  const { directory } = await legacy(update.temporaryReferences);
  const record = k.database.connection.prepare(`INSERT INTO run_cleanup_events
    (id, topic_id, run_id, title, action, at, bytes, files_json)
    SELECT ?, topic_id, id, title, 'tmp', ?, 12, ? FROM runs WHERE id=?`);
  const now = new Date().toISOString();
  record.run("cleanup-run", now, JSON.stringify(["tmp/new.csv"]), run.id);
  record.run("cleanup-peer", now, JSON.stringify(["tmp/sibling.csv"]), peer.id);
  expect((await get()).references.evidence.map(ref => ref.status)).toEqual(["cleaned", "cleaned", "missing", "missing"]);
  await put(path.join(directory, "tmp/new.csv"));
  expect((await get()).references.evidence[1]?.status).toBe("available");
});
