// No writes here. Desktop, kernel, installers and the bundled CLI must agree before
// any process opens a database, creates a profile or takes a supervisor lock.
const { lstatSync, realpathSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const stat = file => lstatSync(file, { throwIfNoEntry: false });

function userHome(env) {
  return (process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();
}

function defaultHomeDir(env = process.env) {
  return path.resolve(userHome(env), ".dashbear");
}

function targetHomeDir(env) {
  return env.DASHBEAR_HOME ? path.resolve(env.DASHBEAR_HOME) : defaultHomeDir(env);
}

function legacyHomeDir(env = process.env) {
  return path.resolve(env.LOCALAPPDATA || path.join(userHome(env), ".local", "share"), "DashBear");
}

function legacyDesktopDir(env = process.env) {
  const home = userHome(env);
  const appData = process.platform === "win32" ? env.APPDATA || path.join(home, "AppData", "Roaming")
    : process.platform === "darwin" ? path.join(home, "Library", "Application Support")
      : env.XDG_CONFIG_HOME || path.join(home, ".config");
  return path.resolve(appData, "DashBear Kernel Manager");
}

function useLegacyHome(env = process.env) {
  if (env.DASHBEAR_DEV_PROFILE || env.DASHBEAR_HOME) return false;
  if (stat(path.join(defaultHomeDir(env), ".home-v1.json"))?.isFile()) return false;
  // Electron can create an empty profile before main runs. Only count actual data.
  const hasData = (dir, names) => !!stat(dir) && names.some(name => stat(path.join(dir, name)));
  return hasData(legacyHomeDir(env), ["research-kernel", "plugins", "examples"]) ||
    hasData(legacyDesktopDir(env), ["workbench", "browser", "Partitions", "Local Storage", "Preferences", "IndexedDB", "pending-install.json"]);
}

function homeDir(env = process.env) {
  if (env.DASHBEAR_DEV_PROFILE) return path.join(env.DASHBEAR_DEV_PROFILE, "DashBear");
  return useLegacyHome(env) ? legacyHomeDir(env) : targetHomeDir(env);
}

function kernelDir(env = process.env) {
  return path.join(homeDir(env), "research-kernel");
}

function configPath(env = process.env) {
  return path.resolve(env.DASHBEAR_KERNEL_CONFIG || path.join(kernelDir(env), "config.json"));
}

function desktopDir(env = process.env) {
  if (env.DASHBEAR_DEV_PROFILE) return path.join(env.DASHBEAR_DEV_PROFILE, "desktop");
  if (env.DASHBEAR_USER_DATA_DIR) return path.resolve(env.DASHBEAR_USER_DATA_DIR);
  if (useLegacyHome(env)) return legacyDesktopDir(env);
  return path.join(targetHomeDir(env), "desktop");
}

function workbenchDir(userData, env = process.env) {
  // Respect the profile actually opened by Electron, even if migration finishes later.
  const root = targetHomeDir(env);
  const unified = !env.DASHBEAR_USER_DATA_DIR && !env.DASHBEAR_DEV_PROFILE &&
    path.relative(path.join(root, "desktop"), userData) === "";
  return path.join(unified ? root : userData, "workbench");
}

// Only accept the aliases made by the migration. An arbitrary mount pointing at
// the same files must never acquire managed-plugin or supervisor ownership.
function migratedAlias(file, env = process.env) {
  if (env.DASHBEAR_DEV_PROFILE) return file;
  const legacy = legacyHomeDir(env);
  const parts = path.relative(legacy, file).split(path.sep);
  if (!(parts.length === 3 && parts[0] === "plugins") &&
      !(parts.length === 2 && parts[0] === "research-kernel" && parts[1] === "config.json")) return file;
  const root = targetHomeDir(env), target = path.join(root, ...parts);
  try {
    if (stat(path.join(root, ".home-v1.json"))?.isFile() &&
        stat(path.join(legacy, parts[0]))?.isSymbolicLink() &&
        !path.relative(path.join(root, parts[0]), realpathSync.native(path.join(legacy, parts[0]))) &&
        !path.relative(target, realpathSync.native(file))) return target;
  } catch {
    // Missing or inaccessible aliases retain their configured identity.
  }
  return file;
}

// Check only at process entry. Migration and diagnostics still need to resolve both layouts.
function assertHomeReady(env = process.env, { desktop = false, config = env.DASHBEAR_KERNEL_CONFIG } = {}) {
  if (env.DASHBEAR_DEV_PROFILE) return;
  const root = targetHomeDir(env);
  if (!stat(path.join(root, ".home-pending.json")) || stat(path.join(root, ".home-v1.json"))?.isFile()) return;
  // A login task may pass an absolute path to either side of the move.
  const managed = !config || [legacyHomeDir(env), root].some(dir =>
    path.relative(path.join(dir, "research-kernel", "config.json"), config) === "");
  if (managed || (desktop && !env.DASHBEAR_USER_DATA_DIR)) {
    throw Error("DashBear 数据目录正在迁移。若迁移已中断，请先恢复，再启动工作台或内核。");
  }
}

module.exports = {
  defaultHomeDir, legacyHomeDir, legacyDesktopDir, useLegacyHome, homeDir,
  kernelDir, configPath, desktopDir, workbenchDir, migratedAlias, assertHomeReady,
};
