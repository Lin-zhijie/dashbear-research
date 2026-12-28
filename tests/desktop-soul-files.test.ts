import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const { readSouls, saveSoul } = createRequire(import.meta.url)("../desktop/lib/chat/soul.cjs");
let root: string, chat: string, topic: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dashbear-soul-"));
  chat = join(root, "chat");
  topic = join(root, "课题");
  await Promise.all([mkdir(chat), mkdir(topic)]);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("只读不建目录，未选择课题时只提供共同与角色全局层", async () => {
  const solo = await readSouls(chat, undefined, "core");
  const both = await readSouls(chat, topic, "core");
  expect(solo).toEqual({ shared: both.shared, global: both.global });
  expect(both.global).toMatchObject({ path: join(chat, "roles/core/SOUL.md"), exists: false, text: "" });
  expect(both.topic).toMatchObject({ path: join(topic, ".dashbear/roles/core/SOUL.md"), exists: false, text: "" });
  await expect(saveSoul(chat, undefined, "core", { scope: "topic", text: "x" })).rejects.toThrow(/课题/);
  await expect(saveSoul(chat, topic, "core", { scope: "other", text: "x" })).rejects.toThrow(/范围/);
  await expect(saveSoul(chat, topic, "core", { scope: "topic", text: "", expectedVersion: both.topic.version }))
    .resolves.toEqual(both);
  expect(await readdir(chat)).toEqual([]);
  expect(await readdir(topic)).toEqual([]);
});

it("同一角色跨课题复用全局正文，清空课题层不改动其他角色或全局文件", async () => {
  const role = "fourth-2";
  const other = join(root, "other");
  await mkdir(other);
  const start = await readSouls(chat, topic, role);
  const text = "  # 用词\r\n\r\n先说结果 🐻\n";
  const first = await saveSoul(chat, undefined, role, { scope: "global", text, expectedVersion: start.global.version });
  const both = await saveSoul(chat, topic, role, { scope: "topic", text: "另附推导", expectedVersion: start.topic.version });
  expect(both.global).toEqual(first.global);
  expect(await readFile(first.global.path, "utf8")).toBe(text);
  expect(await readSouls(chat, other, role)).toMatchObject({ global: first.global, topic: { text: "" } });
  for (const id of ["core", "general", "fourth"])
    expect(await readSouls(chat, topic, id)).toMatchObject({ global: { text: "" }, topic: { text: "" } });
  const cleared = await saveSoul(chat, topic, role, { scope: "topic", text: "", expectedVersion: both.topic.version });
  expect(cleared).toMatchObject({ global: first.global, topic: { exists: true, text: "" } });
  expect(await readSouls(chat, topic, role)).toEqual(cleared);
});

it("外部新建、修改与删除使原版本过期，缺少版本或混用另一层版本也不能覆盖", async () => {
  const initial = await readSouls(chat, topic, "general");
  const file = initial.topic.path;
  const save = (expectedVersion?: string) => saveSoul(chat, topic, "general", { scope: "topic", text: "旧草稿", expectedVersion });
  await expect(save()).rejects.toThrow(/已更新/);
  await expect(save(initial.global.version)).rejects.toThrow(/已更新/);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "");
  await expect(save(initial.topic.version)).rejects.toThrow(/已更新/);
  const empty = await readSouls(chat, topic, "general");
  await writeFile(file, "\uFEFF外部正文");
  await expect(save(empty.topic.version)).rejects.toThrow(/已更新/);
  const edited = await readSouls(chat, topic, "general");
  expect(edited.topic.exists).toBe(true);
  expect(edited.topic.text).toBe("外部正文");
  await writeFile(file, "外部改动");
  await expect(save(edited.topic.version)).rejects.toThrow(/已更新/);
  expect(await readFile(file, "utf8")).toBe("外部改动");
  await rm(file);
  await expect(save(edited.topic.version)).rejects.toThrow(/已更新/);
});

it("同时保存只有一份生效，既有临时文件不会被覆盖或清理", async () => {
  const { global } = await readSouls(chat, topic, "core");
  const save = (text: string, expectedVersion = global.version) =>
    saveSoul(chat, topic, "core", { scope: "global", text, expectedVersion });
  const results = await Promise.allSettled([save("甲"), save("乙")]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const current = (await readSouls(chat, topic, "core")).global;
  expect(current.text).toEqual(results[0]?.status === "fulfilled" ? "甲" : "乙");
  expect(await readdir(dirname(global.path))).toEqual(["SOUL.md"]);
  await writeFile(global.path + ".tmp", "待恢复");
  await expect(save("丙", current.version)).rejects.toThrow(/未完成/);
  expect(await readFile(global.path + ".tmp", "utf8")).toBe("待恢复");
  expect(await readFile(global.path, "utf8")).toBe(current.text);
});

it("正文须是有界 UTF-8 文本，损坏的外部文件保留原样", async () => {
  const { global } = await readSouls(chat, topic, "core");
  const save = (text: unknown) => saveSoul(chat, topic, "core", { scope: "global", text, expectedVersion: global.version });
  for (const bad of [null, "x\0y", "\uD800", "文".repeat(16001)]) await expect(save(bad)).rejects.toThrow(/SOUL/);
  const text = "文".repeat(16000);
  expect((await save(text)).global.text).toBe(text);
  await writeFile(global.path, "a".repeat(16001));
  await expect(readSouls(chat, topic, "core")).rejects.toThrow(/16000/);
  await writeFile(global.path, Buffer.from([0xff]));
  await expect(save("修改")).rejects.toThrow(/UTF-8/);
  expect(await readFile(global.path)).toEqual(Buffer.from([0xff]));
});

it("拒绝路径、别名和大小写混用，Windows 设备名可独立保存", async () => {
  for (const id of ["", ".", "..", "..\\abc", "../abc", "x:abc", "Core", "core.", "_con", "a".repeat(49)])
    await expect(readSouls(chat, topic, id)).rejects.toThrow(/标识/);
  const { global } = await readSouls(chat, topic, "con");
  expect(global.path).toBe(join(chat, "roles/_con/SOUL.md"));
  await saveSoul(chat, topic, "con", { scope: "global", text: "设备名", expectedVersion: global.version });
  expect((await readSouls(chat, topic, "con")).global.text).toBe("设备名");
});

it.each([".dashbear", ".dashbear/roles", ".dashbear/roles/core"])("不读写目录联接 %s", async (part) => {
  const { topic: before } = await readSouls(chat, topic, "core");
  const dir = join(topic, part);
  await mkdir(dirname(dir), { recursive: true });
  await symlink(chat, dir, "junction");
  await expect(readSouls(chat, topic, "core")).rejects.toThrow(/链接/);
  await expect(saveSoul(chat, topic, "core", { scope: "topic", text: "x", expectedVersion: before.version }))
    .rejects.toThrow(/链接/);
  expect(await readdir(chat)).toEqual([]);
});

it("拒绝将目录或硬链接作为 SOUL.md 读写", async () => {
  const { global } = await readSouls(chat, topic, "general");
  await mkdir(global.path, { recursive: true });
  await expect(readSouls(chat, topic, "general")).rejects.toThrow(/普通文件/);
  await rm(global.path, { recursive: true });
  const original = join(root, "private.txt");
  await writeFile(original, "私有");
  await link(original, global.path);
  await expect(readSouls(chat, topic, "general")).rejects.toThrow(/普通文件/);
  await expect(saveSoul(chat, topic, "general", { scope: "global", text: "x", expectedVersion: global.version }))
    .rejects.toThrow(/普通文件/);
  expect(await readFile(original, "utf8")).toBe("私有");
});

it("共同文件独立于角色 ID 和课题，保留旧文件并拒绝过期保存", async () => {
  const { shared, global } = await readSouls(chat, undefined, "core");
  expect(shared.path).toBe(join(chat, "roles/SOUL.md"));
  const sharedChange = { scope: "shared", text: "所有助手", expectedVersion: shared.version };
  await expect(saveSoul(chat, topic, "core", sharedChange)).rejects.toThrow(/全局范围/);
  await expect(saveSoul(chat, undefined, "general", sharedChange)).rejects.toThrow(/全局范围/);
  await saveSoul(chat, undefined, "core", sharedChange);
  await expect(saveSoul(chat, undefined, "core", sharedChange)).rejects.toThrow(/已更新/);
  expect((await readSouls(chat, topic, "core")).global).toEqual(global);
  const plugin = await readSouls(chat, topic, "shared");
  expect(plugin.shared.text).toBe("所有助手");
  expect(plugin.global.text).toBe("");
  await writeFile(shared.path, new Uint8Array([255]));
  const damaged = await readSouls(chat, topic, "shared");
  expect(damaged.sharedError).toContain("UTF-8");
  expect(damaged.shared).toBeUndefined();
  await expect(saveSoul(chat, undefined, "core", sharedChange)).rejects.toThrow(/UTF-8/);
});

it("查看与保存共同偏好不依赖课题 Bot 的角色文件", async () => {
  const { global, shared } = await readSouls(chat, undefined, "core");
  await mkdir(dirname(global.path), { recursive: true });
  await writeFile(global.path, new Uint8Array([255]));
  expect(await readSouls(chat, undefined, "core", true)).toEqual({ shared });
  const result = await saveSoul(chat, undefined, "core", {
    scope: "shared", text: "只读写自己的范围", expectedVersion: shared.version,
  });
  expect(result.shared.text).toBe("只读写自己的范围");
  expect((await readSouls(chat, undefined, "general")).shared).toEqual(result.shared);
});
