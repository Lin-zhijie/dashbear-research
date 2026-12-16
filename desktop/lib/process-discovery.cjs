const { spawnSync } = require("node:child_process");

function escapePowerShellSingleQuoted(value) {
  return value.replaceAll("'", "''");
}

function findProcessByPort(port) {
  if (process.platform !== "win32") return undefined;
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$conn = Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1`,
    "if (-not $conn) { exit 3 }",
    "$p = Get-CimInstance Win32_Process -Filter \"ProcessId = $($conn.OwningProcess)\"",
    "$p | Select-Object ProcessId,Name,CommandLine,@{Name='CreatedAt';Expression={$_.CreationDate.ToUniversalTime().ToString('o')}} | ConvertTo-Json -Compress",
  ].join("; ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0 || !result.stdout.trim()) return undefined;
  try {
    const parsed = JSON.parse(result.stdout.trim());
    return {
      pid: Number(parsed.ProcessId),
      name: parsed.Name,
      commandLine: parsed.CommandLine,
      createdAt: parsed.CreatedAt,
    };
  } catch {
    return undefined;
  }
}

function isProjectKernel(processInfo, projectRoot) {
  if (!processInfo || processInfo.name?.toLowerCase() !== "node.exe") return false;
  const commandLine = (processInfo.commandLine ?? "").replaceAll("\\", "/").toLowerCase();
  const root = projectRoot.replaceAll("\\", "/").toLowerCase();
  return commandLine.includes(root)
    && (commandLine.includes("src/server.ts") || commandLine.includes("dist/server.js"));
}

function looksLikeKernelServer(processInfo) {
  if (!processInfo || processInfo.name?.toLowerCase() !== "node.exe") return false;
  const commandLine = (processInfo.commandLine ?? "").replaceAll("\\", "/").toLowerCase();
  return commandLine.includes("src/server.ts") || commandLine.includes("dist/server.js");
}

function killProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === "win32") {
    const result = spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      encoding: "utf8",
    });
    if (result.status !== 0) throw new Error(`无法停止内核进程 PID ${pid}，请检查进程是否仍存在及操作权限。`);
  } else {
    try { process.kill(pid, "SIGTERM"); } catch { /* Process already exited. */ }
  }
}

module.exports = {
  escapePowerShellSingleQuoted,
  findProcessByPort,
  isProjectKernel,
  looksLikeKernelServer,
  killProcess,
};
