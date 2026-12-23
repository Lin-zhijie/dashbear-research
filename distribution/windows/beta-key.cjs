// Store the beta manifest key outside every checkout. Only the current Windows
// user can decrypt this file. Never pass private material via argv or the environment.
const { execFileSync } = require("node:child_process");
const { createPrivateKey, createPublicKey, generateKeyPairSync } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const location = () => path.join(process.env.LOCALAPPDATA, "DashBear-Releases", "windows-beta.ed25519.dpapi");
function dpapi(method, input) {
  if (process.platform !== "win32") throw Error("测试版发行密钥需要 Windows。");
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    "$data=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " +
    "$result=[Security.Cryptography.ProtectedData]::" + method +
    "($data,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Write([Convert]::ToBase64String($result))";
  const exe = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  return Buffer.from(execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script],
    { input: input.toString("base64"), encoding: "utf8", windowsHide: true }), "base64");
}
function readKey() {
  const der = dpapi("Unprotect", fs.readFileSync(location()));
  try { return createPrivateKey({ key: der, format: "der", type: "pkcs8" }); }
  finally { der.fill(0); }
}
if (require.main === module) {
  if (process.argv[2] === "--create") {
    const key = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" });
    try {
      fs.mkdirSync(path.dirname(location()), { recursive: true });
      fs.writeFileSync(location(), dpapi("Protect", key), { flag: "wx", mode: 0o600 });
    } finally { key.fill(0); }
  }
  console.log(createPublicKey(readKey()).export({ type: "spki", format: "pem" }));
}
module.exports = { readKey };
