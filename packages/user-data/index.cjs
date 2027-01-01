// Common to the host, standalone plugins, CLI bundles and embedded tools.
// Resolving a path must not initialize a profile or copy credentials.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function userHome(env = process.env) {
  return (process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();
}

function defaultHomeDir(env = process.env) {
  return path.resolve(userHome(env), ".dashbear");
}

// Legacy kernel and Electron layouts are handled separately by the host.
// Plugin preferences have always lived under the user's .dashbear.
function homeDir(env = process.env) {
  if (env.DASHBEAR_DEV_PROFILE) return path.resolve(env.DASHBEAR_DEV_PROFILE, "DashBear");
  return env.DASHBEAR_HOME ? path.resolve(env.DASHBEAR_HOME) : defaultHomeDir(env);
}

function canImportLegacy(env = process.env) {
  return !env.DASHBEAR_DEV_PROFILE && !env.DASHBEAR_SMOKE_WORKSPACE && !env.DASHBEAR_USER_DATA_DIR &&
    !path.relative(defaultHomeDir(env), homeDir(env));
}

function checkId(id) {
  if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(id)) throw Error("无效的插件目录标识");
}

function pluginDataDir(id, env = process.env) {
  checkId(id);
  return path.join(homeDir(env), "plugin-data", id);
}

function guidancePath(id, { flat = false } = {}, env = process.env) {
  checkId(id);
  const override = env["DASHBEAR_" + id.toUpperCase().replaceAll("-", "_") + "_GUIDANCE_OVERRIDES_PATH"]?.trim();
  if (override) return path.resolve(override);
  return flat ? path.join(homeDir(env), id + "-guidance-overrides.json")
    : path.join(homeDir(env), "guidance-overrides", id + ".json");
}

function tempDir(env = process.env) {
  const dir = path.join(homeDir(env), "tmp");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("DashBear 临时目录不能是链接");
  return dir;
}

module.exports = { userHome, defaultHomeDir, homeDir, canImportLegacy, pluginDataDir, guidancePath, tempDir };
