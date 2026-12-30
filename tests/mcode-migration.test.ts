import { afterEach, beforeEach, expect, it } from "vitest";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import * as fs from "node:fs";
import path from "node:path";
import os from "node:os";

const load = createRequire(import.meta.url);
const { migrate } = load("../scripts/home/mcode.cjs");
const { database } = load("../scripts/home/mcode-data.cjs");
let root: string, paths: { source: string; target: string; workbench: string };
const parent = "mvs_" + "a".repeat(32),
  child = "mvs_" + "b".repeat(32),
  other = "mvs_" + "c".repeat(32);
const make = (dir: string) => fs.mkdirSync(dir, { recursive: true });
const folder = (home: string, id: string) => path.join(home, "v2/sessions/2026/12/30", id);
const withDb = (file: string, fn: (db: DatabaseSync) => void) => {
  make(path.dirname(file));
  const db = new DatabaseSync(file);
  try {
    fn(db);
  } finally {
    db.close();
  }
};
const source = (fn: (db: DatabaseSync) => void) => withDb(database(paths.source), fn);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mcode-migration-"));
  paths = {
    source: path.join(root, "native"),
    target: path.join(root, "app/agents/mcode-home"),
    workbench: path.join(root, "app/workbench"),
  };
  const cwd = path.join(paths.workbench, "assignments", "bound");
  make(cwd);
  withDb(path.join(paths.workbench, "chat/sessions.sqlite"), (db) => {
    db.exec("CREATE TABLE sessions(id TEXT, data TEXT)");
    db.prepare("INSERT INTO sessions VALUES ('bound', ?)").run(
      JSON.stringify({
        provider: "mcode",
        nativeId: parent,
        status: "idle",
        role: "subchat",
      }),
    );
  });
  source((db) => {
    db.exec(
      [
        "CREATE TABLE local_runtime_sessions(session_id TEXT PRIMARY KEY, parent_session_id TEXT, session_kind TEXT, status TEXT, archived INTEGER, updated_at_ms INTEGER, columnar_version INTEGER, workspace_dir TEXT, project_id INTEGER, history_relative_dir TEXT)",
        "CREATE TABLE local_runtime_projects(project_id INTEGER PRIMARY KEY, workspace_dir TEXT, hidden INTEGER, pinned INTEGER, session_count INTEGER, latest_activity_at_ms INTEGER)",
        "CREATE TABLE local_runtime_session_locks(session_id TEXT)",
        "CREATE TABLE local_runtime_turn_ingress(turn_id TEXT, session_id TEXT, status TEXT)",
        "CREATE TABLE local_runtime_background_tasks(owner_session_id TEXT, status TEXT)",
        "CREATE TABLE local_runtime_message_rows(session_id TEXT, body TEXT)",
        "CREATE TABLE local_runtime_preferences(secret TEXT)",
        "INSERT INTO local_runtime_preferences VALUES ('personal')",
        "CREATE VIRTUAL TABLE local_runtime_sessions_fts USING fts5(session_id UNINDEXED, title)",
        "CREATE TRIGGER project_count AFTER UPDATE OF archived ON local_runtime_sessions WHEN NEW.parent_session_id IS NULL BEGIN UPDATE local_runtime_projects SET session_count=1-NEW.archived WHERE project_id=NEW.project_id; END",
      ].join(";"),
    );
    db.prepare("INSERT INTO local_runtime_projects VALUES (1,?,0,0,1,0),(2,?,0,0,1,0)").run(cwd, root);
    for (const [index, id] of [parent, child, other].entries()) {
      db.prepare("INSERT INTO local_runtime_sessions VALUES (?,?,?,'idle',0,1,3,?,?,?)").run(
        id,
        id === child ? parent : null,
        id === child ? "task" : "conversation",
        id === other ? root : cwd,
        id === other ? 2 : 1,
        "2026/12/30/" + id,
      );
      db.prepare("INSERT INTO local_runtime_message_rows VALUES (?,?)").run(id, id);
      db.prepare("INSERT INTO local_runtime_sessions_fts(rowid,session_id,title) VALUES (?,?,'example')").run(
        index + 50,
        id,
      );
      const sessionDir = folder(paths.source, id);
      make(sessionDir);
      fs.writeFileSync(
        path.join(sessionDir, "manifest.json"),
        JSON.stringify({ sessionId: id, paths: { sessionDir } }),
      );
      fs.writeFileSync(path.join(sessionDir, "messages.jsonl"), id);
    }
  });
  fs.writeFileSync(path.join(paths.source, "config.yaml"), "test-only");
});

afterEach(() => fs.rmSync(root, { force: true, recursive: true, maxRetries: 3 }));

it("按工作区、原生 ID 和父子关系迁移，保留索引行号和原件，第二次执行不重复写入", () => {
  expect(migrate(paths, "--check")).toMatchObject({ sessions: 2, archived: 0, projects: 1 });
  expect(fs.existsSync(paths.target)).toBe(false);
  const result = migrate(paths, "--apply");
  expect(result).toMatchObject({ bound: 1, sessions: 2, archived: 2, messages: 2, files: 4, complete: true });
  expect(fs.existsSync(path.join(result.backup, "runtime-state.sqlite"))).toBe(true);
  expect(fs.existsSync(path.join(paths.target, "config.yaml"))).toBe(false);
  expect(fs.existsSync(folder(paths.target, other))).toBe(false);
  for (const id of [parent, child]) {
    const dir = folder(paths.target, id);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")).paths.sessionDir).toBe(dir);
    expect(fs.readFileSync(path.join(dir, "messages.jsonl"), "utf8")).toBe(id);
    expect(fs.readFileSync(path.join(folder(paths.source, id), "messages.jsonl"), "utf8")).toBe(id);
  }
  withDb(database(paths.target), (db) => {
    expect(db.prepare("SELECT rowid FROM local_runtime_sessions_fts ORDER BY rowid").all()).toEqual([
      { rowid: 50 },
      { rowid: 51 },
    ]);
    expect(db.prepare("SELECT * FROM local_runtime_preferences").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM local_runtime_sessions WHERE archived=1").all()).toEqual([]);
  });
  source((db) => {
    expect(db.prepare("SELECT session_id FROM local_runtime_sessions WHERE archived=0").all()).toEqual([
      { session_id: other },
    ]);
    expect(db.prepare("SELECT project_id FROM local_runtime_projects WHERE hidden=1").all()).toEqual([
      { project_id: 1 },
    ]);
  });
  expect(migrate(paths, "--apply")).toMatchObject({ complete: true, archived: 2 });
});

it("预演保留原件，混合项目只归档已核对的会话", () => {
  source((db) => {
    db.prepare("UPDATE local_runtime_sessions SET project_id=1 WHERE session_id=?").run(other);
  });
  const result = migrate(paths, "--rehearse");
  expect(fs.existsSync(database(result.stage))).toBe(true);
  expect(fs.existsSync(paths.target)).toBe(false);
  expect(migrate(paths, "--apply")).toMatchObject({ projects: 0, archived: 2 });
  source((db) => expect(db.prepare("SELECT * FROM local_runtime_projects WHERE hidden=1").all()).toEqual([]));
});

it("会话占用时拒绝切换，已有目标不能被覆盖", () => {
  source((db) => {
    db.prepare("INSERT INTO local_runtime_session_locks VALUES (?)").run(child);
  });
  expect(() => migrate(paths, "--apply")).toThrow("派工或锁");
  source((db) => db.exec("DELETE FROM local_runtime_session_locks"));
  make(paths.target);
  fs.writeFileSync(path.join(paths.target, "keep"), "original");
  expect(() => migrate(paths, "--apply")).toThrow("禁止覆盖");
  expect(fs.readFileSync(path.join(paths.target, "keep"), "utf8")).toBe("original");
  expect(fs.existsSync(paths.target + ".importing")).toBe(false);
});

it("拒绝越界历史路径，清单不符时也不归档原件", () => {
  source((db) => {
    db.prepare("UPDATE local_runtime_sessions SET history_relative_dir='../external' WHERE session_id=?").run(
      child,
    );
  });
  expect(() => migrate(paths, "--apply")).toThrow("目录格式");
  source((db) => {
    db.prepare("UPDATE local_runtime_sessions SET history_relative_dir=? WHERE session_id=?").run(
      "2026/12/30/" + child,
      child,
    );
  });
  fs.copyFileSync(
    path.join(folder(paths.source, parent), "manifest.json"),
    path.join(folder(paths.source, child), "manifest.json"),
  );
  expect(() => migrate(paths, "--apply")).toThrow("清单");
  source((db) => expect(db.prepare("SELECT * FROM local_runtime_sessions WHERE archived=1").all()).toEqual([]));
});

it("如原生项目仍有活动计数，回滚整组归档和目标目录", () => {
  source((db) => db.exec("DROP TRIGGER project_count"));
  expect(() => migrate(paths, "--apply")).toThrow("项目仍有会话");
  expect(fs.existsSync(paths.target)).toBe(false);
  expect(fs.existsSync(paths.target + ".importing")).toBe(false);
  source((db) => expect(db.prepare("SELECT * FROM local_runtime_sessions WHERE archived=1").all()).toEqual([]));
});
