import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

test.runIf(process.platform === "win32")("更新源码入口时保留安装版、其他项目和用户快捷方式", () => {
  const root = mkdtempSync(path.join(tmpdir(), "dashbear links-"));
  const script = String.raw`
    $ErrorActionPreference = "Stop"
    $shell = New-Object -ComObject WScript.Shell
    $project = (Get-Location).Path
    $electron = Join-Path $project "node_modules\electron\dist\electron.exe"
    $desktop = (New-Item -ItemType Directory -Path "$env:LINK_ROOT\Desktop").FullName
    $programs = (New-Item -ItemType Directory -Path "$env:LINK_ROOT\Programs").FullName
    $old = "DashBear Kernel Manager.lnk"
    function Install-Links {
      & .\scripts\install-desktop-shortcut.ps1 -Desktop $desktop -Programs $programs -SkipBuild
    }
    function Assert-Link([string]$file) {
      if (-not (Test-Path -LiteralPath $file)) { throw "missing $file" }
      $link = $shell.CreateShortcut($file)
      if ($link.Description -ne "DashBear" -or $link.TargetPath -ne $electron -or
          $link.WorkingDirectory -ne $project -or $link.Arguments -ne ('"' + $project + '"')) { throw "bad $file" }
    }
    Install-Links
    foreach ($dir in $desktop, $programs) {
      Assert-Link "$dir\DashBear.lnk"
      Move-Item -LiteralPath "$dir\DashBear.lnk" -Destination "$dir\$old"
      $legacy = $shell.CreateShortcut("$dir\$old")
      $legacy.Description = "DashBear Research Kernel Manager"
      $legacy.Save()
    }
    $installer = $shell.CreateShortcut("$desktop\DashBear.lnk")
    $installer.TargetPath = "$env:LINK_ROOT\DashBear.exe"
    $installer.Save()
    $before = [Convert]::ToBase64String([IO.File]::ReadAllBytes($installer.FullName))
    Install-Links
    if ((Test-Path "$desktop\$old") -or (Test-Path "$programs\$old")) { throw "old link survived" }
    $other = $shell.CreateShortcut("$programs\$old")
    $other.TargetPath = $electron
    $other.Arguments = '"another checkout"'
    $other.Description = "DashBear Research Kernel Manager"
    $other.Save()
    Install-Links
    Assert-Link "$desktop\DashBear（源码版）.lnk"
    Assert-Link "$programs\DashBear.lnk"
    if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($installer.FullName)) -ne $before) { throw "installer changed" }
    if (-not (Test-Path "$programs\$old")) { throw "other checkout removed" }
  `;
  try {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-ExecutionPolicy", "Bypass",
      "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { windowsHide: true, env: { ...process.env, LINK_ROOT: root, DASHBEAR_DEV_PROFILE: "" } });
  } finally {
    if (path.dirname(realpathSync(root)) === realpathSync(tmpdir())) rmSync(root, { recursive: true, maxRetries: 3 });
  }
});
