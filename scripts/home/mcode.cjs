// node scripts/home/mcode.cjs --check | --rehearse | --apply
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { isDeepStrictEqual } = require("node:util");
const { mcodePaths, checkProfile } = require("../../desktop/lib/chat/mcode-home.cjs");
const { database, inventory, importDatabase, histories, check, all, scalar } = require("./mcode-data.cjs");

function archive(db, plan) {
  check(!plan.busy, "仍有 MiniMax Code 派工或锁，请等待任务结束。");
  const archived = db.prepare("UPDATE local_runtime_sessions SET archived=1 WHERE session_id IN selected AND archived=0").run().changes;
  check(archived === plan.rows.filter(s => !s.archived).length, "归档会话数不符。");
  const hide = db.prepare("UPDATE local_runtime_projects SET hidden=1 WHERE project_id=? AND hidden=0 AND pinned=0 AND session_count=0");
  for (const project of plan.hide) check(hide.run(project).changes === 1, "项目仍有会话，已取消切换。");
  return archived;
}

function migrate(paths = mcodePaths(), mode = "--check") {
  const { source, target, workbench } = paths;
  checkProfile(paths);
  check(["--check", "--rehearse", "--apply"].includes(mode), "请指定 --check、--rehearse 或 --apply。");
  const apply = mode === "--apply";
  const lock = target + ".importing";
  const receipt = ".dashbear-mcode.json";
  const origin = database(source);
  check(fs.statSync(origin).isFile(), "未找到 MiniMax Code 原生数据库。");
  const db = new DatabaseSync(origin, { readOnly: !apply });
  let locked = false, installed = false, stage;
  try {
    db.exec("PRAGMA busy_timeout=3000");
    const version = () => scalar(db, "PRAGMA data_version");
    const initial = version();
    const previous = fs.existsSync(path.join(target, receipt));
    const plan = inventory(db, workbench, previous);
    const result = {
      bound: plan.bound.filter(s => s.native).length, sessions: plan.rows.length, projects: plan.hide.length,
      busy: plan.busy, archived: plan.rows.filter(s => s.archived).length,
    };
    if (previous) {
      const migrated = new DatabaseSync(database(target), { readOnly: true });
      try {
        const ids = new Set(all(migrated, "SELECT session_id FROM local_runtime_sessions").map(s => s.session_id));
        check(plan.rows.every(s => s.archived && ids.has(s.session_id)) &&
          plan.bound.every(s => !s.native || ids.has(s.native)), "发现尚未归档或尚未迁移的会话，请核查切换记录。");
        return { ...result, complete: true };
      } finally { migrated.close(); }
    }
    if (mode === "--check") return result;
    if (apply) {
      check(!plan.busy, "仍有 MiniMax Code 派工或锁，请等待任务结束。");
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.writeFileSync(lock, "MiniMax Code migration\n", { flag: "wx", mode: 0o600 });
      locked = true;
      check(!fs.existsSync(target) || !fs.readdirSync(target).length, "独立目录已有数据，禁止覆盖。");
    }
    const parent = path.resolve(target, "../../backups");
    check(!fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink(), "备份目录不能指向其他位置。");
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    const backup = fs.mkdtempSync(path.join(parent, apply ? "mcode-" : "rehearsal-mcode-"));
    stage = path.join(backup, "profile");
    const messages = importDatabase(origin, database(stage), plan.rows);
    const hashes = histories(source, apply ? target : stage, stage, plan.rows);
    const report = { ...result, messages, files: Object.keys(hashes).length, backup };
    if (!apply) return { ...report, stage };
    // Preserve a private snapshot of just the imported rows and original project flags.
    fs.copyFileSync(database(stage), path.join(backup, "runtime-state.sqlite"), fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(path.join(backup, "before.json"), JSON.stringify({ plan, hashes }, null, 2), { mode: 0o600 });
    fs.writeFileSync(path.join(stage, receipt), JSON.stringify({ ...report, date: new Date().toISOString() }), { mode: 0o600 });
    check(isDeepStrictEqual(histories(source, target, null, plan.rows), hashes), "复制期间历史文件发生了变化。");
    db.exec("BEGIN IMMEDIATE");
    try {
      check(initial === version() && isDeepStrictEqual(plan, inventory(db, workbench)), "复制期间原生数据库或绑定发生了变化，请重试。");
      const archived = archive(db, plan);
      if (fs.existsSync(target)) fs.rmdirSync(target); // empty directories only
      fs.renameSync(stage, target);
      installed = true;
      db.exec("COMMIT");
      return { ...report, archived, complete: true };
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      if (installed) fs.renameSync(target, stage);
      throw error;
    }
  } finally {
    db.close();
    if (locked) fs.unlinkSync(lock);
  }
}

if (require.main === module) {
  Promise.resolve().then(() => {
    const [, , mode] = process.argv;
    console.log(JSON.stringify(migrate(mcodePaths(), mode), null, 2));
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { migrate, archive };
