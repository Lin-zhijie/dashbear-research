import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, symlink, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { MemoryStore } = createRequire(import.meta.url)("../desktop/lib/chat/memory-store.cjs");
let dir: string, root: string, shared: string, store: InstanceType<typeof MemoryStore>;
const create = () => new MemoryStore({ root, dir, topicId: "topic" });
const daily = (day: string) => path.join(shared, "days", day + ".md");
const apply = async (changes: object[], actor = "user") =>
  store.apply({ actor, changes, version: (await store.read()).version });
const note = (text: string, sourceRow = 1, sessionId = "first") =>
  ({ op: "add", text, sourceRow, sessionId, source: "原对话 " + sourceRow, scope: "local" });

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "dashbear-memory-"));
  root = path.join(dir, "topic");
  await mkdir(root);
  shared = path.join(root, ".dashbear", "memory");
  store = create();
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it("按日保留有效短句，归档可恢复，忘记后清理历史且不复用编号", async () => {
  const start = await apply([{ op: "add", text: "短句。", source: "报告" }]);
  const file = daily(start.items[0].day);
  expect(await readFile(file, "utf8")).toContain("- [M001] 短句。");
  await apply([{ op: "archive", id: "M001" }]);
  expect(await readdir(path.dirname(file))).toEqual([]);
  expect((await create().read()).items[0]).toMatchObject({ archived: true, source: "报告" });
  await apply([{ op: "restore", id: "M001" }]);
  expect(await readFile(file, "utf8")).toContain("短句。");
  const forgotten = await apply([{ op: "forget", id: "M001" }]);
  expect(forgotten.history).toEqual([]);
  expect((await apply([{ op: "add", text: "新句" }])).items[0].id).toBe("M002");
});

it("同版本并发只有一次发布成功，失败及取消不毒化下次保存", async () => {
  const version = (await store.read()).version;
  const request = { actor: "user", version, changes: [{ op: "add", text: "唯一" }] };
  const results = await Promise.allSettled([store.apply(request), create().apply(request)]);
  expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
  expect(results.find(x => x.status === "rejected")?.reason.code).toBe("MEMORY_CONFLICT");
  await expect(store.apply({ ...request, signal: AbortSignal.abort() })).rejects.toThrow();
  await expect(apply([{ op: "add", text: "有效" }, { op: "add", text: "两\n行" }])).rejects.toThrow();
  expect((await apply([{ op: "add", text: "第二句" }])).items).toHaveLength(2);
});

it("人工编辑日文件后旧整理版本失效，再读保留人工内容，拒绝覆盖异常文件", async () => {
  const start = await apply([{ op: "add", text: "原句" }]);
  const file = daily(start.items[0].day);
  await writeFile(file, "- [M001] 新句\n");
  const changes = [{ op: "archive", id: "M001" }];
  await expect(store.apply({ actor: "tidy", version: start.version, changes })).rejects.toMatchObject({ code: "MEMORY_CONFLICT" });
  await expect(apply(changes, "tidy")).rejects.toThrow("人工");
  expect((await store.read()).items[0]).toMatchObject({ text: "新句", manual: true, revision: 2 });
  await writeFile(file, "手工笔记");
  await expect(store.read()).rejects.toThrow("无法识别");
  expect(await readFile(file, "utf8")).toBe("手工笔记");
});

it("自动提炼只留本机，清空清除关联历史并阻断迟到提炼，收藏转独立本机记录", async () => {
  await apply([note("清除"), note("保留"), note("较新", 3), note("另一会话", 1, "second")], "extract");
  await apply([{ op: "star", id: "L002", starred: true }]);
  await apply([{ op: "star", id: "L002", starred: false }]);
  expect(await readdir(root)).toEqual([]);
  const result = await create().clearSession("first", 2);
  expect(JSON.stringify(result)).not.toContain("清除");
  expect(result.items.map((item: { text: string }) => item.text)).toEqual(["保留", "较新", "另一会话"]);
  expect(result.items[0].sessionId).toBeUndefined();
  await expect(apply([note("清除")], "extract")).rejects.toMatchObject({ code: "MEMORY_CONFLICT" });
  const published = await apply([{ op: "publish", id: "L003" }]);
  expect(published.items.at(-1)).toMatchObject({ scope: "topic", text: "较新", id: "M001" });
  expect(await readFile(path.join(shared, "index.json"), "utf8")).not.toContain("原对话");
});

it("整理按范围保护人工修订与收藏，整批差异可撤销", async () => {
  await apply([{ op: "add", text: "一" }, { op: "add", text: "二" }]);
  await apply([note("三")], "extract");
  const changes = [{ op: "edit", id: "M001", text: "一、二" }, { op: "archive", id: "M002" }];
  await expect(apply([...changes, { op: "archive", id: "L001" }], "tidy")).rejects.toThrow("不同范围");
  const tidy = await apply(changes, "tidy");
  expect(tidy.history[0].summary).toContain("一 → 一、二");
  const undone = await apply([{ op: "undo", id: tidy.history[0].id }]);
  expect(undone.items[1]).toMatchObject({ text: "一", revision: 3 });
  expect(undone.items[2].archived).toBe(false);
  await apply([{ op: "star", id: "M002", starred: true }]);
  await expect(apply(changes, "tidy")).rejects.toThrow("收藏");
  await apply([{ op: "edit", id: "M001", text: "人工" }]);
  await expect(apply([changes[0]!], "tidy")).rejects.toThrow("人工");
});

it("拒绝目录联接与硬链接", async () => {
  const outside = path.join(dir, "outside");
  await mkdir(outside);
  await symlink(outside, path.join(root, ".dashbear"), "junction");
  await expect(store.read()).rejects.toThrow("链接");
  expect(await readdir(outside)).toEqual([]);
  await rm(path.join(root, ".dashbear"), { recursive: true });
  await mkdir(path.join(shared, "days"), { recursive: true });
  const original = path.join(outside, "private");
  await writeFile(original, "外部内容");
  await link(original, daily("2026-12-01"));
  await expect(store.read()).rejects.toThrow("独立");
});

it("跨日发布在第二个日文件写入失败时恢复已写日文件和原版本", async () => {
  await mkdir(path.join(shared, "days"), { recursive: true });
  await writeFile(daily("2026-12-27"), "- [M001] 甲\n");
  await writeFile(daily("2026-12-28"), "- [M002] 乙\n");
  const initial = await store.read();
  const fs = createRequire(import.meta.url)("node:fs/promises") as typeof import("node:fs/promises");
  const rename = fs.rename;
  const fail = vi.spyOn(fs, "rename").mockImplementation(async (source, target) => {
    if (target === daily("2026-12-28")) throw Error("模拟磁盘占用");
    return rename(source, target);
  });
  try {
    await expect(apply([{ op: "edit", id: "M001", text: "新甲" }, { op: "edit", id: "M002", text: "新乙" }]))
      .rejects.toThrow("模拟磁盘占用");
  } finally {
    fail.mockRestore();
  }
  expect(await create().read()).toEqual(initial);
  expect(await readFile(daily("2026-12-27"), "utf8")).toBe("- [M001] 甲\n");
});

it("课题日文件暂时损坏时也能清除本机派生记录", async () => {
  await apply([note("私有内容")], "extract");
  await mkdir(path.join(shared, "days"), { recursive: true });
  const file = daily("2026-12-27");
  await writeFile(file, "异常");
  await expect(store.clearSession("first", 1)).rejects.toThrow("无法识别");
  await writeFile(file, "- [M001] 独立决定\n");
  expect(JSON.stringify(await create().read())).not.toContain("私有内容");
});

it("不同课题和独立配置不共享会话内容，拒绝自动写到公开范围", async () => {
  await apply([note("甲私有")], "extract");
  await expect(apply([{ ...note("不应保存"), scope: "topic" }], "extract")).rejects.toThrow("本机");
  const otherRoot = path.join(dir, "second");
  await mkdir(otherRoot);
  const other = new MemoryStore({ dir, topicId: "second", root: otherRoot });
  expect((await other.read()).items).toEqual([]);
  const secondProfile = path.join(dir, "profile");
  await mkdir(secondProfile);
  const independent = new MemoryStore({ dir: secondProfile, topicId: "topic", root });
  await apply([{ op: "add", text: "共享", starred: true }]);
  const sharedView = await independent.read();
  expect(sharedView.items).toHaveLength(1);
  expect(sharedView.items[0]).toMatchObject({ text: "共享", starred: true });
  expect(sharedView.history).toEqual([]);
});

it("同批清空只抹去对应会话的历史，不能以撤销恢复已清空的短句", async () => {
  const start = await apply([note("甲"), note("乙", 1, "second")], "extract");
  await apply([{ op: "edit", id: "L001", text: "修订甲" }], "tidy");
  await store.clearSession("first", 1);
  const result = await store.read();
  expect(JSON.stringify(result)).not.toContain("甲");
  expect(result.history[0].summary).toContain("乙");
  const undone = await apply([{ op: "undo", id: start.history[0].id }]);
  expect(undone.items).toEqual([]);
});
