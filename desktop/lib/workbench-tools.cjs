const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execute = promisify(execFile);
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
module.exports = { powershell };
