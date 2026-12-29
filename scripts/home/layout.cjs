// 同卷改名保留原文件和权限。旧入口是联接，不是第二份会继续分叉的工作台。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync, backup } = require("node:sqlite");
const { createHash } = require("node:crypto");
const { runtimePaths, processAlive, portIsOpen } = require("../../desktop/lib/kernel-runtime.cjs");
const { defaultHomeDir, legacyHomeDir, legacyDesktopDir } = require("../../shared/dashbear-home.cjs");

const stat = (p) => fs.lstatSync(p, { throwIfNoEntry: false });
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
function write(file, data) {
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
  fs.renameSync(tmp, file);
}
function same(a, b) {
  return !path.relative(path.resolve(a), path.resolve(b));
}
function below(parent, p) {
  const rel = path.relative(parent, p);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}
function locations(env = process.env) {
  if (
    env.DASHBEAR_DEV_PROFILE ||
    env.DASHBEAR_SMOKE_WORKSPACE ||
    env.DASHBEAR_USER_DATA_DIR ||
    env.DASHBEAR_KERNEL_CONFIG
  )
    throw Error("请在未指定开发、测试、桌面或内核路径的日常环境中迁移。");
  const root = path.resolve(env.DASHBEAR_HOME || defaultHomeDir(env));
  const legacy = legacyHomeDir(env),
    desktop = legacyDesktopDir(env);
  const kernel = path.join(legacy, "research-kernel"),
    workbench = path.join(desktop, "workbench");
  const sourceHome = path.resolve(
    env.CODEX_HOME || path.join(env.USERPROFILE || env.HOME || os.homedir(), ".codex"),
  );
  const targetHome = path.join(root, "agents", "codex-home");
  for (const p of [legacy, desktop, sourceHome]) {
    if (below(p, root) || below(root, p)) throw Error("新旧数据目录不能相互包含。");
  }
  const newKernel = path.join(root, "research-kernel");
  const newWorkbench = path.join(root, "workbench");
  const oldRuntime = runtimePaths(path.join(kernel, "config.json"));
  const newRuntime = runtimePaths(path.join(newKernel, "config.json"));
  return {
    root,
    legacy,
    desktop,
    kernel,
    workbench,
    newKernel,
    newWorkbench,
    oldRuntime,
    newRuntime,
    sourceHome,
    targetHome,
    marker: path.join(root, ".home-v1.json"),
    pending: path.join(root, ".home-pending.json"),
  };
}

function query(dbFile, fn) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
function manifest(kernel, workbench, verify = false) {
  const kernelDb = path.join(kernel, "kernel.sqlite3"),
    chatDb = path.join(workbench, "chat", "sessions.sqlite");
  function inspect(file, tables, select) {
    return query(file, (db) => {
      if (verify && db.prepare("PRAGMA quick_check").get().quick_check !== "ok")
        throw Error("数据库完整性检查失败 " + file);
      const rows = db.prepare(select).iterate();
      const digest = createHash("sha256");
      for (const row of rows) digest.update(JSON.stringify(row)).update("\n");
      return {
        ...Object.fromEntries(tables.map((t) => [t, db.prepare("SELECT count(*) AS n FROM " + t).get().n])),
        identities: digest.digest("hex"),
      };
    });
  }
  const kernelState = inspect(
    kernelDb,
    ["topics", "runs"],
    "SELECT id,workspace_root,workspace_key FROM topics ORDER BY id",
  );
  const chatState = stat(chatDb)
    ? inspect(
        chatDb,
        ["sessions", "messages", "files"],
        "SELECT id,topic,json_extract(data,'$.nativeId') AS nativeId FROM sessions ORDER BY id",
      )
    : null;
  return { kernel: kernelState, chat: chatState };
}
function plan(p) {
  if (stat(path.join(p.desktop, "pending-install.json")))
    throw Error("上次升级尚未完成，请先重启工作台完成升级。");
  const local = ["research-kernel", "plugins", "migration-snapshots", "examples"];
  const roots = query(path.join(p.kernel, "kernel.sqlite3"), (db) =>
    db.prepare("SELECT workspace_root FROM topics").all(),
  );
  const steps = [];
  const retained = [];
  function include(from, to) {
    const s = stat(from);
    if (!s) return;
    if (!s.isDirectory() || s.isSymbolicLink() || stat(to))
      throw Error("目录冲突或来源不是普通目录 " + from + " -> " + to);
    if (path.parse(from).root.toLowerCase() !== path.parse(to).root.toLowerCase())
      throw Error("旧数据与新目录需要位于同一卷。");
    if (roots.some((row) => below(from, row.workspace_root))) {
      if (path.basename(from) === "examples") {
        retained.push(from);
        return;
      }
      throw Error("目录内含已登记课题，不能直接改名 " + from);
    }
    steps.push([from, to]);
  }
  for (const k of local) include(path.join(p.legacy, k), path.join(p.root, k));
  if (stat(p.oldRuntime.directory) && !same(p.oldRuntime.directory, p.newRuntime.directory)) {
    const oldLocation = path.join(p.newKernel, path.basename(p.oldRuntime.directory));
    if (
      stat(path.join(p.kernel, path.basename(p.newRuntime.directory))) ||
      !stat(p.oldRuntime.directory).isDirectory()
    )
      throw Error("内核监督目录冲突");
    steps.push([oldLocation, p.newRuntime.directory]);
  }
  include(p.workbench, p.newWorkbench);
  include(p.desktop, path.join(p.root, "desktop"));
  return { steps, retained };
}
function safeDir(p) {
  const info = stat(p);
  if (info && !info.isDirectory()) throw Error("拒绝覆盖现有文件或目录链接 " + p);
}
async function requireOffline(p) {
  const cfg = read(path.join(p.kernel, "config.json"));
  if (cfg.databasePath && !same(path.resolve(p.kernel, cfg.databasePath), path.join(p.kernel, "kernel.sqlite3")))
    throw Error("当前配置使用自定义数据库，请保留原配置并单独核对。");
  for (const r of [p.oldRuntime, p.newRuntime]) {
    for (const file of [r.state, r.lock]) {
      if (!stat(file)) continue;
      const obj = read(file);
      if ([obj.pid, obj.kernelPid, obj.supervisorPid].some((pid) => processAlive(pid)))
        throw Error("内核或监督者仍在运行，请先停止内核。");
    }
  }
  if (cfg.port && (await portIsOpen(cfg.host || "127.0.0.1", cfg.port)))
    throw Error("内核端口仍在使用，请稍后重试。");
  if (process.platform === "win32") {
    const { execFileSync } = require("node:child_process");
    // Electron 的窗口关闭到托盘时，lockfile 仍被实际进程持有。
    const check = [
      "$ErrorActionPreference='Stop'",
      "foreach ($p in ($env:DB_CHECK_LOCKS | ConvertFrom-Json)) { if ([IO.File]::Exists($p)) {",
      "$f=[IO.File]::Open($p,'Open','ReadWrite','None')",
      "$f.Dispose() }}",
    ].join("\n");
    const files = ["lockfile", "workbench/chat/sessions.sqlite", "workbench/chat/sessions.sqlite-wal"]
      .map((name) => path.join(p.desktop, name))
      .concat(path.join(p.kernel, "kernel.sqlite3"));
    try {
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", check], {
        windowsHide: true,
        env: { ...process.env, DB_CHECK_LOCKS: JSON.stringify(files) },
        stdio: "pipe",
        timeout: 15000,
      });
    } catch {
      throw Error("桌面端或数据库仍被占用，请从托盘退出 DashBear 并关闭占用程序。");
    }
  }
}
function link(from, to) {
  fs.symlinkSync(to, from, process.platform === "win32" ? "junction" : "dir");
}
function ensureAlias(from, to) {
  if (!stat(from)?.isSymbolicLink() || !same(fs.realpathSync(from), fs.realpathSync(to)))
    throw Error("旧目录未指向迁移后的数据 " + from);
}
function undo(steps) {
  for (const [from, to] of [...steps].reverse()) {
    if (!stat(to)) {
      if (!stat(from)?.isDirectory()) throw Error("原目录状态不明，未覆盖 " + from);
      continue;
    }
    if (!stat(to).isDirectory()) throw Error("迁移目标被替换 " + to);
    if (stat(from)) {
      ensureAlias(from, to);
      fs.unlinkSync(from); // 只解除已核对的目录联接
    }
    fs.renameSync(to, from);
  }
}

async function backupState(p, dest) {
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const [source, file] of [
    [path.join(p.kernel, "kernel.sqlite3"), "kernel.sqlite3"],
    [path.join(p.workbench, "chat", "sessions.sqlite"), "sessions.sqlite"],
  ]) {
    if (!stat(source)) continue;
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(db, path.join(dest, file));
    } finally {
      db.close();
    }
  }
  fs.copyFileSync(path.join(p.kernel, "config.json"), path.join(dest, "config.json"), fs.constants.COPYFILE_EXCL);
  fs.chmodSync(path.join(dest, "config.json"), 0o600);
}
function retainSessionPaths(p) {
  const file = path.join(p.newWorkbench, "chat", "sessions.sqlite");
  if (!stat(file)) return;
  const rows = query(file, (db) =>
    db
      .prepare(
        "SELECT id,json_extract(data,'$.nativeId') AS native FROM sessions " +
          "WHERE json_extract(data,'$.role')='subchat' AND json_extract(data,'$.provider')<>'codex' AND json_extract(data,'$.nativeId') IS NOT NULL",
      )
      .all(),
  );
  if (!rows.length) return;
  const target = path.join(p.newWorkbench, "legacy-cwd.json");
  if (stat(target)) {
    if (!same(read(target).from, p.workbench)) throw Error("已有其他版本的旧会话映射");
    return;
  }
  write(target, { from: p.workbench, sessions: Object.fromEntries(rows.map((r) => [r.id, r.native])) });
}

module.exports = {
  locations,
  manifest,
  plan,
  read,
  write,
  stat,
  link,
  ensureAlias,
  undo,
  same,
  safeDir,
  requireOffline,
  backupState,
  retainSessionPaths,
  query,
};
