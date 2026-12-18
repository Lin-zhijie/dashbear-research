const fs = require("node:fs/promises");
const path = require("node:path");

// The Store desktop launcher and the bundled CLI are different executables.
// Resolve the current user's package again after updates, without scanning WindowsApps.
async function storeCodex(powershell) {
  try {
    const root = await powershell(
      "Get-AppxPackage -Name OpenAI.Codex | " +
      "Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' } | " +
      "Select-Object -First 1 -ExpandProperty InstallLocation",
      { timeout: 4000 },
    );
    if (!path.isAbsolute(root) || root.startsWith("\\\\") || /[\r\n]/.test(root)) return;
    const cli = path.join(root, "app", "resources", "codex.exe");
    if ((await fs.stat(cli)).isFile()) return cli;
  } catch {
    // AppX is optional. Keep other installations and config-only evidence usable.
  }
}

// Prefer the native binary next to an npm shim for MCP and local RPC.
async function nativeCodex(file) {
  if (!file || !path.isAbsolute(file)) return;
  if (process.platform !== "win32" || /\.exe$/i.test(file)) return file;
  if (!/codex\.cmd$/i.test(file)) return;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const triple = (arch === "arm64" ? "aarch64" : "x86_64") + "-pc-windows-msvc";
  const scope = path.join(path.dirname(file), "node_modules", "@openai");
  for (const base of [path.join(scope, "codex", "node_modules", "@openai"), scope]) {
    for (const dir of ["bin", "codex"]) {
      const target = path.join(base, "codex-win32-" + arch, "vendor", triple, dir, "codex.exe");
      if ((await fs.stat(target).catch(() => null))?.isFile()) return target;
    }
  }
}

module.exports = { storeCodex, nativeCodex };
