// A journal survives the NSIS handoff. Never point the old desktop at a plugin for a future host.
const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { runtimePaths, readJson, writeJson, processAlive, exists } = require("./kernel-runtime.cjs");
const { dataDirectory, getConfigSummary, readPluginRegistration } = require("./config.cjs");
const { switchRegistration, installCommand } = require("./managed-plugins.cjs");

async function ownedKernel(root, config, kernel) {
  if (config.runtime.mode === "windows-task") throw Error("系统任务管理的内核需先更新部署镜像。");
  if (kernel.busy) throw Error("内核操作尚未完成，请稍后重试。");
  const { state } = await kernel.refresh(config);
  const files = runtimePaths(config.configPath);
  const record = await readJson(files.state);
  if (state === "stopped" && !processAlive(record?.supervisorPid)) return false;
  if (state !== "running" || record?.configPath !== config.configPath || record?.projectRoot !== root ||
      !processAlive(record.supervisorPid) || !processAlive(record.kernelPid) || await exists(files.stopped)) {
    throw Error("当前内核正在切换或由其他安装管理。请先在原管理台停止它。");
  }
  return true;
}

function transition(root, directory, version) {
  const file = path.join(directory, "pending-install.json");
  async function handoff(kernel, { desktop, plugin, launch }) {
    if (await exists(file)) throw Error("上一次升级尚未完成，请先重启工作台。");
    const config = await getConfigSummary();
    if (plugin && !isDeepStrictEqual(await readPluginRegistration(), plugin.before)) {
      throw Error("插件配置已变化，请重新检查更新。");
    }
    const running = await ownedKernel(root, config, kernel);
    const journal = { root, configPath: config.configPath, version: desktop?.version ?? version, running, plugin };
    await writeJson(file, journal);
    try {
      if (running) await kernel.stop(config);
      await launch();
    } catch (error) {
      if (running) await kernel.start(config);
      await fs.rm(file, { force: true });
      throw error;
    }
  }

  async function resume(kernel) {
    const journal = await readJson(file);
    if (!journal || journal.root !== root) return;
    const config = await getConfigSummary();
    if (journal.configPath !== config.configPath) throw Error("配置已变化，未继续上次更新。");
    const { running, plugin } = journal;
    const oldVersion = journal.version !== version;
    let switched = false;
    try {
      if (oldVersion) throw Error("桌面版本未切换，保留此前的插件。");
      if (plugin) {
        // A crash after the atomic config rename can leave a valid, already switched registration.
        switched = isDeepStrictEqual(await readPluginRegistration(), plugin.after);
        if (!switched) {
          await switchRegistration(plugin);
          switched = true;
        }
        const dir = path.resolve(dataDirectory(), "../plugins", plugin.id, plugin.version);
        const [entry] = await require("./plugins.cjs").listPlugins([plugin.id], { pluginPaths: [dir] });
        if (!entry || entry.loadError || entry.manifest.version !== plugin.version) throw Error("新插件未能加载。");
      }
      if (running) await kernel.start(await getConfigSummary());
      await fs.rm(file, { force: true });
      if (plugin) {
        // The command follows a successful activation only, so rollback never leaves a broken launcher.
        const cli = await installCommand(plugin).catch(() => "插件已启用，请在插件管理中核对命令行。");
        return "已完成更新。" + (cli || "");
      }
      return "已完成更新。";
    } catch (error) {
      if (switched) await switchRegistration(plugin, true);
      if (running) await kernel.start(await getConfigSummary());
      await fs.rm(file, { force: true });
      throw error;
    }
  }
  return { handoff, resume };
}
module.exports = { ownedKernel, transition };
