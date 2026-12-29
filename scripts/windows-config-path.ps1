# The legacy task may be uninstalled after Node is gone. Resolve only an existing
# configuration here, without running JavaScript in the administrator session.
function Resolve-DashBearConfigPath {
  param([string]$ConfigPath)
  if ($ConfigPath) { return [IO.Path]::GetFullPath($ConfigPath) }
  if ($env:DASHBEAR_KERNEL_CONFIG) { return [IO.Path]::GetFullPath($env:DASHBEAR_KERNEL_CONFIG) }
  $root = Join-Path $env:USERPROFILE ".dashbear"
  if ($env:DASHBEAR_HOME) {
    $root = [IO.Path]::GetFullPath($env:DASHBEAR_HOME)
  } elseif (-not (Test-Path -LiteralPath (Join-Path $root ".home-v1.json") -PathType Leaf)) {
    $legacy = Join-Path $env:LOCALAPPDATA "DashBear"
    $desktop = Join-Path $env:APPDATA "DashBear Kernel Manager"
    foreach ($name in "research-kernel", "plugins", "examples") {
      if (Test-Path -LiteralPath (Join-Path $legacy $name)) { return Join-Path $legacy "research-kernel\config.json" }
    }
    foreach ($name in "workbench", "browser", "Partitions", "Local Storage", "Preferences", "IndexedDB", "pending-install.json") {
      if (Test-Path -LiteralPath (Join-Path $desktop $name)) { return Join-Path $legacy "research-kernel\config.json" }
    }
  }
  return Join-Path $root "research-kernel\config.json"
}
