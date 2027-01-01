// Windows-only historical directories outside the kernel/manager migration.
// Move one intact tree at a time. Old binaries continue to see the same files.
const fs = require("node:fs");
const path = require("node:path");
const { canImportLegacy, homeDir } = require("../../packages/user-data/index.cjs");
const { assertHomeReady, useLegacyHome } = require("../../shared/dashbear-home.cjs");

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const updater = "dashbear-research-kernel-updater";
const electron = "dashbear-research-kernel";

function retainAlias(from, to, apply) {
  const old = stat(from);
  if (!old) return "absent";
  const dest = stat(to);
  if (old.isSymbolicLink()) {
    if (dest?.isDirectory() && !path.relative(fs.realpathSync(from), fs.realpathSync(to))) return "linked";
    throw Error("旧入口已指向其他位置，保留原状：" + from);
  }
  if (!old.isDirectory() || dest || path.parse(from).root.toLowerCase() !== path.parse(to).root.toLowerCase())
    throw Error("目录冲突或跨卷，未移动：" + from);
  if (!apply) return "ready";
  fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
  if (!stat(path.dirname(to)).isDirectory()) throw Error("目标父目录不能是链接");
  fs.renameSync(from, to);
  try {
    fs.symlinkSync(to, from, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (!stat(from)) fs.renameSync(to, from);
    throw error;
  }
  return "linked";
}

function updaterCache(env, apply) {
  if (!canImportLegacy(env) || !env.LOCALAPPDATA) return "isolated";
  const from = path.resolve(env.LOCALAPPDATA, updater);
  const to = path.join(homeDir(env), "cache", updater);
  if (stat(from)?.isDirectory() && !stat(path.join(from, "installer.exe"))?.isFile()) return "unrecognized";
  return retainAlias(from, to, apply);
}

function migrateProfiles(env, apply = false) {
  if (!canImportLegacy(env) || !env.APPDATA || !env.LOCALAPPDATA || useLegacyHome(env))
    throw Error("请在已统一的日常用户环境迁移附属目录。");
  assertHomeReady(env);
  const root = homeDir(env);
  const old = path.resolve(env.APPDATA, electron);
  const primary = path.join(root, "desktop");
  const backup = path.join(root, "backups", electron);
  // A second Chromium profile must never overwrite the active cookie DB or Local State.
  const primaryAlias = stat(old)?.isSymbolicLink() && stat(primary)?.isDirectory() &&
    !path.relative(fs.realpathSync(old), fs.realpathSync(primary));
  const target = !stat(primary) || primaryAlias ? primary : backup;
  if (stat(old)?.isDirectory()) {
    if (!stat(path.join(old, "Preferences"))?.isFile()) throw Error("旧版桌面目录无法识别，保留原状。");
    if (["SingletonLock", "lockfile"].some(k => stat(path.join(old, k)))) throw Error("请先退出旧版桌面程序。");
  }
  if (apply) {
    retainAlias(old, target, false);
    updaterCache(env, false);
  }
  return { desktop: retainAlias(old, target, apply), target, updater: updaterCache(env, apply) };
}

if (require.main === module) {
  if (process.platform !== "win32" || !["--check", "--apply"].includes(process.argv[2]))
    throw Error("Windows: node scripts/home/compat.cjs --check | --apply");
  console.log(migrateProfiles(process.env, process.argv[2] === "--apply"));
}
module.exports = { migrateProfiles, updaterCache };
