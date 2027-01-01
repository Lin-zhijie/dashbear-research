// MiniMax Code selects its OAuth namespace, runtime database and history together.
// Keep the user's CLI and DashBear in separate profiles. Never mirror login files.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { homeDir, desktopDir, workbenchDir } = require("../../../shared/dashbear-home.cjs");

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const invalid = () => Error("MiniMax Code 独立目录与日常目录重叠或包含不安全的链接。请检查目录设置。");
function inside(base, dir) {
  const rel = path.relative(base, dir);
  return rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

function mcodeUserDir(user, env) {
  const explicit = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim();
  const profile = env.MINIMAX_PROFILE || "default";
  if (explicit && !path.isAbsolute(explicit)) throw Error("MiniMax Code 数据目录必须是绝对路径。");
  if (!explicit && (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(profile) || profile.includes("..")))
    throw Error("MiniMax Code 配置名称无效。");
  return path.resolve(explicit || path.join(user, profile === "default" ? ".minimax" : ".minimax-" + profile));
}

function mcodePaths(dir, env = process.env) {
  const workbench = workbenchDir(desktopDir(env), env);
  const own = dir && path.relative(workbench, dir) !== "";
  const base = own ? dir : env.DASHBEAR_DEV_PROFILE ? homeDir(env) : env.DASHBEAR_USER_DATA_DIR || homeDir(env);
  const user = env.DASHBEAR_SMOKE_AGENT_HOME ||
    (process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME || env.USERPROFILE) || os.homedir();
  return {
    source: mcodeUserDir(user, env),
    target: path.resolve(base, "agents", "mcode-home"),
    workbench: path.resolve(dir || workbench),
  };
}

// Only follow aliases above the managed data root, never links inside the profile.
function checkProfile({ source, target }) {
  if (inside(source, target) || inside(target, source)) throw invalid();
  for (const name of ["..", ".", "auth", "v2", "v2/sqlite", "v2/sessions", "v2/sqlite/runtime-state.sqlite", "config.yaml"]) {
    const entry = stat(path.resolve(target, name));
    if (entry && (entry.isSymbolicLink() || (entry.isFile() && entry.nlink !== 1))) throw invalid();
  }
  const actual = dir => {
    if (stat(dir)) return fs.realpathSync.native(dir);
    const parent = path.dirname(dir);
    if (parent === dir) throw invalid();
    return path.join(actual(parent), path.basename(dir));
  };
  if (inside(actual(source), actual(target)) || inside(actual(target), actual(source))) throw invalid();
}


// The CLI calls the global region "global" on the command line and "en" on disk.
function accountState(home, selection) {
  const preferred = selection || savedRegion(home);
  const regions = preferred ? [preferred] : ["cn", "en"];
  const fallback = preferred || (Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Shanghai" ? "cn" : "en");
  for (const region of regions) {
    let dir = home;
    for (const part of ["auth", "prod", region, "mcode-public"]) {
      dir = path.join(dir, part);
      const entry = stat(dir);
      if (entry && !entry.isDirectory()) throw invalid();
    }
    const state = path.join(dir, "auth-state.json");
    const credentials = path.join(dir, "auth.json");
    const record = stat(state);
    const secret = stat(credentials);
    if (!record) continue;
    if (!record.isFile() || record.nlink !== 1 || record.size > 131072 ||
        (secret && (!secret.isFile() || secret.nlink !== 1))) throw invalid();
    let data;
    try { data = JSON.parse(fs.readFileSync(state, "utf8")); }
    catch { continue; }
    if ((data.region && data.region !== region) || data.clientId !== "mcode-public" ||
        (data.buildEnv && data.buildEnv !== "prod")) continue;
    if (secret && ["authenticated", "refreshing"].includes(data.status))
      return { region, status: "signedIn", credentials };
    if (["expired", "scope_upgrade_required", "error"].includes(data.status))
      return { region, status: "expired" };
  }
  return { region: fallback, status: "signedOut" };
}

function savedRegion(home) {
  const file = path.join(home, ".dashbear-region");
  const entry = stat(file);
  if (!entry) return;
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > 8) throw invalid();
  const region = fs.readFileSync(file, "utf8").trim();
  if (!["cn", "en"].includes(region)) throw invalid();
  return region;
}

function selectRegion(home, region) {
  if (!["cn", "en"].includes(region)) throw invalid();
  const file = path.join(home, ".dashbear-region");
  const tmp = file + "." + require("node:crypto").randomUUID();
  fs.writeFileSync(tmp, region, { flag: "wx", mode: 0o600 });
  fs.renameSync(tmp, file);
}

function mcodeEnvironment(dir, env = process.env) {
  const paths = mcodePaths(dir, env);
  checkProfile(paths);
  if (stat(paths.target + ".importing")) throw Error("MiniMax Code 正在迁移，请完成迁移后再连接。");
  fs.mkdirSync(paths.target, { recursive: true, mode: 0o700 });
  // No parent profile / managed startup directory may override this process.
  const region = savedRegion(paths.target);
  return { MINIMAX_DATA_DIR: paths.target, MAVIS_DATA_DIR: paths.target, ...(region ? { MAVIS_REGION: region } : {}) };
}

function isolateMcode(child, dir) {
  const overrides = mcodeEnvironment(dir, child);
  for (const key of Object.keys(child))
    if (/^(?:MINIMAX_PROFILE|MINIMAX_DATA_DIR|MAVIS_DATA_DIR)$/i.test(key)) delete child[key];
  Object.assign(child, overrides);
}
module.exports = { mcodeUserDir, mcodePaths, checkProfile, mcodeEnvironment, isolateMcode, accountState, selectRegion };
