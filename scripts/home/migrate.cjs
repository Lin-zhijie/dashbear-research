// 只在显式 --apply 下切换。普通启动不写旧目录，不因一次启动中断而归档会话。
const path = require("node:path");
const fs = require("node:fs");
const { isDeepStrictEqual } = require("node:util");
const {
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
} = require("./layout.cjs");

function describe(p) {
  if (stat(p.pending)) throw Error("上次切换中断，请关闭桌面与内核后先执行 --recover。");
  const done = !!stat(p.marker);
  const kernel = done ? p.newKernel : p.kernel;
  const workbench = done ? p.newWorkbench : p.workbench;
  const snapshot = manifest(kernel, workbench);
  const { steps, retained } = done ? { steps: [], retained: read(p.marker).retained } : plan(p);
  return { done, root: p.root, snapshot, steps, retained };
}

function checkLayout(p) {
  for (const dir of [p.root, path.dirname(p.targetHome), p.targetHome, path.join(p.root, "backups")])
    safeDir(dir);
  if (stat(p.targetHome) && same(fs.realpathSync(p.targetHome), fs.realpathSync(p.sourceHome)))
    throw Error("日常和内部 Codex 不能指向同一目录。");
}
function validatePending(p, steps) {
  const approved = [
    ...["research-kernel", "plugins", "migration-snapshots", "examples"].map((k) => [
      path.join(p.legacy, k),
      path.join(p.root, k),
    ]),
    [path.join(p.newKernel, path.basename(p.oldRuntime.directory)), p.newRuntime.directory],
    [p.workbench, p.newWorkbench],
    [p.desktop, path.join(p.root, "desktop")],
  ];
  let last = -1;
  for (const [from, to] of steps) {
    const i = approved.findIndex(([a, b]) => a === from && b === to);
    if (i <= last) throw Error("切换记录与当前用户路径不一致，已保留两边数据。");
    last = i;
  }
}
async function recover(p) {
  checkLayout(p);
  const { steps, snapshot, pid } = read(p.pending);
  const { processAlive } = require("../../desktop/lib/kernel-runtime.cjs");
  if (processAlive(pid)) throw Error("迁移进程仍在运行。");
  validatePending(p, steps);
  if (!stat(p.marker)) {
    // 断点可能位于改名和创建兼容入口之间。
    const effective = {
      ...p,
      kernel: stat(p.newKernel) ? p.newKernel : p.kernel,
      desktop: stat(path.join(p.root, "desktop")) ? path.join(p.root, "desktop") : p.desktop,
    };
    await requireOffline(effective);
    undo(steps);
    if (!isDeepStrictEqual(snapshot, manifest(p.kernel, p.workbench, true)))
      throw Error("恢复后数据库有变化，请核对备份。");
  }
  fs.unlinkSync(p.pending);
}
async function synchronizeCodex(p, archive, log) {
  const db = path.join(p.newWorkbench, "chat", "sessions.sqlite");
  const hasBindings =
    stat(db) &&
    query(db, (c) =>
      c
        .prepare(
          "SELECT 1 FROM sessions WHERE json_extract(data,'$.provider')='codex' AND json_extract(data,'$.nativeId') IS NOT NULL LIMIT 1",
        )
        .get(),
    );
  const sourceDb = path.join(p.sourceHome, "state_5.sqlite");
  if (
    !hasBindings &&
    !(
      stat(sourceDb) &&
      query(sourceDb, (c) =>
        c.prepare("SELECT 1 FROM threads WHERE originator='dashbear' AND archived=0 LIMIT 1").get(),
      )
    )
  )
    return { total: 0, verified: 0, archived: 0, failed: [] };
  const { invocation } = require("../../desktop/lib/chat/transport.cjs");
  const { prepareCodexHome, verifyCodexLogin } = require("../../desktop/lib/chat/codex-home.cjs");
  const { migrateThreads } = require("./codex-threads.cjs");
  const { file: exe } = await invocation("codex", p.newWorkbench);
  if (!exe) throw Error("未找到可验证会话历史的原生 Codex CLI。");
  const homes = { sourceHome: p.sourceHome, targetHome: p.targetHome };
  if (!archive) {
    await prepareCodexHome(homes);
    if (hasBindings) {
      const auth = await verifyCodexLogin({ ...homes, file: exe });
      if (!auth?.ok) throw Error("无法验证新目录的账号。");
      log("已验证内部 Codex 与原账号一致。");
    }
  }
  const result = await migrateThreads({
    ...homes,
    exe,
    workbench: p.newWorkbench,
    oldWorkbench: p.workbench,
    archive,
    log,
  });
  if (hasBindings && !archive && !result.total && !result.existing)
    throw Error("未找到可接续的 Codex 线程，保留原目录。");
  if (result.failed.length || result.total !== result.verified || (archive && result.total !== result.archived)) {
    for (const failure of result.failed.slice(0, 6)) log(JSON.stringify(failure));
    throw Error(
      "Codex 核验未全部通过，已验证 " + result.verified + "/" + result.total + "，归档 " + result.archived + "。",
    );
  }
  return result;
}
function counts({ total, verified, archived, turns, items, tools, unbound, existing, historyOnly }) {
  return { total, verified, archived, turns, items, tools, unbound, existing, historyOnly };
}
async function migrate(p, { sync = synchronizeCodex, log = console.log } = {}) {
  checkLayout(p);
  const info = describe(p);
  await requireOffline(p);
  if (info.done) {
    const marker = read(p.marker);
    if (marker.archiveComplete) return marker;
    return finish(p, marker, sync, log);
  }
  fs.mkdirSync(p.root, { recursive: true, mode: 0o700 });
  const record = { pid: process.pid, steps: [], snapshot: info.snapshot };
  fs.writeFileSync(p.pending, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  const dest = path.join(p.root, "backups", "home-" + Date.now());
  let marker;
  try {
    await backupState(p, dest);
    if (!isDeepStrictEqual(info.snapshot, manifest(p.kernel, p.workbench, true)))
      throw Error("备份期间数据发生变化。");
    log("备份和源库完整性检查通过。");
    for (const [from, to] of info.steps) {
      if (stat(to) || !stat(from)?.isDirectory()) throw Error("路径已变化，拒绝覆盖 " + to);
      record.steps.push([from, to]);
      write(p.pending, record);
      fs.renameSync(from, to);
      link(from, to);
      ensureAlias(from, to);
    }
    for (const [from, to] of record.steps) ensureAlias(from, to);
    if (!isDeepStrictEqual(info.snapshot, manifest(p.newKernel, p.newWorkbench, true)))
      throw Error("迁移后会话或课题清单不匹配。");
    log("内核、桌面端和工作台目录校验通过。");
    const validated = await sync(p, false, log);
    if (validated.failed.length || validated.verified !== validated.total) throw Error("原生会话验证不完整。");
    if (!isDeepStrictEqual(info.snapshot, manifest(p.newKernel, p.newWorkbench)))
      throw Error("迁移时有程序写入，请先关闭工作台。");
    retainSessionPaths(p);
    marker = {
      version: 1,
      activatedAt: new Date().toISOString(),
      backup: dest,
      retained: info.retained,
      snapshot: info.snapshot,
      codex: counts(validated),
      archiveComplete: false,
    };
    write(p.marker, marker);
  } catch (e) {
    if (!stat(p.marker)) {
      undo(record.steps);
      fs.unlinkSync(p.pending);
      log("切换未完成，已恢复原目录，未归档 Codex 线程。");
    }
    throw e;
  }
  fs.unlinkSync(p.pending);
  log("新目录已启用，开始归档已验证的原线程。");
  return finish(p, marker, sync, log);
}
async function finish(p, marker, sync, log) {
  // 此后只允许继续核验与归档。不可把已在新目录续聊的会话倒回旧库。
  const result = await sync(p, true, log);
  if (result.failed.length || result.verified !== result.total || result.archived !== result.total)
    throw Error("归档未完成，保留新目录和未通过的原件。");
  marker.archiveComplete = true;
  marker.archiveFinishedAt = new Date().toISOString();
  marker.lastArchive = counts(result);
  write(p.marker, marker);
  return marker;
}

if (require.main === module) {
  (async () => {
    const p = locations();
    const mode = process.argv[2] || "--check";
    if (process.argv.length > 3 || !["--apply", "--check", "--recover"].includes(mode))
      throw Error("用法 node scripts/home/migrate.cjs [--check|--apply|--recover]");
    const result = mode === "--apply" ? await migrate(p) : mode === "--recover" ? await recover(p) : describe(p);
    console.log(JSON.stringify(result ?? { recovered: true }, null, 2));
  })().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { describe, migrate, recover };
