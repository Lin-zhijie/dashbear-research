param(
  [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$Desktop = [Environment]::GetFolderPath("DesktopDirectory"),
  [string]$Programs = [Environment]::GetFolderPath("Programs"),
  [switch]$SkipBuild,
  [switch]$RepairTaskbarPin
)

$ErrorActionPreference = "Stop"
if ($env:DASHBEAR_DEV_PROFILE) { throw "Development mode does not install system shortcuts." }
$project = (Resolve-Path -LiteralPath $ProjectRoot).Path
$electron = Join-Path $project "node_modules\electron\dist\electron.exe"
$iconPath = Join-Path $project "desktop\assets\dashbear.ico"
if (-not (Test-Path -LiteralPath $electron)) {
  throw "Electron is not installed. Run npm install in the project directory."
}
if (-not (Test-Path -LiteralPath $iconPath)) {
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "generate-desktop-icon.ps1") -OutputDirectory (Join-Path $project "desktop\assets")
  if ($LASTEXITCODE -ne 0) {
    throw "Desktop icon generation failed."
  }
}
if (-not $SkipBuild) {
  Push-Location $project
  try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
      throw "Kernel build failed."
    }
  } finally {
    Pop-Location
  }
}

$shell = New-Object -ComObject WScript.Shell

function New-DashBearShortcut {
  param([string]$Path)
  $directory = Split-Path -Parent $Path
  New-Item -ItemType Directory -Path $directory -Force | Out-Null
  $shortcut = $shell.CreateShortcut($Path)
  if ((Test-Path -LiteralPath $Path) -and $shortcut.Description -ne "DashBear Research Kernel Manager") {
    throw "Unmanaged shortcut: $Path"
  }
  $shortcut.TargetPath = $electron
  $shortcut.Arguments = "`"$project`""
  $shortcut.WorkingDirectory = $project
  $shortcut.IconLocation = "$iconPath,0"
  $shortcut.Description = "DashBear Research Kernel Manager"
  $shortcut.WindowStyle = 1
  $shortcut.Save()
  Write-Output "Shortcut created: $Path"
}

if (-not $Desktop -or -not $Programs) { throw "Cannot resolve shortcut directory" }
$startMenu = $Programs
New-DashBearShortcut (Join-Path $desktop "DashBear Kernel Manager.lnk")
New-DashBearShortcut (Join-Path $startMenu "DashBear Kernel Manager.lnk")

if ($RepairTaskbarPin) {
  $taskbarPins = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
  $electronPin = Join-Path $taskbarPins "Electron.lnk"
  if (Test-Path -LiteralPath $electronPin) {
    $pinned = $shell.CreateShortcut($electronPin)
    if ([string]::Equals($pinned.TargetPath, $electron, [StringComparison]::OrdinalIgnoreCase) -and
        [string]::IsNullOrWhiteSpace($pinned.Arguments)) {
      $backup = "$electronPin.dashbear-backup"
      Copy-Item -LiteralPath $electronPin -Destination $backup -Force
      $pinned.Arguments = "`"$project`""
      $pinned.WorkingDirectory = $project
      $pinned.IconLocation = "$iconPath,0"
      $pinned.Description = "DashBear Research Kernel Manager"
      $pinned.Save()
      Write-Output "Repaired taskbar pin: $electronPin"
      Write-Output "Shortcut backup: $backup"
      Write-Output "For a DashBear-labelled pin, unpin Electron and pin DashBear Kernel Manager from Start."
    } else {
      Write-Output "Taskbar Electron pin was not modified because it is not the empty DashBear development target."
    }
  } else {
    Write-Output "No Electron taskbar pin was found."
  }
}
