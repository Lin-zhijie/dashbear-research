// 工作台只拥有这份配置镜像和自己的线程。原登录目录仍由日常 Codex 管理。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { parse, stringify } = require("smol-toml");
const { homeDir, useLegacyHome, legacyDesktopDir, workbenchDir, desktopDir } = require("../../../shared/dashbear-home.cjs");

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const invalid = () => Error("Codex 独立目录与日常数据有重叠或包含链接。请检查目录设置。");

function inside(base, dir) {
  const rel = path.relative(base, dir);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

function mirror(file, data) {
  const old = stat(file);
  if (old && (!old.isFile() || old.nlink !== 1)) throw invalid();
  if (data === undefined) {
    if (old) fs.unlinkSync(file);
    return;
  }
  if (old && fs.readFileSync(file, "utf8") === data) return;
  const tmp = file + "." + randomUUID() + ".tmp";
  fs.writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
  try {
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function prepareCodexHome({ sourceHome, targetHome }) {
  if (!path.isAbsolute(sourceHome) || !path.isAbsolute(targetHome) ||
      inside(sourceHome, targetHome) || inside(targetHome, sourceHome)) throw invalid();
  for (const dir of [path.dirname(targetHome), targetHome])
    if (stat(dir)?.isSymbolicLink()) throw invalid();
  fs.mkdirSync(targetHome, { recursive: true, mode: 0o700 });
  const target = fs.realpathSync.native(targetHome);
  if (stat(sourceHome)) {
    const source = fs.realpathSync.native(sourceHome);
    if (inside(source, target) || inside(target, source)) throw invalid();
  }
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || (entry.isFile() && stat(path.join(target, entry.name))?.nlink > 1))
      throw invalid();
  }
  // 只同步显式偏好。会话、数据库、索引、记忆与登录均无文件级共享。
  const read = name => {
    const file = path.join(sourceHome, name);
    return stat(file) ? fs.readFileSync(file, "utf8") : undefined;
  };
  let config;
  try {
    config = parse((read("config.toml") || "").replace(/^\uFEFF/, ""));
  } catch {
    throw Error("无法读取日常 Codex 的 config.toml，请检查配置格式和权限。");
  }
  const store = config.cli_auth_credentials_store || "file";
  for (const layer of [config, ...Object.values(config.profiles || {})]) {
    // The working copy is private. Do not copy external tools or their credentials.
    delete layer.mcp_servers;
    delete layer.sqlite_home;
    delete layer.log_dir;
    delete layer.cli_auth_credentials_store;
    for (const key of ["model_catalog_json", "model_instructions_file", "experimental_compact_prompt_file"]) {
      if (typeof layer[key] === "string" && !path.isAbsolute(layer[key]) && !layer[key].startsWith("~"))
        layer[key] = path.resolve(sourceHome, layer[key]);
    }
    for (const agent of Object.values(layer.agents || {})) {
      if (typeof agent?.config_file === "string" && !path.isAbsolute(agent.config_file))
        agent.config_file = path.resolve(sourceHome, agent.config_file);
    }
  }
  config.cli_auth_credentials_store = "ephemeral";
  mirror(path.join(target, "config.toml"), stringify(config));
  for (const name of ["AGENTS.md", "AGENTS.override.md"]) mirror(path.join(target, name), read(name));
  return { sourceHome, targetHome, store };
}

function codexHomeArgs(targetHome) {
  return ["-c", "sqlite_home=" + JSON.stringify(targetHome),
    "-c", "log_dir=" + JSON.stringify(path.join(targetHome, "log")),
    "-c", 'cli_auth_credentials_store="ephemeral"'];
}

function codexProfile(dir, env = process.env) {
  if (dir && !path.relative(path.join(legacyDesktopDir(env), "workbench"), dir) &&
      !env.DASHBEAR_HOME && !env.DASHBEAR_USER_DATA_DIR && !env.DASHBEAR_DEV_PROFILE) return;
  const own = !!dir && !!path.relative(workbenchDir(desktopDir(env), env), dir);
  if (!own && !env.DASHBEAR_USER_DATA_DIR && useLegacyHome(env)) return;
  const base = own ? dir : env.DASHBEAR_DEV_PROFILE ? homeDir(env) : env.DASHBEAR_USER_DATA_DIR || homeDir(env);
  const user = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || os.homedir();
  const sourceHome = env.DASHBEAR_SMOKE_AGENT_HOME
    ? path.resolve(env.DASHBEAR_SMOKE_AGENT_HOME, ".codex")
    : path.resolve(env.CODEX_HOME || path.join(own ? dir : user, ".codex"));
  return { sourceHome, targetHome: path.resolve(base, "agents", "codex-home") };
}

function isolateCodex(spec, dir) {
  const paths = codexProfile(dir, spec.env);
  if (!paths) return;
  const profile = prepareCodexHome(paths);
  profile.sqliteHome = spec.env.CODEX_SQLITE_HOME;
  for (const key of Object.keys(spec.env))
    if (/^CODEX_(HOME|SQLITE_HOME|THREAD_ID)$/i.test(key)) delete spec.env[key];
  Object.assign(spec.env, { CODEX_HOME: paths.targetHome, CODEX_SQLITE_HOME: paths.targetHome });
  spec.codexProfile = profile;
  spec.prefix = [...(spec.prefix || []), ...codexHomeArgs(paths.targetHome)];
}

module.exports = {
  prepareCodexHome, codexHomeArgs, codexProfile, isolateCodex,
  verifyCodexLogin: options => require("./codex-login.cjs").verifyCodexLogin(options),
};
