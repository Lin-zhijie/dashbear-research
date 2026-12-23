const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const execute = promisify(require("node:child_process").execFile);
const { versionStore, cli } = require("./version-store.cjs");
const { runtimePaths, exists, readJson } = require("./kernel-runtime.cjs");
const { KernelProcess } = require("./kernel-process.cjs");
const { installArgs, prepareRuntime } = require("../../shared/install-dependencies.cjs");
const project = "Lin-zhijie/dashbear-research.git";
const repository = "https://github.com/" + project;
const sshRepository = "git@github.com:" + project;
const node = process.env.DASHBEAR_NODE_EXE || "node";

function compare(a, b) {
  const x = a.split("."), y = b.split(".");
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

// Annotated tags have an extra ^{} line with the underlying commit.
function latestTag(output, current = "") {
  const tags = new Map();
  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/^([a-f0-9]{40})\s+refs\/tags\/v((?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7}))(\^\{\})?$/);
    if (m && current.startsWith("0.1.") && !m[2].startsWith("0.1.")) continue;
    if (m && (m[3] || !tags.has(m[2]))) tags.set(m[2], m[1]);
  }
  const version = [...tags.keys()].sort(compare).at(-1);
  return version ? { version, sha: tags.get(version) } : null;
}

// Never put Git stderr in the UI. It can include local paths and proxy credentials.
function gitFailure(stderr) {
  if (/could not resolve proxy|proxy connect|proxy authentication|failed to connect to .* via |failed to connect to (127\.0\.0\.1|localhost)\b/i.test(stderr))
    return "无法连接 Git 代理，请检查代理服务和 Git 的 http.proxy 设置。";
  if (/permission denied \(publickey\)|host key verification failed/i.test(stderr))
    return "SSH 连接未通过验证，请检查本机 Git 的 GitHub SSH 连接。";
  if (/repository not found|could not read username|authentication failed|error: (401|403|404)\b/i.test(stderr))
    return "无法访问官方仓库，请确认仓库已公开或当前连接有读取权限。";
  if (/could not resolve host|failed to connect|connection (refused|timed out|reset)|could not resolve hostname/i.test(stderr))
    return "无法连接 GitHub，请检查网络和 Git 连接设置。";
  if (/couldn't find remote ref/i.test(stderr)) return "远端版本标签已不存在，请重新检查更新。";
  return "Git 操作失败，请检查 Git 配置和仓库访问权限。";
}

async function run(cwd, command, args, timeout = 120000) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" };
  // A manager started via npm must not pass the parent workspace to the new build.
  for (const key of Object.keys(env)) {
    if (/^(npm_(config_local_prefix|package_json|lifecycle_.*)|INIT_CWD|GIT_(DIR|WORK_TREE|INDEX_FILE))$/i.test(key)) delete env[key];
  }
  if (command === "git") {
    if (args.includes(sshRepository)) env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes";
    args = ["-c", "credential.helper=", "-c", "http.followRedirects=false", ...args];
  }
  if (command === "npm" && process.platform === "win32") {
    command = "cmd.exe";
    args = ["/d", "/c", "npm.cmd", ...args]; // fixed arguments only
  }
  try {
    const { stdout } = await execute(command, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    if (error.code === "ENOENT") throw Error("找不到 " + path.basename(command) + "，请确认 Git、Node.js 和 npm 已安装。");
    if (error.killed) throw Error("操作超时，请检查网络后重试。");
    if (command === "git") throw Error(gitFailure(error.stderr || ""));
    throw Error("命令执行失败，请检查 Node.js、npm、磁盘空间和网络连接。");
  }
}

function createUpdater(root, notify, command = run) {
  const store = versionStore(root);
  const current = store.version(store.current);
  let latest, progress, message = "", error = "";
  function snapshot() {
    const state = store.read();
    const describe = id => id && store.usable(id) ? store.version(id) : undefined;
    return { current, latest: latest?.version, available: !!latest && compare(latest.version, current) > 0,
      ready: describe(state.ready), previous: describe(state.previous), progress, message, error };
  }
  function stage(label, step, total) {
    progress = { label, step, total };
    notify(snapshot());
  }
  async function checkTags() {
    const list = url => command(root, "git", ["ls-remote", "--tags", url, "refs/tags/v*"], 30000);
    try {
      return { tag: latestTag(await list(repository), current), source: repository };
    } catch (httpsError) {
      // An updated copy is a detached checkout. Only consult the original installation.
      const original = store.resolve("original");
      if (!await exists(path.join(original, ".git"))) throw httpsError;
      const origin = await command(original, "git", ["config", "--local", "--get", "remote.origin.url"])
        .catch(() => "");
      // Never fetch from a fork or an arbitrary URL supplied by the checkout.
      const normalized = origin.replace(/\/$/, "").replace(/\.git$/i, "").toLowerCase();
      const slug = project.slice(0, -4).toLowerCase();
      if (normalized !== "git@github.com:" + slug && normalized !== "ssh://git@github.com/" + slug) throw httpsError;
      stage("正在通过 SSH 检查 GitHub 正式版本");
      try {
        return { tag: latestTag(await list(sshRepository), current), source: sshRepository };
      } catch (sshError) {
        throw Error(httpsError.message + " SSH 重试失败。" + sshError.message);
      }
    }
  }
  async function prepare(candidate) {
    const state = store.read();
    const { version, sha } = candidate;
    await fs.mkdir(store.directory, { recursive: true });
    if ((await fs.lstat(store.directory)).isSymbolicLink()) throw Error("版本目录不能是链接。");
    const cwd = await fs.mkdtemp(path.join(store.directory, "v" + version + "-" + sha.slice(0, 12) + "-"));
    const id = path.basename(cwd);
    try {
      await command(cwd, "git", ["init", "--quiet"]);
      await command(cwd, "git", ["fetch", "--quiet", "--depth=1", "--no-tags", candidate.source, "refs/tags/v" + version]);
      const commit = await command(cwd, "git", ["rev-parse", "FETCH_HEAD^{commit}"]);
      if (commit !== sha) throw Error("版本标签已变更，请重新检查。");
      await command(cwd, "git", ["checkout", "--quiet", "--detach", commit]);
      if (store.version(id) !== version) throw Error("标签与 package.json 版本不一致。");
      stage("安装依赖", 2, 5);
      await command(cwd, "npm", installArgs(false), 900000);
      await prepareRuntime((args, timeout) => command(cwd, node, args, timeout), (label, retry) => {
        if (retry) stage(label, 2, 5);
      });
      stage("构建工作台和内核", 3, 5);
      await command(cwd, "npm", ["run", "build"], 600000);
      stage("构建命令行工具", 4, 5);
      await command(cwd, node, ["scripts/pack-cli.mjs"], 300000);
      stage("核对安装文件", 5, 5);
      await command(cwd, path.join(cwd, cli), ["--version"]);
      if (!store.usable(id)) throw Error("安装文件不完整。");
      await store.save({ ...state, ready: id, commit });
      message = "已准备好 v" + version + "，保存工作后即可重启切换。";
    } catch (e) {
      // Only the directory allocated by this attempt can be discarded.
      await fs.rm(cwd, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
      throw e;
    }
  }
  async function perform(action) {
    if (progress) return snapshot();
    message = error = "";
    try {
      if (action === "check") {
        latest = null;
        stage("正在检查 GitHub 正式版本");
        const { tag, source } = await checkTags();
        latest = tag && { ...tag, source };
        message = (source === sshRepository ? "已通过 SSH 连接 GitHub。" : "") +
          (!latest ? "尚未发布正式版本标签。" :
            compare(latest.version, current) > 0 ? "发现新版本 v" + latest.version : "当前已是最新版本。");
      } else if (action === "prepare" && latest && compare(latest.version, current) > 0) {
        stage("下载并核对 v" + latest.version, 1, 5);
        await prepare(latest);
      }
    } catch (e) {
      error = (action === "check" ? "检查更新" : progress?.label || "更新") + "失败。" + e.message;
    } finally {
      progress = undefined;
      notify(snapshot());
    }
    return snapshot();
  }

  // Called only after the user confirmed restart and the editor allowed closing.
  async function activate(action, config, kernel, makeKernel = dir => new KernelProcess(dir)) {
    const state = store.read();
    const id = action === "rollback" ? state.previous : state.ready;
    if (progress || !id || state.active !== store.current || !store.usable(id)) throw Error("目标版本不可用，请重新检查更新。");
    if (config.runtime.mode === "windows-task") throw Error("系统任务模式需由管理员更新部署镜像。");
    const target = store.resolve(id);
    if (action !== "rollback") {
      const commit = await command(target, "git", ["rev-parse", "HEAD"]);
      if (commit !== state.commit || await command(target, "git", ["status", "--porcelain", "--untracked-files=no"])) {
        throw Error("准备好的版本已被修改，请重新下载。");
      }
    }
    // A source-only checkout has no standalone CLI to install or restore on rollback.
    const withCli = await exists(path.join(store.resolve("original"), cli));
    const files = runtimePaths(config.configPath);
    const status = await kernel.refresh(config, { force: true });
    const running = status.state === "running";
    if (!running && status.state !== "stopped") throw Error("内核尚未就绪，请检查内核运行状态。");
    if (running) {
      const owner = await readJson(files.state);
      if (owner?.projectRoot !== root || owner.configPath !== config.configPath || await exists(files.stopped)) {
        throw Error("当前内核来自其他安装目录或正在停止，请先在原工作台停止它。");
      }
      await kernel.stop(config);
    }
    const next = makeKernel(target);
    let selected = false;
    try {
      await store.save({ active: id, previous: state.active });
      selected = true;
      if (running) await next.start(config);
      if (withCli) await command(target, node, ["scripts/install-cli.mjs"]);
      return target;
    } catch (e) {
      if (selected) await store.save(state);
      if (running) {
        if (selected) await next.stop(config);
        await kernel.start(config);
      }
      throw Error("切换未完成，已保留原版本。请检查内核日志和 CLI 安装目录。" + e.message);
    }
  }
  return { snapshot, perform, activate };
}
module.exports = { latestTag, compare, createUpdater, gitFailure };
