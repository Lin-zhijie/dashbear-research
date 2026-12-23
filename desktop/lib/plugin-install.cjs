const { spawn } = require("node:child_process");
const { realpath, stat } = require("node:fs/promises");
const path = require("node:path");
const { assertInside, discoverPlugins } = require("../../shared/plugin-discovery.cjs");

async function file(root, candidate) {
  const target = await realpath(assertInside(root, candidate));
  assertInside(root, target);
  if (!(await stat(target)).isFile()) throw Error("需要文件 " + candidate);
  return target;
}

function runInstaller(cwd, entry, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.DASHBEAR_NODE_EXE || "node", [entry, ...args], {
      // Build-time input only. Never persist an absolute host path in the plugin.
      env: { ...process.env, DASHBEAR_HOST_PACKAGES: path.resolve(__dirname, "../../packages") },
      cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    const append = chunk => { tail = (tail + chunk).slice(-3000); };
    child.stdout.setEncoding("utf8").on("data", append);
    child.stderr.setEncoding("utf8").on("data", append);
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(Error("安装进程退出 " + code + "\n" + tail)));
  });
}

// Called only by explicit local addition or a selected, verified distribution package.
async function installSelectedPlugins(selected, configured = [], installerArgs = []) {
  if (process.env.DASHBEAR_DEV_PROFILE) installerArgs = ["--embedded", "--no-shortcuts"];
  const root = await realpath(selected);
  const scan = () => discoverPlugins({ pluginPaths: [root] });
  const found = scan();
  if (!found.plugins.length || found.diagnostics.some(d => d.level === "error")) {
    throw Error(found.diagnostics.map(d => d.message).join("\n") || "未找到 dashbear-plugin.json，请选择插件目录或上一级目录。");
  }
  const prior = discoverPlugins({ pluginPaths: configured }).plugins;
  const plan = [];
  for (const { manifest, pluginDir } of found.plugins) {
    const dir = assertInside(root, await realpath(pluginDir));
    const existing = prior.find(p => p.manifest.id === manifest.id);
    if (existing) {
      if (await realpath(existing.pluginDir) === dir) continue;
      throw Error("同名插件来自其他目录 " + manifest.id + " · " + existing.pluginDir);
    }
    const script = manifest.installer && await file(dir, path.join(dir, manifest.installer));
    plan.push({ dir, script, id: manifest.id });
  }
  if (!plan.length) throw Error("所选插件已在发现路径中。");
  const installed = [];
  for (const { dir, script, id } of plan) {
    try {
      if (script) await runInstaller(dir, script, installerArgs);
      const built = scan().plugins.find(p => p.manifest.id === id);
      if (!built) throw Error("安装后插件清单已改变，请重新选择目录。");
      await file(dir, built.entryPath);
      if (built.standaloneCliPath) await file(dir, built.standaloneCliPath);
      if (built.uiDistDir) await file(dir, path.join(built.uiDistDir, built.uiEntryHtml));
      if (built.manifest.cli) await file(dir, path.resolve(dir, built.manifest.cli.catalog));
      if (script) installed.push(id);
    } catch (error) {
      throw Error(id + " 安装或产物检查失败，未添加路径。"
        + (installed.length ? "此前已安装 " + installed.join("、") + "。" : "") + "\n" + error.message);
    }
  }
  return { root, installed };
}

module.exports = { installSelectedPlugins };
