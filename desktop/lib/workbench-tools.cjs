const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { storeCodex } = require("./codex-cli.cjs");
const { execFile } = require("node:child_process");
const { promisify, stripVTControlCharacters } = require("node:util");
const execute = promisify(execFile);
const win = process.platform === "win32";
const packages = new Map([
  ["herdr", "Herdr.Herdr"],
  ["codex", "OpenAI.Codex"],
  ["claude", "Anthropic.ClaudeCode"],
]);
const optional = ["gemini", "opencode", "copilot", "kimi", "qwen"];
const ps = path.join(
  process.env.SystemRoot || "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);
async function powershell(script, options = {}) {
  const { stdout } = await execute(
    ps,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new();" + script,
    ],
    { windowsHide: true, timeout: 10000, ...options },
  );
  return stdout.trim();
}
async function writeAtomic(file, data) {
  const tmp = file + "." + require("node:crypto").randomUUID() + ".tmp";
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    await fs.writeFile(tmp, data, { flag: "wx", mode: 0o600 });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
async function read(file, fallback) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}
function updateRoute(id, selected, managed, home = os.homedir()) {
  if (!selected || !packages.has(id)) return "";
  const f = path.win32.normalize(selected).toLowerCase();
  if (managed || f.includes("\\winget\\packages\\" + packages.get(id).toLowerCase() + "_")) return "WinGet";
  if (
    id === "claude" &&
    (f === path.win32.join(home, ".local", "bin", "claude.exe").toLowerCase() ||
      f.startsWith(path.win32.join(home, ".local", "share", "claude", "versions").toLowerCase() + "\\"))
  )
    return "Claude 原生安装";
  if (id === "codex" && f.endsWith("\\codex.cmd")) return "npm";
  return "";
}
async function isCodexPackage(selected) {
  try {
    const manifest = path.join(path.dirname(selected), "node_modules", "@openai", "codex", "package.json");
    return JSON.parse(await read(manifest, "{}")).name === "@openai/codex";
  } catch {
    return false;
  }
}

async function npmRuntime(selected) {
  const prefix = path.dirname(selected);
  if (!(await isCodexPackage(selected))) throw Error("无法核实该 npm 安装目录，请通过原渠道更新。");
  for (const bin of process.env.PATH.split(path.delimiter)) {
    if (!path.isAbsolute(bin) || bin.startsWith("\\\\")) continue;
    const node = path.join(bin, "node.exe"),
      npm = path.join(bin, "node_modules", "npm", "bin", "npm-cli.js");
    if (
      !(await fs.stat(node).catch(() => null))?.isFile() ||
      !(await fs.stat(npm).catch(() => null))?.isFile()
    )
      continue;
    return { node, npm, prefix };
  }
  throw Error("未找到配套的 Node.js 和 npm。请检查原安装渠道。");
}
function npmFailure(error) {
  const code = String(error.stderr || "").match(/npm (?:error|ERR!) code ([A-Z0-9_]+)/i)?.[1] || error.code;
  if (["EBUSY", "ETXTBSY"].includes(code))
    return Error("Codex CLI 文件被占用。请保存工作，退出使用该路径的 CLI 会话后重试。");
  if (["EACCES", "EPERM"].includes(code))
    return Error("npm 没有安装目录的写入权限，或文件正在使用。请核对目录权限和运行中的 CLI。");
  if (error.killed || code === "ETIMEDOUT") return Error("npm 请求超时，请检查网络和软件源。");
  return Error(
    "npm 请求失败" +
      (/^(?:E[A-Z0-9_]{2,30}|[0-9]{1,4})$/.test(code) ? "（" + code + "）" : "") +
      "，请检查软件源和网络。",
  );
}
const remoteVersion = /^v?(\d+\.\d+\.\d+)$/;
function compareUpdate(version, latest) {
  const current = version?.match(/(?:^|\s)v?(\d+\.\d+\.\d+)(?=\s|$)/)?.[1];
  const target = latest?.trim().match(remoteVersion)?.[1];
  if (!current || !target) throw Error("无法核对版本号，请通过原渠道检查。");
  const a = current.split(".").map(Number),
    b = target.split(".").map(Number);
  const i = a.findIndex((v, i) => v !== b[i]);
  return { current, latest: target, available: i >= 0 && a[i] < b[i] };
}
async function wingetLatest(exe, id, run = execute) {
  let stdout;
  try {
    // A cold show can refresh the entire source index before listing versions.
    ({ stdout } = await run(exe,
      ["show", "--id", packages.get(id), "--exact", "--versions", "--source", "winget", "--disable-interactivity"],
      { windowsHide: true, timeout: 60000 },
    ));
  } catch (e) {
    if (e.killed || e.code === "ETIMEDOUT")
      throw Error("WinGet 查询超时，软件源可能仍在刷新，请稍后重试。");
    if (e.code === "ENOENT") throw Error("找不到 WinGet，请检查系统的应用安装程序。");
    const code = Number.isInteger(e.code) ? "（0x" + (e.code >>> 0).toString(16).toUpperCase() + "）" : "";
    throw Error("WinGet 查询失败" + code + "，请检查 winget 软件源后重试。");
  }
  const versions = stripVTControlCharacters(stdout)
    .split(/[\r\n]/)
    .map((v) => v.trim())
    .filter((v) => remoteVersion.test(v));
  if (!versions.length) throw Error("WinGet 未返回可识别的稳定版本，请稍后重试。");
  return versions.reduce((best, candidate) => compareUpdate(best, candidate).available ? candidate : best);
}
async function latestVersion(tool, local) {
  const options = { windowsHide: true, timeout: 16000 };
  if (tool.updateVia === "npm") {
    const { node, npm, prefix } = await npmRuntime(tool.selected);
    try {
      const { stdout } = await execute(
        node,
        [
          npm,
          "view",
          "@openai/codex@latest",
          "version",
          "--json",
          "--global",
          "--prefix",
          prefix,
          "--prefer-online",
          "--fetch-retries=0",
          "--fetch-timeout=12000",
        ],
        options,
      );
      const version = JSON.parse(stdout);
      return typeof version === "string" ? version : "";
    } catch (e) {
      throw npmFailure(e);
    }
  }
  if (tool.updateVia === "Claude 原生安装") {
    const settings = path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
      "settings.json",
    );
    const errors = [];
    const cfg = require("jsonc-parser").parse((await read(settings, "{}")) || "{}", errors);
    if (errors.length) throw Error("无法读取 Claude Code 更新通道，请检查用户配置。");
    const channel = cfg?.autoUpdatesChannel === "stable" ? "stable" : "latest";
    try {
      const res = await fetch("https://downloads.claude.ai/claude-code-releases/" + channel, {
        signal: AbortSignal.timeout(12000),
        credentials: "omit",
      });
      if (!res.ok) throw Error();
      return await res.text();
    } catch {
      throw Error("无法读取 Claude Code 的 " + channel + " 版本，请检查网络。");
    }
  }
  if (tool.updateVia === "WinGet") {
    return wingetLatest(path.join(local, "Microsoft/WindowsApps/winget.exe"), tool.id);
  }
  throw Error("请通过原渠道检查版本。");
}
function makeUpdateChecker(probe) {
  const pending = new Map();
  return (tool) => {
    if (!tool?.updateVia || !tool.selected || !tool.version)
      throw Error("无法读取本机版本，请重新发现 CLI。");
    const key = JSON.stringify([tool.id, tool.selected, tool.version, tool.updateVia]);
    if (!pending.has(key))
      pending.set(
        key,
        probe(tool)
          .then((latest) => compareUpdate(tool.version, latest))
          .finally(() => pending.delete(key)),
      );
    return pending.get(key);
  };
}
async function codexBusy(prefix) {
  const dir = path.join(prefix, "node_modules", "@openai", "codex").toLowerCase() + path.sep;
  const paths = await powershell(
    "Get-Process -Name codex -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }",
  );
  return paths.split(/\r?\n/).some((f) => f.toLowerCase().startsWith(dir));
}
async function updateExternal(tool, latest) {
  const { selected, updateVia } = tool;
  const options = { windowsHide: true, timeout: 600000 };
  if (updateVia === "Claude 原生安装") {
    try {
      await execute(selected, ["update"], options);
    } catch {
      throw Error("Claude Code 更新未完成。请检查原安装渠道和网络。");
    }
    return;
  }
  if (updateVia === "npm") {
    const { node, npm, prefix } = await npmRuntime(selected);
    if (await codexBusy(prefix).catch(() => false)) throw npmFailure({ code: "EBUSY" });
    try {
      await execute(
        node,
        [npm, "install", "--global", "--prefix", prefix, "@openai/codex@" + latest],
        options,
      );
    } catch (e) {
      throw npmFailure(e);
    }
    return;
  }
  throw Error("请通过原安装渠道维护已有版本");
}
// WinGet writes carriage-return updates when available. Some builds only
// report milestones on pipes. Never send the command output to the renderer.
function wingetProgress(report) {
  let tail = "", last = "", installing = false;
  const units = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 };
  return (chunk) => {
    const lines = stripVTControlCharacters(tail + chunk).split(/[\r\n]+/);
    tail = lines.at(-1).slice(-256);
    for (const line of lines) {
      if (installing) return;
      let stage = "download", percent;
      const size = line.match(/(\d+(?:[.,]\d+)?)\s*([KMG]?B)\s*\/\s*(\d+(?:[.,]\d+)?)\s*([KMG]?B)\b/i);
      if (/successfully verified installer hash|starting package install|已成功验证安装程序哈希|正在启动程序包安装|正在启动包安装/i.test(line)) {
        stage = "install";
        installing = true;
      } else if (size) {
        const bytes = (n, unit) => Number(n.replace(",", ".")) * units[unit.toLowerCase()];
        const total = bytes(size[3], size[4]);
        if (!total) continue;
        percent = Math.min(100, Math.floor(bytes(size[1], size[2]) * 100 / total));
      } else {
        const download = /downloading|正在下载/i.test(line);
        const value = line.match(/(?:^|\s)(100|[0-9]{1,2})\s*%/);
        if (value && (download || last.startsWith("download"))) percent = Number(value[1]);
        else if (!download) continue;
      }
      if (last === stage + percent) continue;
      last = stage + percent;
      report({ stage, percent });
    }
  };
}

function makeTools(dir) {
  const home = os.homedir(),
    local = process.env.LOCALAPPDATA || path.join(home, "AppData/Local");
  const file = path.join(dir, "tools.json");
  const jobs = new Map();
  const check = makeUpdateChecker((tool) => latestVersion(tool, local));
  async function checkUpdate(id, selected, version) {
    const tool = (await list()).find((row) => row.id === id);
    if (!tool || selected !== tool.selected || version !== tool.version)
      throw Error("本机版本或路径已变化，请重新检查。");
    return check(tool);
  }
  let scan,
    cached,
    expires = 0,
    revision = 0;
  const choices = async () => JSON.parse(await read(file, "{}"));
  const refresh = () => {
    revision++;
    scan = undefined;
    cached = undefined;
  };
  async function discover() {
    const picks = await choices();
    const extra = win
      ? await powershell(
          "[Environment]::GetEnvironmentVariable('Path','User')+';'+[Environment]::GetEnvironmentVariable('Path','Machine')",
        ).catch(() => "")
      : "";
    const dirs = [
      ...new Set(
        [
          ...process.env.PATH.split(path.delimiter),
          ...extra.split(path.delimiter),
          path.join(home, ".local/bin"),
          path.join(home, ".herdr/bin"),
          path.join(home, ".cargo/bin"),
          path.join(local, "Microsoft/WinGet/Links"),
          path.join(local, "Microsoft/WindowsApps"),
          path.join(home, "AppData/Roaming/npm"),
          "/usr/local/bin",
          "/opt/homebrew/bin",
        ].filter((x) => path.isAbsolute(x) && !x.startsWith("\\\\")),
      ),
    ];
    return Promise.all(
      [...packages.keys(), ...optional].map(async (id) => {
        const paths = dirs.flatMap((d) => (win ? [".exe", ".cmd"] : [""]).map((s) => path.join(d, id + s)));
        if (id === "codex" && process.env.DASHBEAR_CODEX_EXE) paths.unshift(process.env.DASHBEAR_CODEX_EXE);
        const found = await Promise.all(
          paths.map(async (f) => {
            try {
              if ((await fs.stat(f)).isFile()) return await fs.realpath(f);
            } catch {}
          }),
        );
        const candidates = [...new Set(found.filter(Boolean))];
        if (win && id === "codex" && !candidates.length && !process.env.DASHBEAR_CODEX_EXE) {
          const bundled = await storeCodex(powershell);
          if (bundled) candidates.push(bundled);
        }
        const selected = candidates.includes(picks[id]) ? picks[id] : candidates[0];
        let version;
        if (selected && packages.has(id)) {
          try {
            const cmd = win && selected.endsWith(".cmd");
            const result = cmd
              ? await powershell("& '" + selected.replaceAll("'", "''") + "' --version")
              : (await execute(selected, ["--version"], { windowsHide: true, timeout: 6000 })).stdout;
            version = result.trim().split(/\r?\n/).at(-1)?.slice(0, 90);
          } catch {}
        }
        const managed = !!selected && picks["owned:" + id] === selected;
        let updateVia = win ? updateRoute(id, selected, managed, home) : "";
        if (updateVia === "npm" && !(await isCodexPackage(selected))) updateVia = "";
        return {
          id,
          candidates,
          selected,
          version,
          package: win ? packages.get(id) : undefined,
          managed,
          updateVia,
        };
      }),
    );
  }
  async function list() {
    if (cached && Date.now() < expires) return cached;
    if (!scan) {
      const v = revision;
      scan = discover()
        .then((data) => {
          if (v === revision) {
            cached = data;
            expires = Date.now() + 60000;
          }
          return data;
        })
        .finally(() => {
          if (v === revision) scan = undefined;
        });
    }
    return scan;
  }
  let chain = Promise.resolve();
  function locked(op) {
    const result = chain.then(op);
    chain = result.catch(() => {});
    return result;
  }
  async function change(id, action, value, report = () => {}) {
    if (!packages.has(id)) throw Error("不支持该工具");
    if (jobs.has(id)) {
      if (jobs.get(id).action === action && action === "install") return jobs.get(id).task;
      throw Error("此工具正在处理，请稍后重试");
    }
    const task = locked(async () => {
      refresh();
      const tool = (await list()).find((t) => t.id === id),
        picks = await choices();
      if (action === "upgrade" && (!tool.selected || value !== tool.selected))
        throw Error("工具路径已变化，请重新检测后确认。");
      const target = action === "upgrade" ? await check(tool) : null;
      if (target && !target.available) return list();
      if (action === "select" && tool.candidates.includes(value)) picks[id] = value;
      else if (action === "upgrade" && win && tool.updateVia && tool.updateVia !== "WinGet") {
        await updateExternal(tool, target.latest);
        refresh();
        const result = await list();
        const after = result.find((t) => t.id === id);
        if (!after?.version || after.selected !== tool.selected)
          throw Error("更新后无法核对所选版本，请重新检测。");
        return result;
      } else {
        if (!win || !["install", "upgrade", "uninstall"].includes(action)) throw Error("不支持此操作");
        if (action === "install" && tool.selected) return list();
        if (action !== "install" && !tool.managed && !(action === "upgrade" && tool.updateVia === "WinGet"))
          throw Error("请通过原安装渠道维护已有版本");
        const winget = path.join(local, "Microsoft/WindowsApps/winget.exe");
        try {
          if (action === "install") report({ stage: "winget" });
          const command = execute(
            winget,
            [action, "--id", packages.get(id), "--exact", "--source", "winget", "--disable-interactivity"],
            { windowsHide: true, timeout: 600000 },
          );
          if (action === "install") {
            const receive = wingetProgress(report);
            command.child.stdout.on("data", receive);
          }
          await command;
        } catch (e) {
          // WinGet APPINSTALLER_CLI_ERROR_UPDATE_NOT_APPLICABLE. Still verify
          // the selected executable just as we would after a successful upgrade.
          if (action === "upgrade" && e.code >>> 0 === 0x8a15002b) {
            refresh();
            const result = await list();
            const after = result.find((t) => t.id === id);
            if (after?.version && after.selected === tool.selected) return result;
            throw Error("WinGet 未找到适用更新，且未能核对原版本。请重新发现 CLI。");
          }
          throw Error(
            e.code === "ENOENT"
              ? "未找到 WinGet，请安装 Windows 应用安装程序后重试。"
              : "WinGet 未完成 " +
                  packages.get(id) +
                  " (" +
                  e.code +
                  ")。请检查网络、版本与许可，重新检测后重试。",
          );
        }
        if (action === "install") report({ stage: "verify" });
        refresh();
        const after = (await list()).find((t) => t.id === id);
        if (action === "uninstall") {
          delete picks["owned:" + id];
          delete picks[id];
        } else {
          if (!after?.version) throw Error("安装已返回，仍无法验证版本。请重新检测或重启管理台。");
          if (action === "install" || tool.managed) picks["owned:" + id] = after.selected;
        }
      }
      await writeAtomic(file, JSON.stringify(picks));
      refresh();
      return list();
    });
    jobs.set(id, { action, task });
    try {
      return await task;
    } finally {
      jobs.delete(id);
    }
  }
  return { list, refresh, change, checkUpdate };
}
module.exports = {
  makeTools,
  wingetProgress,
  wingetLatest,
  powershell,
  ps,
  writeAtomic,
  read,
  optional,
  updateRoute,
  compareUpdate,
  makeUpdateChecker,
  npmFailure,
};
