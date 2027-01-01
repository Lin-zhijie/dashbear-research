import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installOfficial, selectPlugins } from "./official-plugins.mjs";
import { installArgs, prepareRuntime } from "../shared/install-dependencies.cjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";
const sourceOnly = process.argv.includes("--source-only");
const shortcuts = win && !process.argv.includes("--no-shortcuts");
process.chdir(root);

let stage = "检查安装环境";
function report(label) {
  stage = label;
  console.log("\n[DashBear] " + label);
}

function run(command, args, timeout) {
  console.log(">", command, ...args);
  // Child output stays visible, including the original npm error and debug-log path.
  execFileSync(command, args, { stdio: "inherit", windowsHide: true, timeout });
}
function npm(...args) {
  // Only fixed arguments go through cmd. Never interpolate a path or user input.
  if (win) run("cmd.exe", ["/d", "/c", "npm.cmd", ...args]);
  else run("npm", args);
}
const node = (args, timeout) => run(process.execPath, args, timeout);

async function setup() {
  report("检查安装环境");
  console.log("Node.js", process.version, process.platform, process.arch);
  if (!win && process.platform !== "linux") throw Error("当前支持 Windows 和 Linux。");
  const [major, minor] = process.versions.node.split(".").map(Number);
  // The locked development dependencies exclude Node 23 and 25.
  if (major < 22 || (major === 22 && minor < 12) || major === 23 || major === 25) {
    throw Error("请切换到兼容的 Node.js LTS 版本（22.12+ 的 22.x、24.x 或 26.x）。");
  }
  for (const file of ["package-lock.json", "packages/plugin-sdk/package.json", "packages/ui-tokens/package.json", "packages/document-kit/package.json", "packages/user-data/index.cjs", "desktop/main.cjs"]) {
    if (!existsSync(file)) throw Error("项目缺少 " + file + "，请完整解压仓库。");
  }
  try { npm("--version"); }
  catch { throw Error("无法运行 npm。请检查 Node.js 安装和 PATH，Windows 可运行 npm.cmd -v 验证。"); }

  const plugins = sourceOnly ? [] : await selectPlugins(process.argv.slice(2));

  // npm ci removes node_modules. Never discard an existing installation on retry.
  const existing = existsSync("node_modules");
  report(existing ? "检查并补齐项目依赖" : "安装项目依赖");
  try { npm(...installArgs(existing)); }
  catch {
    throw Error("请查看上方第一条 npm error。网络错误请检查 npm 源连接，EPERM 请关闭占用此目录的程序后重试。");
  }
  await prepareRuntime(node, report);
  if (win && (!existsSync("node_modules/.bin/electron.cmd") || !existsSync("node_modules/electron/dist/electron.exe"))) {
    throw Error("本地 Electron 启动文件不完整。请检查下载结果、目录权限和安全软件的隔离记录。");
  }

  if (!sourceOnly) {
    report("初始化本机配置");
    node(["scripts/init-local-config.mjs"]);
  }
  report("构建内核和桌面工作台");
  npm("run", "build");
  for (const file of ["dist/server.js", "desktop/renderer-dist/index.html"]) {
    if (!existsSync(file)) throw Error("构建未生成 " + file);
  }
  if (sourceOnly) {
    console.log("源码构建完成。运行 npm run desktop 启动工作台。");
    return;
  }
  report("打包并验证命令行工具");
  node(["scripts/pack-cli.mjs"]);
  node(["scripts/install-cli.mjs"]);
  const bin = path.join(homedir(), ".local", "bin");
  run(path.join(bin, "dashbear" + (win ? ".exe" : "")), ["--version"]);
  if (shortcuts) {
    report("创建 Windows 快捷方式");
    run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
      path.join(root, "scripts/install-desktop-shortcut.ps1"), "-SkipBuild"]);
  }
  if (!process.env.PATH?.split(path.delimiter).includes(bin)) console.log("Add this directory to your user PATH:", bin);
  for (const plugin of plugins) {
    report("安装 " + plugin.displayName);
    try {
      await installOfficial(plugin);
    } catch (error) {
      console.error("主程序已安装。可单独重试 node scripts/install-plugin.mjs " + plugin.id);
      throw error;
    }
  }
  console.log(win ? "安装完成，可运行 run.cmd。" : "Ready. Start with: npm run desktop");
}

try {
  await setup();
} catch (error) {
  console.error("\n[DashBear] 安装失败 · " + stage);
  console.error(error.message);
  process.exitCode = 1;
}
