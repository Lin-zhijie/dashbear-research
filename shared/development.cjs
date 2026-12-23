const fs = require("node:fs");
const path = require("node:path");

function profilePaths(root) {
  const home = path.join(root, "home");
  const temp = path.join(root, "tmp");
  return {
    HOME: home, USERPROFILE: home, LOCALAPPDATA: root, APPDATA: path.join(home, "roaming"),
    XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_CACHE_HOME: path.join(home, ".cache"), XDG_STATE_HOME: path.join(home, ".local/state"),
    TEMP: temp, TMP: temp, TMPDIR: temp,
    DASHBEAR_DEV_PROFILE: root, DASHBEAR_USER_DATA_DIR: path.join(root, "desktop"),
    DASHBEAR_KERNEL_CONFIG: path.join(root, "DashBear/research-kernel/config.json"),
  };
}

function validateDevelopmentEnvironment(env) {
  const root = env.DASHBEAR_DEV_PROFILE;
  if (!path.isAbsolute(root) || path.basename(path.dirname(root)) !== "DashBear-Dev" ||
      !/^[a-f0-9]{12}$/.test(path.basename(root))) throw Error("请通过 npm run desktop:dev 启动开发版。");
  for (const [key, value] of Object.entries(profilePaths(root))) {
    if (env[key] !== value) throw Error("开发环境路径不一致，请检查 " + key);
  }
}

function inDevelopmentFolder(parent, target) {
  const base = fs.realpathSync(parent);
  const real = fs.realpathSync(target);
  const relative = path.relative(base, real);
  return relative !== "" && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

function validateDevelopmentConfig(root, config, raw, env = process.env) {
  validateDevelopmentEnvironment(env);
  if (root !== env.DASHBEAR_DEV_PROFILE || config !== env.DASHBEAR_KERNEL_CONFIG ||
      !inDevelopmentFolder(root, config) || raw?.host !== "127.0.0.1" || !Number.isInteger(raw.port) ||
      raw.port < 1 || raw.port > 65535 || raw.port === 37621 || raw.runtime?.mode !== "background" ||
      raw.databasePath || raw.traceLogPath || !raw.callers?.some(c => c.kind === "external-agent" && c.token)) {
    throw Error("开发配置不属于当前开发目录，或使用了日常端口、外部数据库、日志或系统任务。请检查 " + config);
  }
}

module.exports = { profilePaths, validateDevelopmentEnvironment, validateDevelopmentConfig, inDevelopmentFolder };
