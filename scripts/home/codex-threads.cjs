// Node 24。工作台停止写入后运行，所有 SQLite 连接只读，线程修改仅由 Codex 自己完成。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { withServer, resume, verifyTurns } = require("./codex-server.cjs");

const stateFile = "state_5.sqlite", historyFile = "thread_history_1.sqlite";
const clean = file => path.normalize(file.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, ""));
const same = (a, b) => path.isAbsolute(a) && path.isAbsolute(b) && !path.relative(clean(a), clean(b));
const active = "SELECT id, originator, cwd, rollout_path, archived FROM threads";
const hash = data => createHash("sha256").update(data).digest("hex");

function read(file, run) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    return run(db);
  } finally {
    db.close();
  }
}

function inventory(home, run) {
  return read(path.join(home, stateFile), db => read(path.join(home, historyFile), history => {
    const find = db.prepare(active + " WHERE id=?");
    const turns = history.prepare("SELECT turn_id FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal");
    const items = history.prepare("SELECT turn_id,item_id,item_type FROM thread_items WHERE thread_id=? ORDER BY rollout_ordinal,item_id");
    const tools = db.prepare("SELECT name FROM thread_dynamic_tools WHERE thread_id=? ORDER BY position");
    return run({
      db,
      find: id => find.get(id),
      toolNames: id => tools.all(id).map(x => x.name),
      history(id) {
        const records = items.all(id);
        return {
          turns: turns.all(id).map(x => x.turn_id),
          items: records.length,
          itemHash: hash(JSON.stringify(records)),
          calls: records.filter(x => /tool|command|file_?change|web_?search/i.test(x.item_type)).length,
        };
      },
    });
  }));
}

function bindings(workbench) {
  return read(path.join(workbench, "chat", "sessions.sqlite"), db => {
    const map = new Map();
    for (const { data } of db.prepare("SELECT data FROM sessions").iterate()) {
      const s = JSON.parse(data);
      if (!s.nativeId || (s.provider && s.provider !== "codex")) continue;
      if (map.has(s.nativeId)) throw Error("原生线程绑定不唯一");
      map.set(s.nativeId, s);
    }
    return map;
  });
}

function destination(row, session, oldWorkbench, workbench) {
  const cwd = clean(row.cwd);
  const relative = path.relative(oldWorkbench, cwd);
  const sub = session ? session.role === "subchat" : /^assignments[\\/][^\\/]+$/i.test(relative);
  if (sub) {
    const id = session ? session.sessionId : path.basename(cwd);
    if (!id || /[\\/:]/.test(id) || id === "." || id === ".." ||
        !same(cwd, path.join(oldWorkbench, "assignments", id))) throw Error("子会话工作目录不符");
    return path.join(workbench, "assignments", id);
  }
  if (session && !same(cwd, session.cwd)) throw Error("主会话工作目录不符");
  return cwd;
}

// 只解析首行。保留整份原始字节，包括未知字段、工具定义与可能很大的输出。
function snapshot(index, thread, session, options) {
  const { sourceHome, targetHome, oldWorkbench, workbench } = options;
  const { id } = thread;
  const source = clean(thread.rollout_path);
  const relative = path.relative(sourceHome, source);
  if (!relative.startsWith("sessions" + path.sep) || !source.endsWith("-" + id + ".jsonl") ||
      !same(source, fs.realpathSync.native(source)) || !fs.lstatSync(source).isFile())
    throw Error("源记录路径异常");
  const bytes = fs.readFileSync(source);
  const end = bytes.indexOf(10);
  if (end < 0 || bytes.at(-1) !== 10) throw Error("记录尚未写完");
  let meta;
  try { meta = JSON.parse(bytes.toString("utf8", 0, end)); } catch { throw Error("会话元数据损坏"); }
  const p = meta.payload;
  if (meta.type !== "session_meta" || p.id !== id || p.originator !== "dashbear" ||
      (!session && !same(p.cwd, thread.cwd))) throw Error("会话元数据与来源不符");
  const names = (p.dynamic_tools || []).map(tool => tool.name);
  // 旧版自定义模型的原始配置已退役。只对已在工作台归档、所属配置可核对的历史重建索引。
  const archivedProvider = session?.archived && /^[a-f0-9-]{36}$/.test(session.profileId || "") &&
    p.model_provider === "dashbear_" + session.profileId.replaceAll("-", "") ? p.model_provider : undefined;
  if (index.toolNames(id).some(name => !names.includes(name))) throw Error("原生工具定义缺失");
  const cwd = destination(thread, session, oldWorkbench, workbench);
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw Error("工作目录不存在");
  const history = index.history(id);
  if (!history.turns.length || !history.items) throw Error("源会话缺少可核对的历史");
  return {
    id, source, cwd, target: path.join(targetHome, relative), sourceCwd: thread.cwd, archivedProvider,
    size: bytes.length, digest: hash(bytes), tools: names.length, ...history,
  };
}

function checkCopy(row) {
  const st = fs.lstatSync(row.target);
  if (!st.isFile() || st.nlink !== 1 || !same(row.target, fs.realpathSync.native(row.target)))
    throw Error("目标记录不是独立文件");
  const data = fs.readFileSync(row.target);
  if (data.length < row.size || hash(data.subarray(0, row.size)) !== row.digest)
    throw Error("目标与源记录不同，已保留两份文件");
  // resume 会追加设置，不可覆盖已有新轮次或其他未知内容。
  for (const line of data.toString("utf8", row.size).split("\n")) {
    if (!line) continue;
    let event;
    try { event = JSON.parse(line); } catch { throw Error("目标记录尾部不完整"); }
    const p = event.payload;
    if (event.type !== "event_msg" || p.type !== "thread_settings_applied" || p.thread_id !== row.id)
      throw Error("目标已有其他活动");
    if (!same(p.thread_settings.cwd, row.cwd)) throw Error("目标工作目录已变化");
  }
}

function copy(row, targetHome) {
  let dir = targetHome;
  for (const part of path.relative(targetHome, path.dirname(row.target)).split(path.sep)) {
    dir = path.join(dir, part);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    if (!fs.lstatSync(dir).isDirectory() || !same(dir, fs.realpathSync.native(dir)))
      throw Error("目标目录异常");
  }
  const created = !fs.existsSync(row.target);
  if (created) fs.copyFileSync(row.source, row.target, fs.constants.COPYFILE_EXCL);
  checkCopy(row);
  return created;
}

function checkIndex(index, row, target) {
  const thread = index.find(row.id);
  if (!thread || thread.archived || thread.originator !== "dashbear" ||
      !same(thread.rollout_path, target ? row.target : row.source) ||
      !same(thread.cwd, target ? row.cwd : row.sourceCwd)) throw Error("线程索引不符");
  const history = index.history(row.id);
  if (JSON.stringify(history.turns) !== JSON.stringify(row.turns) || history.itemHash !== row.itemHash)
    throw Error("轮次、消息或工具记录不符");
}

// 归档可能连带处理子孙。逐条检查所有后代，按叶子优先归档，拒绝触及未验证的活动线程。
function childrenFirst(db, rows) {
  const links = new Map(), plan = [], visiting = new Set(), done = new Set();
  const attached = db.prepare("PRAGMA table_info(threads)").all().some(x => x.name === "attached_thread_parent_id");
  const sql = "SELECT parent_thread_id AS parent, child_thread_id AS child FROM thread_spawn_edges" +
    (attached ? " UNION SELECT attached_thread_parent_id, id FROM threads WHERE attached_thread_parent_id IS NOT NULL" : "");
  for (const { parent, child } of db.prepare(sql).iterate()) {
    if (!links.has(parent)) links.set(parent, []);
    links.get(parent).push(child);
  }
  const find = db.prepare("SELECT originator,archived FROM threads WHERE id=?");
  const verified = new Map(rows.map(row => [row.id, row]));
  function visit(id) {
    if (done.has(id)) return;
    if (visiting.has(id)) throw Error("子线程关系成环");
    visiting.add(id);
    const child = find.get(id);
    if (child?.originator !== "dashbear" || (!child.archived && !verified.has(id)))
      throw Error("存在其他来源或未经验证的子线程");
    for (const next of links.get(id) || []) visit(next);
    visiting.delete(id);
    done.add(id);
    if (verified.has(id)) plan.push(verified.get(id));
  }
  for (const row of rows) visit(row.id);
  return plan;
}

async function migrateThreads({
  sourceHome, targetHome, exe, sourceExe = exe, workbench, oldWorkbench = workbench,
  archive = false, log = console.log, batchSize = 24, server = withServer,
}) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw Error("批大小无效");
  sourceHome = fs.realpathSync.native(sourceHome);
  targetHome = fs.realpathSync.native(targetHome);
  const inside = (a, b) => {
    const rel = path.relative(a, b);
    return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
  };
  if (inside(sourceHome, targetHome) || inside(targetHome, sourceHome)) throw Error("源、目标不能重叠");
  const options = { sourceHome, targetHome, workbench, oldWorkbench };
  const report = {
    total: 0, copied: 0, verified: 0, archived: 0, failed: [], verifiedIds: [], archivedIds: [],
    turns: 0, items: 0, tools: 0, calls: 0, unbound: 0, existing: 0, historyOnly: 0,
  };
  const fail = (id, stage, e) => {
    report.failed.push({ id, stage, error: e.message });
    log("Codex " + stage + " " + id + " " + e.message);
  };
  const sessions = bindings(workbench);
  const rows = [];
  inventory(sourceHome, index => {
    const threads = index.db.prepare(active + " WHERE originator COLLATE BINARY='dashbear' AND archived=0").all();
    report.total = threads.length;
    for (const thread of threads) {
      try {
        const session = sessions.get(thread.id);
        if (!session) report.unbound++;
        sessions.delete(thread.id);
        const row = snapshot(index, thread, session, options);
        if (row.archivedProvider) report.historyOnly++;
        if (copy(row, targetHome)) report.copied++;
        rows.push(row);
      } catch (e) { fail(thread.id, "copy", e); }
    }
  });
  log("Codex 新复制 " + report.copied + "，待核对 " + rows.length + "/" + report.total);
  const existing = [];
  if (fs.existsSync(path.join(targetHome, stateFile)) && fs.existsSync(path.join(targetHome, historyFile))) {
    inventory(targetHome, index => {
      for (const [id, session] of sessions) {
        // 归档中断后重试，已迁入的绑定仍须能从目标独立读取。
        try {
          const thread = index.find(id);
          if (!thread || thread.archived || thread.originator !== "dashbear") throw Error("未找到绑定的活动线程");
          const row = snapshot(index, thread, session, { ...options, sourceHome: targetHome, oldWorkbench: workbench });
          existing.push(row);
        } catch (e) { fail(id, "binding", e); }
      }
      for (const row of rows) {
        const entry = index.find(row.id);
        if (entry && (entry.archived || entry.originator !== "dashbear" || !same(entry.rollout_path, row.target))) {
          row.conflict = true;
          fail(row.id, "binding", Error("目标标识冲突"));
          continue;
        }
        try {
          checkIndex(index, row, true);
          row.restored = true;
        } catch {
          // 复制后尚未恢复或进程中断，交给 Codex 重建投影。
          row.restored = false;
        }
      }
    });
  } else {
    for (const id of sessions.keys()) fail(id, "binding", Error("源和目标均无可验证的活动线程"));
  }
  const pending = rows.filter(row => !row.restored && !row.conflict);
  for (let start = 0; start < pending.length; start += batchSize) {
    const batch = pending.slice(start, start + batchSize);
    await server(exe, targetHome, async call => {
      if (!start) await call("thread/list", { limit: 100, modelProviders: [], useStateDbOnly: pending.length < rows.length });
      for (const row of batch) {
        try {
          await resume(call, row);
          await verifyTurns(call, row);
          row.restored = true;
        } catch (e) { fail(row.id, "resume", e); }
      }
    });
    log("Codex 已尝试恢复 " + (start + batch.length) + "/" + pending.length);
  }
  const restored = rows.filter(row => row.restored);
  if (!restored.length && !existing.length) return report;
  // 全部写入进程退出后，重新连接一次。重试可直接复用已恢复副本，但每次都重新验证。
  await server(exe, targetHome, async call => {
    for (const row of existing) {
      try {
        await verifyTurns(call, row);
        report.existing++;
      } catch (e) { fail(row.id, "binding", e); }
    }
    for (const row of restored) {
      try {
        await verifyTurns(call, row);
        inventory(targetHome, index => checkIndex(index, row, true));
        checkCopy(row);
        report.verifiedIds.push(row.id);
        report.verified++;
        for (const key of ["turns", "items", "tools", "calls"])
          report[key] += key === "turns" ? row.turns.length : row[key];
      } catch (e) { fail(row.id, "verify", e); }
    }
  });
  if (!archive || !rows.length || report.failed.length || report.verified !== report.total) return report;
  let plan;
  try {
    plan = inventory(sourceHome, index => {
      for (const row of rows) {
        checkIndex(index, row, false);
        if (hash(fs.readFileSync(row.source)) !== row.digest) throw Error("源记录已变化 " + row.id);
      }
      return childrenFirst(index.db, rows);
    });
  } catch (e) {
    fail("*", "preflight", e);
    return report;
  }
  await server(sourceExe, sourceHome, async call => {
    for (const row of plan) {
      try {
        const archived = path.join(sourceHome, "archived_sessions", path.basename(row.source));
        const archiveDir = fs.lstatSync(path.dirname(archived), { throwIfNoEntry: false });
        if ((archiveDir && !archiveDir.isDirectory()) || fs.lstatSync(archived, { throwIfNoEntry: false }))
          throw Error("归档目录异常或路径已占用");
        inventory(sourceHome, index => {
          checkIndex(index, row, false);
          childrenFirst(index.db, [row]);
        });
        inventory(targetHome, index => checkIndex(index, row, true));
        checkCopy(row);
        if (hash(fs.readFileSync(row.source)) !== row.digest) throw Error("源记录已变化");
        await call("thread/archive", { threadId: row.id });
        const result = read(path.join(sourceHome, stateFile), db => db.prepare(active + " WHERE id=?").get(row.id));
        if (result?.archived !== 1 || !same(result.rollout_path, archived) || fs.existsSync(row.source) ||
            hash(fs.readFileSync(archived)) !== row.digest) throw Error("归档结果不符");
        report.archivedIds.push(row.id);
        report.archived++;
      } catch (e) { fail(row.id, "archive", e); break; }
    }
  });
  return report;
}

module.exports = { migrateThreads };
