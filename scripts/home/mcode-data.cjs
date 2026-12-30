// MiniMax Code 0.8.9. The runtime ledger alone cannot satisfy ACP session/load.
// Rebuild a database from selected rows. Never clone a personal profile and prune it.
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");

const database = home => path.join(home, "v2/sqlite/runtime-state.sqlite");
const all = (db, sql, ...args) => db.prepare(sql).all(...args);
const scalar = (db, sql) => Object.values(db.prepare(sql).get())[0];
const same = (a, b) => path.relative(fs.realpathSync.native(a), fs.realpathSync.native(b)) === "";
const check = (ok, reason) => { if (!ok) throw Error(reason); };
const digest = data => createHash("sha256").update(data).digest("hex");

function bindings(workbench) {
  const db = new DatabaseSync(path.join(workbench, "chat/sessions.sqlite"), { readOnly: true });
  try {
    return all(db, "SELECT id, data->>'nativeId' native, data->>'role' role, data->>'status' status, " +
      "data->>'cwd' cwd FROM sessions WHERE data->>'provider'='mcode' ORDER BY id");
  } finally { db.close(); }
}

function inventory(db, workbench, previous = false) {
  const bound = bindings(workbench);
  const sessions = all(db, "SELECT session_id, parent_session_id, session_kind, status, archived, updated_at_ms, " +
    "columnar_version, workspace_dir, project_id, history_relative_dir FROM local_runtime_sessions ORDER BY session_id");
  const selected = new Map();
  for (const row of bound) {
    if (!row.native && row.status === "idle") continue;
    const session = sessions.find(s => s.session_id === row.native);
    if (previous && !session) continue; // Native sessions created after cutover live only in the new profile.
    check(/^[a-zA-Z0-9_-]+$/.test(row.id) && session && !session.parent_session_id &&
      session.session_kind === "conversation", "会话绑定缺失或不兼容，未执行迁移。");
    const assigned = row.role === "subchat";
    const cwd = assigned ? path.join(workbench, "assignments", row.id) : row.cwd;
    check(cwd && same(session.workspace_dir, cwd), "会话所在目录与 DashBear 绑定不符。");
    selected.set(row.native, { cwd, assigned });
  }
  for (let size = -1; size !== selected.size;) {
    size = selected.size;
    for (const row of sessions) {
      const parent = selected.get(row.parent_session_id);
      if (parent) {
        check(same(parent.cwd, row.workspace_dir), "子会话不属于当前工作目录。");
        selected.set(row.session_id, parent);
      }
    }
  }
  const rows = sessions.filter(s => selected.has(s.session_id));
  check(rows.length && rows.every(s => s.columnar_version === 3 && /^mvs_[a-f0-9]{32}$/.test(s.session_id)),
    "未找到可迁移的 MiniMax Code v3 会话。");
  const projects = all(db, "SELECT project_id, workspace_dir, hidden, pinned, session_count, latest_activity_at_ms " +
    "FROM local_runtime_projects ORDER BY project_id").filter(p => rows.some(s => s.project_id === p.project_id));
  const hide = projects.filter(p => !p.pinned && !p.hidden &&
    sessions.filter(s => s.project_id === p.project_id).every(s => {
      const owner = selected.get(s.session_id);
      return owner?.assigned && same(owner.cwd, p.workspace_dir);
    })).map(p => p.project_id);
  db.exec("DROP TABLE IF EXISTS temp.selected; CREATE TEMP TABLE selected(id TEXT PRIMARY KEY)");
  const add = db.prepare("INSERT INTO selected VALUES (?)");
  for (const row of rows) add.run(row.session_id);
  const busy = bound.some(b => b.status !== "idle") || rows.some(s => s.status !== "idle") ||
    scalar(db, "SELECT count(*) FROM local_runtime_session_locks WHERE session_id IN selected") ||
    scalar(db, "SELECT count(*) FROM local_runtime_turn_ingress WHERE session_id IN selected AND status NOT IN ('completed','aborted','failed')") ||
    scalar(db, "SELECT count(*) FROM local_runtime_background_tasks WHERE owner_session_id IN selected AND status NOT IN ('succeeded','failed','canceled')");
  return { bound, rows, projects, hide, busy: Boolean(busy) };
}

function verify(db) {
  check(scalar(db, "PRAGMA quick_check") === "ok" && !all(db, "PRAGMA foreign_key_check").length,
    "MiniMax Code 数据库完整性校验失败。");
}

function importDatabase(snapshot, destination, rows) {
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  check(!fs.existsSync(destination), "目标数据库已存在。");
  const db = new DatabaseSync(destination);
  try {
    db.prepare("ATTACH DATABASE ? AS src").run(snapshot);
    db.exec("PRAGMA foreign_keys=OFF; BEGIN; CREATE TEMP TABLE selected(id TEXT PRIMARY KEY)");
    const add = db.prepare("INSERT INTO selected VALUES (?)");
    for (const row of rows) add.run(row.session_id);
    const tables = all(db, "SELECT name, sql FROM src.sqlite_master WHERE type='table' AND sql IS NOT NULL " +
      "AND name NOT LIKE 'sqlite_%' AND name IN (SELECT name FROM pragma_table_list WHERE schema='src' AND type IN ('table','virtual'))");
    for (const { sql } of tables) db.exec(sql);
    const special = {
      projects: "project_id IN (SELECT project_id FROM src.local_runtime_sessions WHERE session_id IN selected)",
      turn_ingress_sequences: "turn_id IN (SELECT turn_id FROM src.local_runtime_turn_ingress WHERE session_id IN selected)",
      background_tasks: "owner_session_id IN selected",
      session_sidechats: "main_session_id IN selected AND side_session_id IN selected",
      message_search_fts: "rowid IN (SELECT id FROM src.local_runtime_message_search_docs WHERE session_id IN selected)",
      schema_migrations: "1", v2_schema_migrations: "1", session_schema_migrations: "1",
    };
    for (const { name, sql } of tables) {
      check(/^[a-zA-Z0-9_]+$/.test(name), "发现未知表名。");
      const key = name.replace(/^local_runtime_/, "");
      if (["session_locks", "session_clio_outbox", "v2_session_auto_resume", "v2_cron_runs"].includes(key)) continue;
      const cols = all(db, "PRAGMA src.table_info(" + name + ")");
      const where = special[key] ?? (cols.some(c => c.name === "session_id") ? "session_id IN selected" : null);
      if (!where) continue;
      const fields = /CREATE VIRTUAL TABLE/i.test(sql) ? "rowid,*" : "*";
      const names = fields === "*" ? "" : "(rowid," + cols.map(c => c.name).join(",") + ")";
      db.exec("INSERT INTO main." + name + names + " SELECT " + fields + " FROM src." + name + " WHERE " + where);
      check(scalar(db, "SELECT count(*) FROM main." + name) === scalar(db, "SELECT count(*) FROM src." + name + " WHERE " + where),
        "原生记录数量不符。");
    }
    for (const { sql } of all(db, "SELECT sql FROM src.sqlite_master WHERE type IN ('index','trigger','view') AND sql IS NOT NULL"))
      db.exec(sql);
    db.exec("COMMIT; DETACH DATABASE src; PRAGMA foreign_keys=ON");
    verify(db);
    check(scalar(db, "SELECT count(*) FROM local_runtime_sessions") === rows.length, "迁移会话数不符。");
    return scalar(db, "SELECT count(*) FROM local_runtime_message_rows");
  } finally { db.close(); }
}

function histories(source, target, stage, rows) {
  const hashes = {};
  const regular = file => {
    const stat = fs.lstatSync(file);
    check(!stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)),
      "会话目录包含链接或特殊文件。");
    return stat;
  };
  for (const { session_id, history_relative_dir: rel } of rows) {
    check(/^\d{4}\/\d\d\/\d\d\/[a-zA-Z0-9_-]+$/.test(rel), "历史目录格式不受支持。");
    const folder = path.join("v2/sessions", rel);
    let from = source;
    for (const part of folder.split(path.sep)) {
      from = path.join(from, part);
      check(regular(from).isDirectory(), "会话目录缺失。");
    }
    const copy = name => {
      const file = path.join(from, name);
      const dest = stage && path.join(stage, folder, name);
      if (regular(file).isDirectory()) {
        if (dest) fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
        for (const child of fs.readdirSync(file).sort()) copy(path.join(name, child));
        return;
      }
      let data = fs.readFileSync(file);
      hashes[path.join(rel, name)] = digest(data);
      if (name === "manifest.json") {
        const manifest = JSON.parse(data);
        check(manifest.sessionId === session_id && !path.relative(from, manifest.paths.sessionDir), "会话清单与绑定不符。");
        for (const [key, old] of Object.entries(manifest.paths)) {
          const suffix = path.relative(from, old);
          check(!path.isAbsolute(suffix) && !suffix.startsWith(".."), "清单指向会话目录之外。");
          manifest.paths[key] = path.join(target, folder, suffix);
        }
        data = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
      }
      if (dest) {
        fs.writeFileSync(dest, data, { flag: "wx", mode: 0o600 });
        check(digest(fs.readFileSync(dest)) === digest(data), "历史文件写入后校验失败。");
      }
    };
    copy("");
    check(hashes[path.join(rel, "manifest.json")], "原生会话清单缺失。");
  }
  return hashes;
}

module.exports = { database, inventory, importDatabase, histories, check, verify, all, scalar };
