// Launch source code with a separate user profile. Never change the parent shell or OS settings.
const { createHash } = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("node:net");
const { profilePaths, validateDevelopmentConfig } = require("../shared/development.cjs");
const { readJson, portIsOpen, ownsDevelopmentEndpoint } = require("../desktop/lib/kernel-runtime.cjs");

const project = path.resolve(__dirname, "..");

function developmentEnvironment(checkout, parent) {
  let key = fs.realpathSync(checkout);
  if (process.platform === "win32") key = key.toLowerCase();
  const id = createHash("sha256").update(key).digest("hex").slice(0, 12);
  const base = parent.LOCALAPPDATA || path.join(parent.HOME || os.homedir(), ".local", "share");
  const root = path.resolve(base, "DashBear-Dev", id);
  const paths = profilePaths(root);
  const env = { ...parent };
  for (const k of Object.keys(env)) {
    if (/^(DASHBEAR_|HERDR_|ELECTRON_|CODEX_|CLAUDE_|ANTHROPIC_|OPENCODE_|OPENAI_|GEMINI_|DSH_|QWEN_|KIMI_|COPILOT_|MCODE_|GIT_(DIR|WORK_TREE|INDEX_FILE|CONFIG)|npm_config_(prefix|userconfig|cache)|NODE_OPTIONS$|NODE_PATH$|XDG_(CONFIG|DATA|CACHE|STATE)_HOME$|HOME$|HOMEDRIVE$|HOMEPATH$|USERPROFILE$|APPDATA$|LOCALAPPDATA$|TEMP$|TMPDIR$|TMP$)/i.test(k)) delete env[k];
  }
  if (process.platform === "win32") {
    env.HOMEDRIVE = path.parse(paths.HOME).root.slice(0, -1);
    env.HOMEPATH = paths.HOME.slice(env.HOMEDRIVE.length);
  }
  return Object.assign(env, paths, {
    DASHBEAR_NODE_EXE: process.execPath, DASHBEAR_AUTO_REGISTER_CODEX: "0",
  });
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port === 37621 ? freePort() : port;
}

async function prepareDevelopment(parent = process.env, mode = "desktop") {
  const env = developmentEnvironment(project, parent);
  const root = env.DASHBEAR_DEV_PROFILE;
  const config = env.DASHBEAR_KERNEL_CONFIG;
  // Check every intermediate directory before creating descendants through a possible junction.
  for (const dir of [path.dirname(root), root, env.HOME, env.APPDATA, env.TEMP, env.DASHBEAR_USER_DATA_DIR,
    path.join(root, "topics"), path.join(root, "logs"), path.join(root, "DashBear"),
    path.dirname(config), path.join(root, "DashBear/plugins")]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(dir).isSymbolicLink()) throw Error("开发目录不能是链接 " + dir);
  }
  if (!fs.existsSync(config)) {
    execFileSync(process.execPath, ["scripts/init-local-config.mjs"], {
      cwd: project, env: { ...env, DASHBEAR_DEV_PORT: String(await freePort()) }, windowsHide: true,
    });
  }
  const raw = await readJson(config);
  validateDevelopmentConfig(root, config, raw, env);
  if (mode === "desktop" || mode === "cli") {
    const open = await portIsOpen(raw.host, raw.port);
    if (open && !await ownsDevelopmentEndpoint(config, raw.port)) {
      throw Error("开发端口 " + raw.port + " 已被占用，未连接或停止其他实例。请检查 " + config);
    }
    if (!open && mode === "cli") throw Error("开发内核未运行，请先启动开发版。");
  }
  env.DASHBEAR_KERNEL_URL = "http://127.0.0.1:" + raw.port + "/mcp";
  return { env, raw };
}

async function main([mode, ...args]) {
  const { env, raw } = await prepareDevelopment(process.env, mode);
  const root = env.DASHBEAR_DEV_PROFILE;
  const config = env.DASHBEAR_KERNEL_CONFIG;
  if (mode === "info") {
    console.log("开发目录 " + root + "\n测试课题 " + path.join(root, "topics") +
      "\n插件副本 " + path.join(root, "DashBear/plugins") + "\n内核配置 " + config +
      "\nMCP " + env.DASHBEAR_KERNEL_URL);
    return;
  }
  let executable = process.execPath;
  if (mode === "desktop") {
    for (const file of ["node_modules/electron/package.json", "dist/server.js", "desktop/renderer-dist/index.html"]) {
      if (!fs.existsSync(path.join(project, file))) throw Error("请先运行 npm run setup:source。");
    }
    executable = require("electron");
    args = [project, "--user-data-dir=" + env.DASHBEAR_USER_DATA_DIR];
  } else if (mode === "cli") {
    env.DASHBEAR_KERNEL_TOKEN = raw.callers.find(c => c.kind === "external-agent").token;
    args = ["dist/cli/dashbear.cjs", ...args];
  } else if (mode === "plugin") {
    args = ["scripts/install-plugin.mjs", ...args];
  } else throw Error("请选择 desktop、info、cli 或 plugin。");

  const child = spawn(executable, args, { cwd: project, env, stdio: "inherit", windowsHide: true });
  child.once("error", e => { console.error(e.message); process.exitCode = 1; });
  child.once("exit", code => { process.exitCode = code ?? 1; });
}

module.exports = { developmentEnvironment, prepareDevelopment, freePort };
if (require.main === module) main(process.argv.slice(2)).catch(e => {
  console.error("DashBear 开发模式启动失败", e.message);
  process.exitCode = 1;
});
