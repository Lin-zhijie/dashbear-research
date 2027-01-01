const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const win = process.platform === "win32";

function resolveSystemNode(cmdFile) {
  const dirs = [
    ...(cmdFile ? [path.dirname(cmdFile)] : []),
    ...(process.env.PATH || "").split(path.delimiter),
    process.env.NVM_SYMLINK,
    process.env.VOLTA_HOME && path.join(process.env.VOLTA_HOME, "bin"),
    process.env.FNM_MULTISHELL_PATH,
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, "nodejs"),
    process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "nodejs"),
    path.join(os.homedir(), ".nvm/current/bin"),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData/Local"), "Programs/nodejs"),
  ].filter((d) => d && path.isAbsolute(d));
  const exe = win ? "node.exe" : "node";
  for (const d of dirs) {
    const candidate = path.join(d, exe);
    if (fs.existsSync(candidate)) {
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {}
    }
  }
  return process.versions?.electron ? undefined : process.execPath;
}

// Persist the actual executable, not an npm shim or the Electron host.
function bridgeNode() {
  const exe = process.env.DASHBEAR_NODE_EXE || (process.versions.electron ? resolveSystemNode() : process.execPath);
  if (!exe || !path.isAbsolute(exe)) return;
  try {
    if (fs.statSync(exe).isFile()) return fs.realpathSync.native(exe);
  } catch { /* The installation may have moved. */ }
}

module.exports = { resolveSystemNode, bridgeNode };
