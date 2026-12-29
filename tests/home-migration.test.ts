import { afterEach, beforeEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";

const require = createRequire(import.meta.url);
const layout = require("../scripts/home/layout.cjs");
const { homeDir, workbenchDir, desktopDir } = require("../shared/dashbear-home.cjs");
const { migrate, recover, describe: inspect } = require("../scripts/home/migrate.cjs");
const { resumeDirectory } = require("../desktop/lib/chat/assignment.cjs");
let temp: string, env: NodeJS.ProcessEnv, paths: ReturnType<typeof layout.locations>;
const log = () => {};
const make = (dir: string) => fs.mkdirSync(dir, { recursive: true });
const write = (f: string, s: string) => fs.writeFileSync(f, s);
const result = (archived: boolean) => ({ total: 2, verified: 2, archived: Number(archived) * 2, failed: [] });

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "db-home-test-"));
  env = {
    HOME: temp,
    USERPROFILE: temp,
    LOCALAPPDATA: path.join(temp, "local"),
    APPDATA: path.join(temp, "roaming"),
    XDG_CONFIG_HOME: path.join(temp, "xdg"),
  };
  paths = layout.locations(env);
  const p = paths;
  make(p.oldRuntime.directory);
  make(path.join(p.workbench, "chat"));
  make(path.join(p.workbench, "assignments", "s"));
  make(path.join(p.legacy, "examples", "paper"));
  make(path.join(p.root, "profiles"));
  make(path.join(p.desktop, "Partitions", "web"));
  write(path.join(p.desktop, "Partitions", "web", "store"), "web");
  write(path.join(p.root, "profiles", "original"), "keep");
  write(p.oldRuntime.stopped, "stop");
  write(path.join(p.kernel, "config.json"), JSON.stringify({ databasePath: "", host: "127.0.0.1" }));
  const k = new DatabaseSync(path.join(p.kernel, "kernel.sqlite3"));
  k.exec("CREATE TABLE topics(id,workspace_root,workspace_key); CREATE TABLE runs(id);");
  const example = path.join(p.legacy, "examples", "paper");
  k.prepare("INSERT INTO topics VALUES(?,?,?)").run("t1", example, example.toLowerCase());
  k.close();
  const c = new DatabaseSync(path.join(p.workbench, "chat", "sessions.sqlite"));
  c.exec(
    "CREATE TABLE sessions(id,topic,data); CREATE TABLE messages(id); CREATE TABLE files(id); INSERT INTO messages VALUES(1)",
  );
  c.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
    "s",
    "t1",
    JSON.stringify({ role: "subchat", nativeId: "n", provider: "claude" }),
  );
  c.close();
});
afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

it("只读检查，切换前验证，旧路径仍能找到历史，课题真实路径不变", async () => {
  const p = paths;
  const before = inspect(p);
  expect(fs.existsSync(p.marker)).toBe(false);
  expect(homeDir(env)).toBe(p.legacy);
  const calls: boolean[] = [];
  const sync = async (_: unknown, archive: boolean) => {
    calls.push(archive);
    expect(fs.existsSync(p.marker)).toBe(archive);
    return result(archive);
  };
  const marker = await migrate(p, { log, sync });
  expect(marker.snapshot).toEqual(before.snapshot);
  expect(marker.retained).toEqual([path.join(p.legacy, "examples")]);
  expect(fs.existsSync(path.join(marker.backup, "sessions.sqlite"))).toBe(true);
  expect(homeDir(env)).toBe(p.root);
  expect(workbenchDir(desktopDir(env), env)).toBe(p.newWorkbench);
  expect(fs.readFileSync(path.join(p.root, "profiles", "original"), "utf8")).toBe("keep");
  expect(fs.readFileSync(path.join(desktopDir(env), "Partitions", "web", "store"), "utf8")).toBe("web");
  expect(fs.readFileSync(p.newRuntime.stopped, "utf8")).toBe("stop");
  expect(fs.realpathSync(p.oldRuntime.stopped)).toBe(fs.realpathSync(p.newRuntime.stopped));
  const cwd = path.join(p.newWorkbench, "assignments", "s");
  const s = { sessionId: "s", nativeId: "n", provider: "claude", role: "subchat" };
  expect(await resumeDirectory(p.newWorkbench, s, cwd)).toBe(path.join(p.workbench, "assignments", "s"));
  expect(await resumeDirectory(p.newWorkbench, { ...s, nativeId: "new" }, cwd)).toBe(cwd);
  expect(await resumeDirectory(p.newWorkbench, { ...s, provider: "codex" }, cwd)).toBe(cwd);
  expect(await migrate(p, { log, sync })).toEqual(marker);
  expect(calls).toEqual([false, true]);
});
it("核验失败不碰原生历史，逆序恢复并允许重试", async () => {
  const p = paths,
    before = inspect(p);
  const sync = async (_: unknown, archive: boolean) => {
    expect(archive).toBe(false);
    return { ...result(false), verified: 1 };
  };
  await expect(migrate(p, { log, sync })).rejects.toThrow("验证不完整");
  expect(inspect(p)).toEqual(before);
  expect(fs.lstatSync(p.workbench).isDirectory()).toBe(true);
  await migrate(p, { log, sync: async (_: unknown, b: boolean) => result(b) });
  expect(inspect(p).done).toBe(true);
});
it("归档中断不回退已启用的新目录，重试继续归档", async () => {
  const p = paths;
  await expect(
    migrate(p, {
      log,
      sync: async (_: unknown, b: boolean) => {
        if (b) throw Error("interrupted");
        return result(false);
      },
    }),
  ).rejects.toThrow("interrupted");
  expect(inspect(p).done).toBe(true);
  const marker = await migrate(p, {
    log,
    sync: async (_: unknown, b: boolean) => {
      expect(b).toBe(true);
      return result(b);
    },
  });
  expect(marker.archiveComplete).toBe(true);
});
it("改名后意外退出可恢复，拒绝无关目录或未核实的路径", async () => {
  const p = paths,
    before = inspect(p);
  const [from, to] = before.steps[0];
  fs.renameSync(from, to);
  layout.write(p.pending, { pid: -1, steps: [[from, to]], snapshot: before.snapshot });
  await recover(p);
  expect(inspect(p)).toEqual(before);
  layout.write(p.pending, { pid: -1, steps: [[p.root, p.legacy]], snapshot: before.snapshot });
  await expect(recover(p)).rejects.toThrow("路径不一致");
});
it("拒绝覆盖已有目录，内核运行时拒绝切换", async () => {
  const p = paths;
  layout.write(p.oldRuntime.lock, { pid: process.pid });
  await expect(migrate(p, { log })).rejects.toThrow("仍在运行");
  make(p.newWorkbench);
  expect(() => inspect(p)).toThrow("目录冲突");
  expect(fs.existsSync(p.pending)).toBe(false);
});
