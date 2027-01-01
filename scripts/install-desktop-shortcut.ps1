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
$productName = (Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $project "package.json") | ConvertFrom-Json).productName
$projectArgument = "`"$project`""

function Test-DashBearSourceShortcut {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
  $shortcut = $shell.CreateShortcut($Path)
  return $shortcut.TargetPath -eq $electron -and $shortcut.Arguments -eq $projectArgument -and
    $shortcut.Description -in @($productName, "DashBear Research Kernel Manager")
}

function Install-DashBearShortcut {
  param([string]$Directory)
  New-Item -ItemType Directory -Path $Directory -Force | Out-Null
  $path = Join-Path $Directory "$productName.lnk"
  $source = Join-Path $Directory "$productName（源码版）.lnk"
  if (((Test-Path -LiteralPath $path) -and -not (Test-DashBearSourceShortcut $path)) -or
      (Test-DashBearSourceShortcut $source)) {
    $path = $source
  }
  if ((Test-Path -LiteralPath $path) -and -not (Test-DashBearSourceShortcut $path)) {
    throw "Unmanaged shortcut: $path"
  }
  # Only migrate the old link owned by this checkout. Installed copies use a different executable.
  $legacy = Join-Path $Directory "DashBear Kernel Manager.lnk"
  if (-not (Test-Path -LiteralPath $path) -and (Test-DashBearSourceShortcut $legacy)) {
    Move-Item -LiteralPath $legacy -Destination $path
  }
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $electron
  $shortcut.Arguments = $projectArgument
  $shortcut.WorkingDirectory = $project
  $shortcut.IconLocation = "$iconPath,0"
  $shortcut.Description = $productName
  $shortcut.WindowStyle = 1
  $shortcut.Save()
  if ((Test-DashBearSourceShortcut $path) -and (Test-DashBearSourceShortcut $legacy)) {
    Remove-Item -LiteralPath $legacy
  }
  Write-Output "Shortcut ready: $path"
}

if (-not $Desktop -or -not $Programs) { throw "Cannot resolve shortcut directory" }
Install-DashBearShortcut $Desktop
Install-DashBearShortcut $Programs

if ($RepairTaskbarPin) {
  $taskbarPins = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
  $electronPin = Join-Path $taskbarPins "Electron.lnk"
  if (Test-Path -LiteralPath $electronPin) {
    $pinned = $shell.CreateShortcut($electronPin)
    if ([string]::Equals($pinned.TargetPath, $electron, [StringComparison]::OrdinalIgnoreCase) -and
        [string]::IsNullOrWhiteSpace($pinned.Arguments)) {
      $backup = "$electronPin.dashbear-backup"
      Copy-Item -LiteralPath $electronPin -Destination $backup -Force
      $pinned.Arguments = $projectArgument
      $pinned.WorkingDirectory = $project
      $pinned.IconLocation = "$iconPath,0"
      $pinned.Description = $productName
      $pinned.Save()
      Write-Output "Repaired taskbar pin: $electronPin"
      Write-Output "Shortcut backup: $backup"
      Write-Output "For a DashBear-labelled pin, unpin Electron and pin the DashBear shortcut from Start."
    } else {
      Write-Output "Taskbar Electron pin was not modified because it is not the empty DashBear development target."
    }
  } else {
    Write-Output "No Electron taskbar pin was found."
  }
}
